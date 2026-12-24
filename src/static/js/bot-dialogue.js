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

  return {
    BLUNDER_THRESHOLD: BLUNDER_THRESHOLD,
    DEFAULT_GAP: DEFAULT_GAP,
    detectBotEvent: detectBotEvent,
    DialogueSequencer: DialogueSequencer,
  };
}));
