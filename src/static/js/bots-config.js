(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ChessBots = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CHESS_BOTS = [
    {
      id: 'recruit',
      name: 'Recruit',
      approxElo: 400,
      description: 'Ambitious soldier chasing impossible dreams.',
      skillLevel: 0,
      limitStrength: false,
      uciElo: null,
      movetime: 100,
      randomChance: 0.45,
    },
    {
      id: 'guard',
      name: 'Guard',
      approxElo: 700,
      description: 'Loyal protector of kingdom gates.',
      skillLevel: 1,
      limitStrength: false,
      uciElo: null,
      movetime: 150,
      randomChance: 0.30,
    },
    {
      id: 'scout',
      name: 'Scout',
      approxElo: 1000,
      description: 'Wisdom across squares.',
      skillLevel: 3,
      limitStrength: false,
      uciElo: null,
      movetime: 200,
      randomChance: 0.15,
    },
    {
      id: 'squad_leader',
      name: 'Squad Leader',
      approxElo: 1300,
      description: 'Responsible leader.',
      skillLevel: 5,
      limitStrength: true,
      uciElo: 1320,
      movetime: 250,
      randomChance: 0.05,
    },
    {
      id: 'field_captain',
      name: 'Field Captain',
      approxElo: 1700,
      description: 'Veteran commander.',
      skillLevel: 9,
      limitStrength: true,
      uciElo: 1700,
      movetime: 350,
      randomChance: 0,
    },
    {
      id: 'royal_knight',
      name: 'Royal Knight',
      approxElo: 2100,
      description: 'Hero of the kingdom.',
      skillLevel: 13,
      limitStrength: true,
      uciElo: 2100,
      movetime: 550,
      randomChance: 0,
    },
    {
      id: 'grand_marshal',
      name: 'Grand Marshal',
      approxElo: 2500,
      description: 'Supreme strategist.',
      skillLevel: 16,
      limitStrength: true,
      uciElo: 2500,
      movetime: 800,
      randomChance: 0,
    },
    {
      id: 'monarch',
      name: 'Monarch',
      approxElo: 2900,
      description: 'Burdened King.',
      skillLevel: 19,
      limitStrength: true,
      uciElo: 2900,
      movetime: 1100,
      randomChance: 0,
    },
    {
      id: 'sovereign',
      name: 'Sovereign',
      approxElo: 3200,
      description: 'The Creator.',
      skillLevel: 20,
      limitStrength: false,
      uciElo: null,
      movetime: 1500,
      randomChance: 0,
    },
  ];

  function getBotById(botId) {
    for (var i = 0; i < CHESS_BOTS.length; i++) {
      if (CHESS_BOTS[i].id === botId) {
        return CHESS_BOTS[i];
      }
    }
    return null;
  }

  function formatApproxElo(bot) {
    return 'Approx. Elo ~' + bot.approxElo;
  }

  /**
   * Build UCI setoption commands respecting the UCI_Elo min/max bounds
   * reported by the Stockfish binary itself.
   */
  function buildUciOptions(bot, reportedEloRange) {
    var cmds = [
      'setoption name Skill Level value ' + bot.skillLevel,
    ];

    if (
      bot.limitStrength &&
      bot.uciElo !== null &&
      reportedEloRange &&
      typeof reportedEloRange.min === 'number' &&
      typeof reportedEloRange.max === 'number'
    ) {
      var clampedElo = Math.max(
        reportedEloRange.min,
        Math.min(reportedEloRange.max, bot.uciElo)
      );
      cmds.push('setoption name UCI_LimitStrength value true');
      cmds.push('setoption name UCI_Elo value ' + clampedElo);
    } else {
      cmds.push('setoption name UCI_LimitStrength value false');
    }

    return cmds;
  }

  return {
    CHESS_BOTS: CHESS_BOTS,
    getBotById: getBotById,
    formatApproxElo: formatApproxElo,
    buildUciOptions: buildUciOptions,
  };
}));
