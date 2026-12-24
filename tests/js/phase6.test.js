'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const STATIC_DIR = path.resolve(__dirname, '../../src/static');
const { Chess } = require(path.join(STATIC_DIR, 'vendor/chess.js/chess.min.js'));
const Premove = require(path.join(STATIC_DIR, 'js/premove.js'));
const BotDialogue = require(path.join(STATIC_DIR, 'js/bot-dialogue.js'));

test('Premove allows recaptures and blocked sliding rays, and verifies strict legality after opponent moves', () => {
  const chess = new Chess();
  // 1. e4 e5 2. Nf3 Nc6 3. Bb5
  chess.move('e4');
  chess.move('e5');
  chess.move('Nf3');
  chess.move('Nc6');
  chess.move('Bb5');

  // Now it is Black's turn (bot thinking). White (w) wants to premove Bishop capture Bxc6 -> impossible on Black's turn,
  // or Knight Nxe5 (currently illegal because Black hasn't moved? Actually Nxe5 is a valid capture),
  // or White Pawn on d2 -> premove d2-d4, or Queen d1-h5 (blocked by e2? d1-e2-f3 is blocked by Nf3!).
  assert.equal(Premove.isValidPremoveMove(chess, 'd1', 'h5', 'w'), true, 'Queen ray premove allowed across blockers');
  assert.equal(Premove.isValidPremoveMove(chess, 'e4', 'd5', 'w'), true, 'Diagonal pawn capture premove allowed');
  assert.equal(Premove.isValidPremoveMove(chess, 'b5', 'c6', 'w'), true);
  assert.equal(Premove.isValidPremoveMove(chess, 'b5', 'c4', 'w'), true);
  assert.equal(Premove.isValidPremoveMove(chess, 'e1', 'g1', 'w'), true, 'White can premove castling while rights exist');
  // Enemy piece cannot be premoved
  assert.deepEqual(Premove.getPremoveTargets(chess, 'e5', 'w'), []);

  // Suppose White premoves Bb5xc6 expecting Black to ignore it, and Black plays ...a6
  // Bb5xc6 is STILL legal
  chess.move('a6');
  const legalCapture = Premove.findMatchingLegalMove(chess, { from: 'b5', to: 'c6' });
  assert.ok(legalCapture);
  assert.equal(legalCapture.san, 'Bxc6');

  // Undo and suppose White premoves e4xd5 expecting 3... d5, but Black plays 3... Nf6 instead -> premove e4-d5 is illegal and must return null
  chess.undo();
  chess.move('Nf6');
  const illegalRecapture = Premove.findMatchingLegalMove(chess, { from: 'e4', to: 'd5' });
  assert.equal(illegalRecapture, null, 'Premove diagonal pawn move must not execute if square stayed empty');
});

test('Premove supports promotion detection and matching', () => {
  const chess = new Chess('4k3/1P6/8/8/8/8/8/4K3 b - - 0 1');
  assert.equal(Premove.isPremovePromotion(chess, 'b7', 'b8', 'w'), true);
  assert.equal(Premove.isPremovePromotion(chess, 'b7', 'a8', 'w'), true);
  assert.equal(Premove.isPremovePromotion(chess, 'e1', 'e2', 'w'), false);

  // Black plays Kd8 (wait: b8/c8 open, Kd7 keeps b8 open)
  chess.move('Kd7');
  const promoQueen = Premove.findMatchingLegalMove(chess, { from: 'b7', to: 'b8', promotion: 'n' });
  assert.ok(promoQueen);
  assert.equal(promoQueen.promotion, 'n');
});

test('BotDialogue.inspectBoardSituation classifies instant tactical situations synchronously', () => {
  const chess = new Chess();
  const castleBoard = new Chess('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4');
  const cMove = castleBoard.move('O-O');
  const castleSit = BotDialogue.inspectBoardSituation(castleBoard, cMove, { sideJustMoved: 'player' });
  assert.equal(castleSit.kind, 'player_castle');

  // Player hangs Fool's Mate: 1. f3 e5 2. g4?? -> Black has Qh4# immediately
  chess.move('f3');
  chess.move('e5');
  const g4Move = chess.move('g4');
  const mateThreatSit = BotDialogue.inspectBoardSituation(chess, g4Move, { sideJustMoved: 'player' });
  assert.equal(mateThreatSit.kind, 'player_hung_mate');

  // Bot delivers mate
  const qh4 = chess.move('Qh4#');
  const mateSit = BotDialogue.inspectBoardSituation(chess, qh4, { sideJustMoved: 'bot' });
  assert.equal(mateSit.kind, 'checkmate');
});

test('BotDialogue.createChatController paces messages and avoids out-of-sync fallback lore on repeated tactics', () => {
  const recruitJson = JSON.parse(
    fs.readFileSync(path.join(STATIC_DIR, 'bots/recruit.json'), 'utf8')
  );
  let now = 10000;
  const ctrl = BotDialogue.createChatController(recruitJson, {
    nowFn: () => now,
    minChatIntervalMs: 3500,
    tacticalCooldownMs: 1800,
  });

  // Greeting speaks at t=10000
  const g = ctrl.nextGreetingLine();
  assert.equal(g.line, recruitJson.greeting[0]);

  // Move right away (200ms later) -> rapid-move tactical chatter suppressed while within cooldown!
  now += 200;
  const chess = new Chess();
  chess.move('e4');
  const botCheck1 = { color: 'b', flags: 'n' };
  const dummyCheckBoard = {
    in_check: () => true,
    in_checkmate: () => false,
    in_draw: () => false,
    board: () => chess.board(),
  };
  assert.equal(ctrl.reactToBotMove(dummyCheckBoard, botCheck1, { playerColor: 'w' }), null);

  // After cooldown passes, first check uses character JSON check[0]
  now += 2000;
  const msg1 = ctrl.reactToBotMove(dummyCheckBoard, botCheck1, { playerColor: 'w' });
  assert.equal(msg1, recruitJson.check[0]);

  // Second check after cooldown uses situational check message (NOT default story lore!)
  now += 2000;
  const msg2 = ctrl.reactToBotMove(dummyCheckBoard, botCheck1, { playerColor: 'w' });
  assert.ok(msg2, 'Expected situational check line');
  assert.notEqual(msg2, recruitJson.default[0], 'Must not emit unrelated default lore on a check');
  assert.match(msg2, /check|king/i);
});
