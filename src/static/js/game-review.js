(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GameReview = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Convert a UCI raw score (always from side-to-move's perspective)
   * into White's perspective.
   */
  function toWhiteScore(rawScore, sideToMove, inCheckmate) {
    var turn = (sideToMove === 'w' || sideToMove === 'white') ? 'w' : 'b';
    if (inCheckmate) {
      return {
        type: 'mate',
        value: 0,
        winner: turn === 'w' ? 'b' : 'w',
      };
    }
    if (!rawScore) return null;

    var sign = turn === 'w' ? 1 : -1;
    if (rawScore.type === 'cp') {
      return {
        type: 'cp',
        value: rawScore.value * sign,
      };
    }
    if (rawScore.type === 'mate') {
      if (rawScore.value === 0) {
        return {
          type: 'mate',
          value: 0,
          winner: turn === 'w' ? 'b' : 'w',
        };
      }
      var whiteVal = rawScore.value * sign;
      return {
        type: 'mate',
        value: whiteVal,
        winner: whiteVal > 0 ? 'w' : 'b',
      };
    }
    return null;
  }

  function scoreToSortableCp(whiteScore) {
    if (!whiteScore) return null;
    if (whiteScore.type === 'cp') return whiteScore.value;
    var sign = whiteScore.winner === 'w' ? 1 : -1;
    var dist = Math.abs(whiteScore.value || 0);
    return sign * (10000 - dist * 10);
  }

  function isMateForMover(score, moverIsWhite) {
    if (!score || score.type !== 'mate') return false;
    return moverIsWhite ? score.winner === 'w' : score.winner === 'b';
  }

  function isMateAgainstMover(score, moverIsWhite) {
    if (!score || score.type !== 'mate') return false;
    return moverIsWhite ? score.winner === 'b' : score.winner === 'w';
  }

  /**
   * Compute centipawn loss for a move, handling UCI mate scores properly
   * so winning mates are rewarded and missed/blundered mates are classified accurately.
   */
  function computeMoveLoss(evalBeforeWhite, evalAfterWhite, moverColor, playedUci, bestMoveBefore) {
    if (playedUci && bestMoveBefore && playedUci === bestMoveBefore) {
      return 0;
    }
    if (!evalBeforeWhite || !evalAfterWhite) {
      return null;
    }

    var moverIsWhite = (moverColor === 'white' || moverColor === 'w');

    // Both scores are centipawns
    if (evalBeforeWhite.type === 'cp' && evalAfterWhite.type === 'cp') {
      return moverIsWhite
        ? Math.max(0, evalBeforeWhite.value - evalAfterWhite.value)
        : Math.max(0, evalAfterWhite.value - evalBeforeWhite.value);
    }

    var beforeMateFor = isMateForMover(evalBeforeWhite, moverIsWhite);
    var afterMateFor = isMateForMover(evalAfterWhite, moverIsWhite);
    var beforeMateAgainst = isMateAgainstMover(evalBeforeWhite, moverIsWhite);
    var afterMateAgainst = isMateAgainstMover(evalAfterWhite, moverIsWhite);

    // Achieved forced mate for mover
    if (afterMateFor) {
      if (!beforeMateFor) return 0;
      var beforeDist = Math.abs(evalBeforeWhite.value || 0);
      var afterDist = Math.abs(evalAfterWhite.value || 0);
      var expectedDist = Math.max(0, beforeDist - 1);
      return Math.min(25, Math.max(0, (afterDist - expectedDist) * 10));
    }

    // Mover ends up getting mated
    if (afterMateAgainst) {
      if (!beforeMateAgainst) {
        return 500;
      }
      var lossBeforeDist = Math.abs(evalBeforeWhite.value || 0);
      var lossAfterDist = Math.abs(evalAfterWhite.value || 0);
      var expectedSurvivalDist = Math.max(0, lossBeforeDist - 1);
      if (lossAfterDist >= expectedSurvivalDist) {
        return 0;
      }
      return Math.min(200, (expectedSurvivalDist - lossAfterDist) * 50);
    }

    // Mover had forced mate and lost it (after is cp)
    if (beforeMateFor && evalAfterWhite.type === 'cp') {
      var adv = moverIsWhite ? evalAfterWhite.value : -evalAfterWhite.value;
      if (adv >= 500) return 75;
      if (adv >= 200) return 120;
      return 300;
    }

    // Mover escaped opponent's forced mate (before was mate against, after is cp)
    if (beforeMateAgainst && evalAfterWhite.type === 'cp') {
      return 0;
    }

    return null;
  }

  function classifyMove(cpLoss) {
    if (cpLoss === null || cpLoss === undefined) {
      return { classification: 'unknown', symbol: '-', color_hex: '#8b8b8b' };
    }
    if (cpLoss <= 0) {
      return { classification: 'best', symbol: '★', color_hex: '#1bada6' };
    }
    if (cpLoss <= 10) {
      return { classification: 'excellent', symbol: '✓', color_hex: '#96bc4b' };
    }
    if (cpLoss <= 25) {
      return { classification: 'good', symbol: '●', color_hex: '#96bc4b' };
    }
    if (cpLoss <= 50) {
      return { classification: 'inaccuracy', symbol: '?!', color_hex: '#f0c15f' };
    }
    if (cpLoss <= 100) {
      return { classification: 'mistake', symbol: '?', color_hex: '#e87b2e' };
    }
    return { classification: 'blunder', symbol: '??', color_hex: '#ca3431' };
  }

  function buildStyleProfile(moveEntries) {
    var counts = {
      best: 0,
      excellent: 0,
      good: 0,
      inaccuracy: 0,
      mistake: 0,
      blunder: 0,
    };
    var total = moveEntries.length;
    if (total === 0) return {};

    for (var i = 0; i < total; i++) {
      var cls = moveEntries[i].classification;
      if (Object.prototype.hasOwnProperty.call(counts, cls)) {
        counts[cls]++;
      }
    }

    var accuracy = Math.round(
      1000 *
        (counts.best * 1.0 +
          counts.excellent * 0.9 +
          counts.good * 0.75 +
          counts.inaccuracy * 0.5) /
        total
    ) / 10;

    return {
      accuracy: accuracy,
      best: counts.best,
      excellent: counts.excellent,
      good: counts.good,
      inaccuracy: counts.inaccuracy,
      mistake: counts.mistake,
      blunder: counts.blunder,
    };
  }

  function formatEvalText(whiteScore) {
    if (!whiteScore) return '';
    if (whiteScore.type === 'mate') {
      if (whiteScore.value === 0) {
        return whiteScore.winner === 'w' ? '# (W)' : '# (B)';
      }
      return whiteScore.winner === 'w'
        ? 'M' + Math.abs(whiteScore.value)
        : '-M' + Math.abs(whiteScore.value);
    }
    var cp = whiteScore.value;
    return cp >= 0 ? '+' + (cp / 100).toFixed(1) : (cp / 100).toFixed(1);
  }

  function evalToBarPercent(whiteScore) {
    if (!whiteScore) return 50;
    if (whiteScore.type === 'mate') {
      return whiteScore.winner === 'w' ? 100 : 0;
    }
    var clamped = Math.max(-1000, Math.min(1000, whiteScore.value));
    return 50 + (clamped / 1000) * 45;
  }

  function moveToUci(move) {
    return move.from + move.to + (move.promotion || '');
  }

  /**
   * Evaluate every position in a game via the provided StockfishClient and
   * produce move classifications and style profiles for White and Black.
   */
  function analyseGameMoves(historyVerbose, ChessCtor, engineClient, onProgress) {
    var totalPositions = historyVerbose.length + 1;
    var evals = [];
    var bestMoves = [];
    var boards = [];

    var board = new ChessCtor();
    boards.push({
      fen: board.fen(),
      turn: board.turn(),
      inCheckmate: board.in_checkmate(),
      isDraw: board.in_draw(),
    });

    for (var i = 0; i < historyVerbose.length; i++) {
      board.move(historyVerbose[i]);
      boards.push({
        fen: board.fen(),
        turn: board.turn(),
        inCheckmate: board.in_checkmate(),
        isDraw: board.in_draw(),
      });
    }

    function evalAt(index) {
      if (index >= boards.length) {
        return Promise.resolve();
      }
      var pos = boards[index];
      var evalPromise;
      if (pos.inCheckmate) {
        evalPromise = Promise.resolve({
          bestMove: null,
          rawScore: { type: 'mate', value: 0 },
        });
      } else if (pos.isDraw) {
        evalPromise = Promise.resolve({
          bestMove: null,
          rawScore: { type: 'cp', value: 0 },
        });
      } else {
        evalPromise = engineClient.evaluatePosition(pos.fen, { depth: 10, movetime: 300 });
      }

      return evalPromise.then(function (res) {
        evals[index] = toWhiteScore(res.rawScore, pos.turn, pos.inCheckmate);
        bestMoves[index] = res.bestMove;
        if (typeof onProgress === 'function') {
          onProgress(index + 1, totalPositions);
        }
        return evalAt(index + 1);
      });
    }

    return evalAt(0).then(function () {
      var movesData = [];
      var whiteMoves = [];
      var blackMoves = [];
      var moveNum = 1;

      for (var m = 0; m < historyVerbose.length; m++) {
        var mv = historyVerbose[m];
        var color = mv.color === 'w' ? 'white' : 'black';
        var evalBefore = evals[m];
        var evalAfter = evals[m + 1];
        var cpLoss = computeMoveLoss(evalBefore, evalAfter, color, moveToUci(mv), bestMoves[m]);
        var cls = classifyMove(cpLoss);

        var entry = {
          san: mv.san,
          move_num: moveNum,
          color: color,
          cp_loss: cpLoss,
          classification: cls.classification,
          symbol: cls.symbol,
          color_hex: cls.color_hex,
          eval_before: evalBefore,
          eval_after: evalAfter,
          best_move: bestMoves[m],
        };
        movesData.push(entry);

        if (color === 'white') {
          whiteMoves.push(entry);
        } else {
          blackMoves.push(entry);
          moveNum++;
        }
      }

      return {
        moves: movesData,
        white: buildStyleProfile(whiteMoves),
        black: buildStyleProfile(blackMoves),
      };
    });
  }

  return {
    toWhiteScore: toWhiteScore,
    scoreToSortableCp: scoreToSortableCp,
    computeMoveLoss: computeMoveLoss,
    classifyMove: classifyMove,
    buildStyleProfile: buildStyleProfile,
    formatEvalText: formatEvalText,
    evalToBarPercent: evalToBarPercent,
    analyseGameMoves: analyseGameMoves,
  };
}));
