'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { Worker: NodeWorker } = require('node:worker_threads');

const JS_DIR = path.resolve(__dirname, '../../src/static/js');
const STOCKFISH_JS = path.resolve(__dirname, '../../src/static/vendor/stockfish/stockfish-19-lite-single.js');

const ChessBots = require(path.join(JS_DIR, 'bots-config.js'));
const ChessEngine = require(path.join(JS_DIR, 'stockfish-client.js'));
const GameReview = require(path.join(JS_DIR, 'game-review.js'));
const BotDialogue = require(path.join(JS_DIR, 'bot-dialogue.js'));

/**
 * Adapter that wraps the self-hosted stockfish-19-lite-single.js inside a
 * Node worker_threads Worker with the browser Web Worker interface so we can
 * test the exact shipped JS + WASM bundle end-to-end.
 */
function createRealStockfishWorkerAdapter() {
  const shimCode = `
    const { parentPort, workerData } = require('node:worker_threads');
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');

    const engineFile = workerData.engineFile;
    const engine = require(engineFile)();
    engine.listener = (line) => parentPort.postMessage(line);

    parentPort.on('message', (cmd) => {
      engine.processCommand(cmd);
    });
  `;

  const w = new NodeWorker(shimCode, {
    eval: true,
    workerData: { engineFile: STOCKFISH_JS },
  });

  const adapter = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(msg) {
      w.postMessage(msg);
    },
    terminate() {
      w.terminate();
    },
  };

  w.on('message', (data) => {
    if (adapter.onmessage) adapter.onmessage({ data });
  });
  w.on('error', (err) => {
    if (adapter.onerror) adapter.onerror(err);
  });
  return adapter;
}

test('bots-config defines 9 levels with valid ratings, movetimes, and UCI_Elo bounds', () => {
  assert.equal(ChessBots.CHESS_BOTS.length, 9);
  for (const bot of ChessBots.CHESS_BOTS) {
    assert.ok(bot.movetime >= 100 && bot.movetime <= 1500, `${bot.id} movetime usable on phone`);
    assert.match(ChessBots.formatApproxElo(bot), /approx\./i);
  }

  const range = { min: 1320, max: 3190 };
  const recruitOpts = ChessBots.buildUciOptions(ChessBots.getBotById('recruit'), range);
  assert.ok(recruitOpts.includes('setoption name UCI_LimitStrength value false'));
  assert.ok(recruitOpts.includes('setoption name Skill Level value 0'));
  assert.ok(!recruitOpts.some((c) => c.includes('UCI_Elo')));

  const squadOpts = ChessBots.buildUciOptions(ChessBots.getBotById('squad_leader'), range);
  assert.ok(squadOpts.includes('setoption name UCI_LimitStrength value true'));
  assert.ok(squadOpts.includes('setoption name UCI_Elo value 1320'));

  const sovereignOpts = ChessBots.buildUciOptions(ChessBots.getBotById('sovereign'), range);
  assert.ok(sovereignOpts.includes('setoption name UCI_LimitStrength value false'));
  assert.ok(sovereignOpts.includes('setoption name Skill Level value 20'));
});

test('toWhiteScore converts side-to-move UCI centipawn and mate scores to White view', () => {
  assert.deepEqual(
    GameReview.toWhiteScore({ type: 'cp', value: 150 }, 'w', false),
    { type: 'cp', value: 150 }
  );
  // Black to move with +150 means Black is ahead => -150 from White's view
  assert.deepEqual(
    GameReview.toWhiteScore({ type: 'cp', value: 150 }, 'b', false),
    { type: 'cp', value: -150 }
  );
  // Black to move with mate 1 means Black mates in 1 => White score mate -1
  assert.deepEqual(
    GameReview.toWhiteScore({ type: 'mate', value: 1 }, 'b', false),
    { type: 'mate', value: -1, winner: 'b' }
  );
  // White is checkmated => winner is Black
  assert.deepEqual(
    GameReview.toWhiteScore({ type: 'mate', value: 0 }, 'w', true),
    { type: 'mate', value: 0, winner: 'b' }
  );
});

test('computeMoveLoss and formatEvalText handle mate scores without labelling them book', () => {
  // White finds M2 from +120 => best (0 loss)
  const lossFoundMate = GameReview.computeMoveLoss(
    { type: 'cp', value: 120 },
    { type: 'mate', value: 2, winner: 'w' },
    'white',
    'd1h5',
    'd1h5'
  );
  assert.equal(lossFoundMate, 0);
  assert.equal(GameReview.classifyMove(lossFoundMate).classification, 'best');

  // White delivers checkmate from M1 => best (0 loss)
  const lossCheckmate = GameReview.computeMoveLoss(
    { type: 'mate', value: 1, winner: 'w' },
    { type: 'mate', value: 0, winner: 'w' },
    'white',
    'h5f7',
    'h5f7'
  );
  assert.equal(lossCheckmate, 0);
  assert.equal(GameReview.classifyMove(lossCheckmate).classification, 'best');

  // White blunders into mate-in-1 from equal position => blunder
  const lossBlunderMate = GameReview.computeMoveLoss(
    { type: 'cp', value: 10 },
    { type: 'mate', value: -1, winner: 'b' },
    'white',
    'g2g4',
    'e2e4'
  );
  assert.ok(lossBlunderMate >= 200);
  assert.equal(GameReview.classifyMove(lossBlunderMate).classification, 'blunder');

  // Defending longest mate (-M3 -> -M2) is not penalized as a blunder
  const lossDefendMate = GameReview.computeMoveLoss(
    { type: 'mate', value: -3, winner: 'b' },
    { type: 'mate', value: -2, winner: 'b' },
    'white',
    'g1f1',
    'g1f1'
  );
  assert.equal(lossDefendMate, 0);

  assert.equal(GameReview.formatEvalText({ type: 'mate', value: 3, winner: 'w' }), 'M3');
  assert.equal(GameReview.formatEvalText({ type: 'mate', value: -2, winner: 'b' }), '-M2');
  assert.equal(GameReview.evalToBarPercent({ type: 'mate', value: 3, winner: 'w' }), 100);
  assert.equal(GameReview.evalToBarPercent({ type: 'mate', value: -2, winner: 'b' }), 0);
});

test('detectBotEvent fires promotion ONLY on bot promotion and detects player blunders for both colors', () => {
  // Normal bot capture -> capture (NOT promotion even if player promoted earlier)
  assert.equal(
    BotDialogue.detectBotEvent({
      botMove: { color: 'b', flags: 'c', captured: 'p' },
      inCheckAfterBotMove: false,
      playerScoreBeforeWhite: { type: 'cp', value: 50 },
      playerScoreAfterWhite: { type: 'cp', value: 40 },
      playerColor: 'w',
    }),
    'capture'
  );

  // Bot promotion -> promotion
  assert.equal(
    BotDialogue.detectBotEvent({
      botMove: { color: 'b', flags: 'p', promotion: 'q' },
      inCheckAfterBotMove: true,
      playerScoreBeforeWhite: { type: 'cp', value: 0 },
      playerScoreAfterWhite: { type: 'cp', value: 0 },
      playerColor: 'w',
    }),
    'promotion'
  );

  // White player blunder (-300 cp drop) -> blunder
  assert.equal(
    BotDialogue.detectBotEvent({
      botMove: { color: 'b', flags: 'n' },
      inCheckAfterBotMove: false,
      playerScoreBeforeWhite: { type: 'cp', value: 30 },
      playerScoreAfterWhite: { type: 'cp', value: -280 },
      playerColor: 'w',
    }),
    'blunder'
  );

  // Black player blunder (+300 cp swing toward White) -> blunder
  assert.equal(
    BotDialogue.detectBotEvent({
      botMove: { color: 'w', flags: 'n' },
      inCheckAfterBotMove: false,
      playerScoreBeforeWhite: { type: 'cp', value: 0 },
      playerScoreAfterWhite: { type: 'cp', value: 320 },
      playerColor: 'b',
    }),
    'blunder'
  );
});

test('DialogueSequencer plays lines in order without repeating exhausted pools', () => {
  const recruitJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../src/static/bots/recruit.json'), 'utf8')
  );
  const seq = new BotDialogue.DialogueSequencer(recruitJson);

  const g = seq.nextGreetingLine();
  assert.equal(g.line, recruitJson.greeting[0]);
  assert.equal(g.hasMore, false);
  assert.equal(seq.greetingDone, true);

  // First check consumes check[0]; second check exhausts check and falls back to default[0]
  assert.equal(seq.consumeTurn('check'), recruitJson.check[0]);
  assert.equal(seq.consumeTurn('check'), recruitJson.default[0]);
  // botMoveCount is 2, nextDefaultAt is 1 + 4 = 5 => silent until botMoveCount >= 5
  assert.equal(seq.consumeTurn('default'), null);
});

test('StockfishClient rejects on worker failure instead of substituting a random move', async () => {
  const failingClient = new ChessEngine.StockfishClient(() => {
    const fake = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage() {
        setTimeout(() => {
          if (fake.onerror) fake.onerror(new Error('WASM load failure'));
        }, 10);
      },
      terminate() {},
    };
    return fake;
  });

  await assert.rejects(
    failingClient.getBotMove(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      ChessBots.getBotById('recruit'),
      ['e2e4', 'd2d4']
    ),
    /WASM load failure/
  );
});

test('Real self-hosted stockfish-19-lite-single.js initializes UCI range, plays moves, and analyses Fool Mate', async () => {
  const client = new ChessEngine.StockfishClient(createRealStockfishWorkerAdapter);
  try {
    await client.init();
    assert.deepEqual(client.uciEloRange, { min: 1320, max: 3190 });

    const botReply = await client.getBotMove(
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      ChessBots.getBotById('field_captain'),
      ['e7e5', 'c7c5']
    );
    assert.match(botReply.move, /^[a-h][1-8][a-h][1-8][qrbn]?$/);

    // Lightweight Chess stub matching Fool's Mate (1. f3 e5 2. g4 Qh4#)
    const fens = [
      { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', turn: 'w', mate: false, draw: false },
      { fen: 'rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b KQkq - 0 1', turn: 'b', mate: false, draw: false },
      { fen: 'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2', turn: 'w', mate: false, draw: false },
      { fen: 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2', turn: 'b', mate: false, draw: false },
      { fen: 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3', turn: 'w', mate: true, draw: false },
    ];
    class StubChess {
      constructor() { this.idx = 0; }
      move() { this.idx++; }
      fen() { return fens[this.idx].fen; }
      turn() { return fens[this.idx].turn; }
      in_checkmate() { return fens[this.idx].mate; }
      in_draw() { return fens[this.idx].draw; }
    }
    const historyVerbose = [
      { from: 'f2', to: 'f3', san: 'f3', color: 'w' },
      { from: 'e7', to: 'e5', san: 'e5', color: 'b' },
      { from: 'g2', to: 'g4', san: 'g4', color: 'w' },
      { from: 'd8', to: 'h4', san: 'Qh4#', color: 'b' },
    ];

    const progressUpdates = [];
    const review = await GameReview.analyseGameMoves(
      historyVerbose,
      StubChess,
      client,
      (done, total) => progressUpdates.push([done, total])
    );

    assert.equal(progressUpdates.length, 5);
    assert.deepEqual(progressUpdates[4], [5, 5]);
    assert.equal(review.moves.length, 4);
    // 2. g4?? allows mate in 1 => blunder (not book!)
    assert.equal(review.moves[2].classification, 'blunder');
    // 2... Qh4# delivers mate => best (not book!)
    assert.equal(review.moves[3].classification, 'best');
    assert.deepEqual(review.moves[3].eval_after, { type: 'mate', value: 0, winner: 'b' });
  } finally {
    client.terminate();
  }
});
