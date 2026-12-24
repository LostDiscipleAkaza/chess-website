(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Premove = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FILES = 'abcdefgh';

  function squareToCoords(sq) {
    if (typeof sq !== 'string' || sq.length !== 2) return null;
    var f = FILES.indexOf(sq[0]);
    var r = parseInt(sq[1], 10) - 1;
    if (f < 0 || f > 7 || isNaN(r) || r < 0 || r > 7) return null;
    return { f: f, r: r };
  }

  function coordsToSquare(f, r) {
    if (f < 0 || f > 7 || r < 0 || r > 7) return null;
    return FILES[f] + (r + 1);
  }

  function addRayTargets(targets, f, r, df, dr) {
    var cf = f + df;
    var cr = r + dr;
    while (cf >= 0 && cf <= 7 && cr >= 0 && cr <= 7) {
      targets.push(coordsToSquare(cf, cr));
      cf += df;
      cr += dr;
    }
  }

  /**
   * Compute all destination squares reachable by the piece at `fromSquare`
   * under standard chess movement rules, ignoring current blockers so players
   * can premove recaptures, exchanges, and blocked lines cleanly.
   */
  function getPremoveTargets(chess, fromSquare, playerColor) {
    if (!chess || typeof chess.get !== 'function') return [];
    var piece = chess.get(fromSquare);
    if (!piece || piece.color !== playerColor) return [];

    var pos = squareToCoords(fromSquare);
    if (!pos) return [];

    var targets = [];
    var f = pos.f;
    var r = pos.r;
    var i, sq;

    if (piece.type === 'p') {
      var dir = playerColor === 'w' ? 1 : -1;
      var startRank = playerColor === 'w' ? 1 : 6;
      sq = coordsToSquare(f, r + dir);
      if (sq) targets.push(sq);
      if (r === startRank) {
        sq = coordsToSquare(f, r + 2 * dir);
        if (sq) targets.push(sq);
      }
      var capLeft = coordsToSquare(f - 1, r + dir);
      var capRight = coordsToSquare(f + 1, r + dir);
      if (capLeft) targets.push(capLeft);
      if (capRight) targets.push(capRight);
    } else if (piece.type === 'n') {
      var jumps = [
        [-2, -1], [-2, 1], [-1, -2], [-1, 2],
        [1, -2], [1, 2], [2, -1], [2, 1],
      ];
      for (i = 0; i < jumps.length; i++) {
        sq = coordsToSquare(f + jumps[i][0], r + jumps[i][1]);
        if (sq) targets.push(sq);
      }
    } else if (piece.type === 'b') {
      addRayTargets(targets, f, r, 1, 1);
      addRayTargets(targets, f, r, 1, -1);
      addRayTargets(targets, f, r, -1, 1);
      addRayTargets(targets, f, r, -1, -1);
    } else if (piece.type === 'r') {
      addRayTargets(targets, f, r, 1, 0);
      addRayTargets(targets, f, r, -1, 0);
      addRayTargets(targets, f, r, 0, 1);
      addRayTargets(targets, f, r, 0, -1);
    } else if (piece.type === 'q') {
      addRayTargets(targets, f, r, 1, 1);
      addRayTargets(targets, f, r, 1, -1);
      addRayTargets(targets, f, r, -1, 1);
      addRayTargets(targets, f, r, -1, -1);
      addRayTargets(targets, f, r, 1, 0);
      addRayTargets(targets, f, r, -1, 0);
      addRayTargets(targets, f, r, 0, 1);
      addRayTargets(targets, f, r, 0, -1);
    } else if (piece.type === 'k') {
      for (var df = -1; df <= 1; df++) {
        for (var dr = -1; dr <= 1; dr++) {
          if (df === 0 && dr === 0) continue;
          sq = coordsToSquare(f + df, r + dr);
          if (sq) targets.push(sq);
        }
      }
      if (typeof chess.fen === 'function') {
        var castlingRights = (chess.fen().split(' ')[2] || '');
        if (playerColor === 'w' && fromSquare === 'e1') {
          if (castlingRights.indexOf('K') !== -1) targets.push('g1');
          if (castlingRights.indexOf('Q') !== -1) targets.push('c1');
        } else if (playerColor === 'b' && fromSquare === 'e8') {
          if (castlingRights.indexOf('k') !== -1) targets.push('g8');
          if (castlingRights.indexOf('q') !== -1) targets.push('c8');
        }
      }
    }

    return targets;
  }

  function isValidPremoveMove(chess, fromSquare, toSquare, playerColor) {
    if (!fromSquare || !toSquare || fromSquare === toSquare) return false;
    return getPremoveTargets(chess, fromSquare, playerColor).indexOf(toSquare) !== -1;
  }

  function isPremovePromotion(chess, fromSquare, toSquare, playerColor) {
    if (!isValidPremoveMove(chess, fromSquare, toSquare, playerColor)) return false;
    var piece = chess.get(fromSquare);
    if (!piece || piece.type !== 'p') return false;
    return (playerColor === 'w' && toSquare[1] === '8') || (playerColor === 'b' && toSquare[1] === '1');
  }

  /**
   * Verify whether a queued premove is strictly legal in the current board state
   * after the opponent finishes moving.
   */
  function findMatchingLegalMove(chess, premove) {
    if (!chess || !premove || !premove.from || !premove.to) return null;
    var legalMoves = chess.moves({ square: premove.from, verbose: true });
    var desiredPromo = premove.promotion || 'q';
    for (var i = 0; i < legalMoves.length; i++) {
      var m = legalMoves[i];
      if (m.to !== premove.to) continue;
      if (m.promotion) {
        if (m.promotion === desiredPromo) return m;
      } else {
        return m;
      }
    }
    return null;
  }

  return {
    getPremoveTargets: getPremoveTargets,
    isValidPremoveMove: isValidPremoveMove,
    isPremovePromotion: isPremovePromotion,
    findMatchingLegalMove: findMatchingLegalMove,
  };
}));
