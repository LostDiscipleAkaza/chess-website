(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./game-review.js'));
  } else {
    root.BotDialogue = factory(root.GameReview);
  }
}(typeof self !== 'undefined' ? self : this, function (GameReview) {
  'use strict';

  var BLUNDER_THRESHOLD = 200;
  var DEFAULT_GAP = 4;
  var DEFAULT_MIN_CHAT_INTERVAL_MS = 3500;
  var DEFAULT_TACTICAL_COOLDOWN_MS = 1800;

  var PIECE_NAMES = {
    p: 'pawn',
    n: 'knight',
    b: 'bishop',
    r: 'rook',
    q: 'queen',
    k: 'king',
  };

  var PIECE_VALUES = {
    p: 1,
    n: 3,
    b: 3,
    r: 5,
    q: 9,
    k: 100,
  };

  var SITUATIONAL_POOLS = {
    check: [
      'Check. Watch where your king steps.',
      'Your king is under fire.',
      'Check — no breathing room here.',
    ],
    capture_queen: [
      'The queen is off the board. That changes everything.',
      'Losing the queen shifts the whole balance.',
    ],
    capture_rook: [
      'A rook falls cleanly off the board.',
      'Down an entire rook now.',
    ],
    capture_minor: [
      'Piece off the board.',
      'One fewer defender in your camp.',
    ],
    capture: [
      'A clean capture.',
      'Material edges forward.',
    ],
    promotion: [
      'Another queen hits the board.',
      'That pawn made it all the way across.',
    ],
    castle: [
      'King tucked safely out of the center.',
      'Castling completed — now the rooks connect.',
    ],
    en_passant: [
      'En passant! You do not see that capture every game.',
    ],
    player_check: [
      'A sharp check — let me answer that.',
      'You found a check against my king.',
    ],
    player_capture_queen: [
      'Wait — my queen! Well spotted.',
      'That queen capture puts pressure right back on me.',
    ],
    player_capture_rook: [
      'You snatched a rook. I need to stay sharp.',
    ],
    player_promotion: [
      'Your pawn reached the back rank cleanly.',
    ],
    player_castle: [
      'King castled safely away from the center.',
    ],
    player_hung_mate: [
      'Careful — look closely at your king safety right now.',
      'Your king just walked straight into danger.',
    ],
    endgame: [
      'Few pieces remain — every tempo decides the endgame.',
      'Welcome to the endgame. King activity matters now.',
    ],
  };

  /**
   * Detect the highest-priority dialogue event for a bot turn.
   * Promotion dialogue fires ONLY when the bot's own move promoted a pawn.
   */
  function detectBotEvent(params) {
    var botMove = params.botMove;
    var inCheckAfterBotMove = Boolean(params.inCheckAfterBotMove);
    var playerScoreBeforeWhite = params.playerScoreBeforeWhite;
    var playerScoreAfterWhite = params.playerScoreAfterWhite;
    var playerColor = params.playerColor;

    // 1. Promotion (strictly bot's own move)
    if (botMove && botMove.promotion) {
      return 'promotion';
    }

    // 2. Check (bot delivered check)
    if (inCheckAfterBotMove) {
      return 'check';
    }

    // 3. Blunder (player's move just before bot's turn dropped >= 200 cp)
    if (playerScoreBeforeWhite && playerScoreAfterWhite && playerColor && GameReview) {
      var loss = GameReview.computeMoveLoss(
        playerScoreBeforeWhite,
        playerScoreAfterWhite,
        playerColor,
        null,
        null
      );
      if (typeof loss === 'number' && loss >= BLUNDER_THRESHOLD) {
        return 'blunder';
      }
    }

    // 4. Capture (bot captured a piece)
    if (
      botMove &&
      (botMove.captured ||
        (botMove.flags && (botMove.flags.indexOf('c') !== -1 || botMove.flags.indexOf('e') !== -1)))
    ) {
      return 'capture';
    }

    return 'default';
  }

  function countNonKingPieces(chess) {
    if (!chess || typeof chess.board !== 'function') return 30;
    var grid = chess.board();
    var count = 0;
    for (var r = 0; r < grid.length; r++) {
      for (var c = 0; c < grid[r].length; c++) {
        var sq = grid[r][c];
        if (sq && sq.type !== 'k') count++;
      }
    }
    return count;
  }

  function hasImmediateMateReply(chess) {
    if (!chess || typeof chess.moves !== 'function' || typeof chess.move !== 'function' || typeof chess.undo !== 'function') {
      return false;
    }
    var replies = chess.moves({ verbose: true });
    if (replies.length > 60) return false;
    var found = false;
    for (var i = 0; i < replies.length; i++) {
      chess.move(replies[i]);
      if (typeof chess.in_checkmate === 'function' && chess.in_checkmate()) {
        found = true;
      }
      chess.undo();
      if (found) break;
    }
    return found;
  }

  /**
   * Synchronously inspect the current chess board after a move and classify
   * the highest-signal board situation in < 1ms without waiting on Stockfish.
   */
  function inspectBoardSituation(chess, move, opts) {
    var options = opts || {};
    var side = options.sideJustMoved === 'player' ? 'player' : 'bot';
    var nonKings = countNonKingPieces(chess);
    var inCheck = chess && typeof chess.in_check === 'function' ? chess.in_check() : false;
    var flags = (move && move.flags) || '';
    var captured = (move && move.captured) || null;
    var promotion = (move && move.promotion) || null;

    if (chess && typeof chess.in_checkmate === 'function' && chess.in_checkmate()) {
      return { kind: 'checkmate', priority: 100, nonKings: nonKings };
    }
    if (chess && typeof chess.in_draw === 'function' && chess.in_draw()) {
      return { kind: 'draw', priority: 95, nonKings: nonKings };
    }

    if (side === 'player') {
      if (hasImmediateMateReply(chess)) {
        return { kind: 'player_hung_mate', priority: 90, nonKings: nonKings };
      }
      if (promotion) {
        return { kind: 'player_promotion', priority: 85, nonKings: nonKings };
      }
      if (captured === 'q') {
        return { kind: 'player_capture_queen', priority: 82, nonKings: nonKings };
      }
      if (inCheck) {
        return { kind: 'player_check', priority: 75, nonKings: nonKings };
      }
      if (captured === 'r') {
        return { kind: 'player_capture_rook', priority: 68, nonKings: nonKings };
      }
      if (flags.indexOf('e') !== -1) {
        return { kind: 'en_passant', priority: 62, nonKings: nonKings };
      }
      if (flags.indexOf('k') !== -1 || flags.indexOf('q') !== -1) {
        return { kind: 'player_castle', priority: 55, nonKings: nonKings };
      }
      return {
        kind: nonKings <= 8 ? 'endgame' : 'quiet',
        priority: nonKings <= 8 ? 20 : 0,
        nonKings: nonKings,
      };
    }

    // side === 'bot'
    if (promotion) {
      return { kind: 'promotion', priority: 88, nonKings: nonKings };
    }
    if (inCheck) {
      return { kind: 'check', priority: 80, nonKings: nonKings };
    }
    if (captured === 'q') {
      return { kind: 'capture_queen', priority: 78, nonKings: nonKings };
    }
    if (captured === 'r') {
      return { kind: 'capture_rook', priority: 66, nonKings: nonKings };
    }
    if (flags.indexOf('e') !== -1) {
      return { kind: 'en_passant', priority: 62, nonKings: nonKings };
    }
    if (captured && PIECE_VALUES[captured] >= 3) {
      return { kind: 'capture_minor', priority: 58, nonKings: nonKings };
    }
    if (captured || flags.indexOf('c') !== -1) {
      return { kind: 'capture', priority: 45, nonKings: nonKings };
    }
    if (flags.indexOf('k') !== -1 || flags.indexOf('q') !== -1) {
      return { kind: 'castle', priority: 42, nonKings: nonKings };
    }
    return {
      kind: nonKings <= 8 ? 'endgame' : 'quiet',
      priority: nonKings <= 8 ? 20 : 0,
      nonKings: nonKings,
    };
  }

  function DialogueSequencer(data) {
    this.data = data || {};
    this.greetingIdx = 0;
    this.defaultIdx = 0;
    this.eventIdx = {
      check: 0,
      capture: 0,
      promotion: 0,
      blunder: 0,
    };
    this.greetingDone = false;
    this.botMoveCount = 0;
    this.nextDefaultAt = 0;
  }

  DialogueSequencer.prototype.nextGreetingLine = function () {
    var lines = this.data.greeting || [];
    if (this.greetingIdx >= lines.length) {
      this.greetingDone = true;
      return { line: null, hasMore: false };
    }
    var line = lines[this.greetingIdx];
    this.greetingIdx++;
    var hasMore = this.greetingIdx < lines.length;
    if (!hasMore) {
      this.greetingDone = true;
    }
    return { line: line, hasMore: hasMore };
  };

  DialogueSequencer.prototype.nextEventLine = function (event) {
    if (!event || event === 'default' || event === 'greeting') {
      return null;
    }
    var lines = this.data[event] || [];
    var idx = this.eventIdx[event];
    if (typeof idx !== 'number' || idx >= lines.length) {
      return null;
    }
    this.eventIdx[event] = idx + 1;
    return lines[idx];
  };

  DialogueSequencer.prototype.nextDefaultLine = function () {
    if (!this.greetingDone) return null;
    var lines = this.data.default || [];
    if (this.defaultIdx >= lines.length) return null;
    if (this.botMoveCount < this.nextDefaultAt) return null;

    var line = lines[this.defaultIdx];
    this.defaultIdx++;
    this.nextDefaultAt = this.botMoveCount + DEFAULT_GAP;
    return line;
  };

  DialogueSequencer.prototype.consumeTurn = function (event) {
    var line = this.nextEventLine(event);
    this.botMoveCount++;
    if (line !== null) {
      return line;
    }
    return this.nextDefaultLine();
  };

  DialogueSequencer.prototype.getEndLines = function (botWon) {
    var key = botWon ? 'victory' : 'defeat';
    return (this.data[key] || []).slice();
  };

  /**
   * Paced, move-synchronized chat controller combining bot personality JSON lines
   * with instant synchronous board-situation commentary and anti-spam cooldowns.
   */
  function createChatController(data, options) {
    var opts = options || {};
    var seq = new DialogueSequencer(data);
    var nowFn = opts.nowFn || function () { return Date.now(); };
    var minChatIntervalMs = typeof opts.minChatIntervalMs === 'number'
      ? opts.minChatIntervalMs
      : DEFAULT_MIN_CHAT_INTERVAL_MS;
    var tacticalCooldownMs = typeof opts.tacticalCooldownMs === 'number'
      ? opts.tacticalCooldownMs
      : DEFAULT_TACTICAL_COOLDOWN_MS;

    var lastSpokenAt = -Infinity;
    var endgameSpoken = false;
    var situationalIdx = {};

    function nextSituationalLine(kind) {
      var pool = SITUATIONAL_POOLS[kind];
      if (!pool || !pool.length) return null;
      var idx = situationalIdx[kind] || 0;
      if (idx >= pool.length) return null;
      situationalIdx[kind] = idx + 1;
      return pool[idx];
    }

    function canSpeak(cooldownMs) {
      var elapsed = nowFn() - lastSpokenAt;
      return elapsed >= cooldownMs;
    }

    function emit(line) {
      if (!line) return null;
      lastSpokenAt = nowFn();
      return line;
    }

    function markGameplayStarted() {
      seq.greetingDone = true;
    }

    function nextGreetingLine() {
      var res = seq.nextGreetingLine();
      if (res.line) {
        lastSpokenAt = nowFn();
      }
      return res;
    }

    function reactToPlayerMove(chess, move, context) {
      markGameplayStarted();
      var sit = inspectBoardSituation(chess, move, {
        sideJustMoved: 'player',
        playerColor: context && context.playerColor,
      });

      if (sit.kind === 'player_hung_mate') {
        if (!canSpeak(Math.min(tacticalCooldownMs, 1200))) return null;
        return emit(nextSituationalLine('player_hung_mate'));
      }

      if (
        sit.kind === 'player_promotion' ||
        sit.kind === 'player_capture_queen' ||
        sit.kind === 'player_check' ||
        sit.kind === 'player_capture_rook' ||
        sit.kind === 'en_passant' ||
        sit.kind === 'player_castle'
      ) {
        if (!canSpeak(tacticalCooldownMs)) return null;
        return emit(nextSituationalLine(sit.kind));
      }

      if (sit.kind === 'endgame' && !endgameSpoken && canSpeak(minChatIntervalMs)) {
        endgameSpoken = true;
        return emit(nextSituationalLine('endgame'));
      }

      return null;
    }

    function reactToBotMove(chess, botMove, evalParams) {
      markGameplayStarted();
      seq.botMoveCount++;

      var params = evalParams || {};
      var evalEvent = detectBotEvent({
        botMove: botMove,
        inCheckAfterBotMove: chess && typeof chess.in_check === 'function' ? chess.in_check() : Boolean(params.inCheckAfterBotMove),
        playerScoreBeforeWhite: params.playerScoreBeforeWhite,
        playerScoreAfterWhite: params.playerScoreAfterWhite,
        playerColor: params.playerColor,
      });
      var sit = inspectBoardSituation(chess, botMove, {
        sideJustMoved: 'bot',
        playerColor: params.playerColor,
      });

      // 1. Prefer character JSON lines when matching a high-signal bot event
      if (evalEvent === 'blunder') {
        if (!canSpeak(1000)) return null;
        var blunderLine = seq.nextEventLine('blunder');
        if (blunderLine) return emit(blunderLine);
      }

      if (evalEvent === 'promotion' || evalEvent === 'check' || evalEvent === 'capture') {
        if (!canSpeak(tacticalCooldownMs)) return null;
        var jsonLine = seq.nextEventLine(evalEvent);
        if (jsonLine) return emit(jsonLine);

        // Character pool for this tactical tag is exhausted -> use situational board message
        // instead of stale unrelated story lore
        var satLine = nextSituationalLine(sit.kind);
        if (!satLine && evalEvent !== sit.kind) {
          satLine = nextSituationalLine(evalEvent);
        }
        if (satLine) return emit(satLine);
      }

      // 2. Non-eval tactical events (e.g., castling, en passant)
      if (sit.kind === 'castle' || sit.kind === 'en_passant') {
        if (canSpeak(tacticalCooldownMs)) {
          var moveTacLine = nextSituationalLine(sit.kind);
          if (moveTacLine) return emit(moveTacLine);
        }
      }

      // 3. Endgame announcement (at most once)
      if (sit.kind === 'endgame' && !endgameSpoken && canSpeak(minChatIntervalMs)) {
        endgameSpoken = true;
        return emit(nextSituationalLine('endgame'));
      }

      // 4. Quiet middlegame lore, strictly paced
      if (sit.kind === 'quiet' && canSpeak(minChatIntervalMs)) {
        var quietLine = seq.nextDefaultLine();
        if (quietLine) return emit(quietLine);
      }

      return null;
    }

    function getEndLines(botWon) {
      return seq.getEndLines(botWon);
    }

    return {
      sequencer: seq,
      nextGreetingLine: nextGreetingLine,
      markGameplayStarted: markGameplayStarted,
      reactToPlayerMove: reactToPlayerMove,
      reactToBotMove: reactToBotMove,
      getEndLines: getEndLines,
    };
  }

  return {
    BLUNDER_THRESHOLD: BLUNDER_THRESHOLD,
    DEFAULT_GAP: DEFAULT_GAP,
    DEFAULT_MIN_CHAT_INTERVAL_MS: DEFAULT_MIN_CHAT_INTERVAL_MS,
    DEFAULT_TACTICAL_COOLDOWN_MS: DEFAULT_TACTICAL_COOLDOWN_MS,
    PIECE_NAMES: PIECE_NAMES,
    detectBotEvent: detectBotEvent,
    inspectBoardSituation: inspectBoardSituation,
    DialogueSequencer: DialogueSequencer,
    createChatController: createChatController,
  };
}));
