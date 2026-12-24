(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./bots-config.js'));
  } else {
    root.ChessEngine = factory(root.ChessBots);
  }
}(typeof self !== 'undefined' ? self : this, function (ChessBots) {
  'use strict';

  function parseUciOptionLine(line) {
    if (!line || line.indexOf('option name UCI_Elo') !== 0) return null;
    var minMatch = line.match(/\bmin\s+(-?\d+)/);
    var maxMatch = line.match(/\bmax\s+(-?\d+)/);
    if (!minMatch || !maxMatch) return null;
    return {
      min: parseInt(minMatch[1], 10),
      max: parseInt(maxMatch[1], 10),
    };
  }

  function parseInfoScoreLine(line) {
    if (!line || line.indexOf('info ') !== 0) return null;
    var multipvMatch = line.match(/\bmultipv\s+(\d+)/);
    if (multipvMatch && multipvMatch[1] !== '1') return null;

    var scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
    if (!scoreMatch) return null;

    var depthMatch = line.match(/\bdepth\s+(\d+)/);
    var isBound = /\b(lowerbound|upperbound)\b/.test(line);

    return {
      type: scoreMatch[1],
      value: parseInt(scoreMatch[2], 10),
      depth: depthMatch ? parseInt(depthMatch[1], 10) : 0,
      isBound: isBound,
    };
  }

  function StockfishClient(workerUrlOrFactory) {
    this._workerSource = workerUrlOrFactory || '/static/vendor/stockfish/stockfish-19-lite-single.js';
    this._worker = null;
    this._initPromise = null;
    this._queue = Promise.resolve();
    this._lineListener = null;
    this._errorReject = null;
    this._lastOptionKey = null;
    this.uciEloRange = null;
  }

  StockfishClient.prototype._attachWorkerHandlers = function (worker) {
    var self = this;
    worker.onmessage = function (ev) {
      var text = typeof ev === 'string' ? ev : (ev && typeof ev.data === 'string' ? ev.data : '');
      if (!text) return;
      var lines = text.split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (line && self._lineListener) {
          self._lineListener(line);
        }
      }
    };
    worker.onerror = function (err) {
      var message = (err && err.message) ? err.message : 'Stockfish worker error';
      self._handleFatalError(new Error(message));
    };
    worker.onmessageerror = function () {
      self._handleFatalError(new Error('Stockfish worker message error'));
    };
  };

  StockfishClient.prototype._handleFatalError = function (err) {
    this._initPromise = null;
    if (this._worker) {
      try {
        this._worker.terminate();
      } catch (_) {}
      this._worker = null;
    }
    if (this._errorReject) {
      var reject = this._errorReject;
      this._errorReject = null;
      this._lineListener = null;
      reject(err);
    }
  };

  StockfishClient.prototype._send = function (cmd) {
    if (!this._worker) {
      throw new Error('Stockfish worker is not running');
    }
    this._worker.postMessage(cmd);
  };

  StockfishClient.prototype._sendAndWait = function (commands, matcher, timeoutMs) {
    var self = this;
    return new Promise(function (resolve, reject) {
      var timer = null;
      var settled = false;

      function cleanup() {
        if (timer) clearTimeout(timer);
        self._lineListener = null;
        self._errorReject = null;
      }

      self._errorReject = function (err) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      self._lineListener = function (line) {
        if (settled) return;
        try {
          var done = matcher(line);
          if (done !== undefined) {
            settled = true;
            cleanup();
            resolve(done);
          }
        } catch (err) {
          settled = true;
          cleanup();
          reject(err);
        }
      };

      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(function () {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Stockfish timed out waiting for engine response'));
        }, timeoutMs);
      }

      try {
        for (var i = 0; i < commands.length; i++) {
          self._send(commands[i]);
        }
      } catch (err) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        }
      }
    });
  };

  StockfishClient.prototype._enqueue = function (taskFn) {
    var run = this._queue.then(taskFn, taskFn);
    this._queue = run.catch(function () {});
    return run;
  };

  StockfishClient.prototype.init = function () {
    if (this._initPromise) return this._initPromise;
    var self = this;

    this._initPromise = (function () {
      try {
        self._worker = typeof self._workerSource === 'function'
          ? self._workerSource()
          : new Worker(self._workerSource);
      } catch (err) {
        self._initPromise = null;
        return Promise.reject(new Error('Failed to start Stockfish worker: ' + err.message));
      }

      self._attachWorkerHandlers(self._worker);
      self.uciEloRange = null;
      self._lastOptionKey = null;

      return self._sendAndWait(['uci'], function (line) {
        var eloOpt = parseUciOptionLine(line);
        if (eloOpt) {
          self.uciEloRange = eloOpt;
        }
        if (line === 'uciok') {
          return true;
        }
        return undefined;
      }, 15000).then(function () {
        return self._sendAndWait(['isready'], function (line) {
          if (line === 'readyok') return true;
          return undefined;
        }, 15000);
      }).catch(function (err) {
        self._handleFatalError(err);
        throw err;
      });
    })();

    return this._initPromise;
  };

  StockfishClient.prototype._applyOptions = function (optionCmds) {
    var key = optionCmds.join('|');
    if (this._lastOptionKey === key) {
      return Promise.resolve();
    }
    var self = this;
    var cmds = optionCmds.concat(['isready']);
    return this._sendAndWait(cmds, function (line) {
      if (line === 'readyok') return true;
      return undefined;
    }, 10000).then(function () {
      self._lastOptionKey = key;
    });
  };

  StockfishClient.prototype.newGame = function () {
    var self = this;
    return this.init().then(function () {
      return self._enqueue(function () {
        return self._sendAndWait(['ucinewgame', 'isready'], function (line) {
          if (line === 'readyok') return true;
          return undefined;
        }, 10000);
      });
    });
  };

  StockfishClient.prototype.evaluatePosition = function (fen, opts) {
    var self = this;
    var options = opts || {};
    var depth = typeof options.depth === 'number' ? options.depth : 10;
    var movetime = typeof options.movetime === 'number' ? options.movetime : 300;
    var goCmd = 'go depth ' + depth + (movetime > 0 ? ' movetime ' + movetime : '');
    var timeoutMs = Math.max(10000, movetime + 8000);

    return this.init().then(function () {
      return self._enqueue(function () {
        var fullStrengthCmds = [
          'setoption name Skill Level value 20',
          'setoption name UCI_LimitStrength value false',
        ];
        return self._applyOptions(fullStrengthCmds).then(function () {
          var latestExact = null;
          var latestBound = null;
          return self._sendAndWait(
            ['position fen ' + fen, goCmd],
            function (line) {
              var parsed = parseInfoScoreLine(line);
              if (parsed) {
                if (parsed.isBound) {
                  latestBound = parsed;
                } else {
                  latestExact = parsed;
                }
              }
              if (line.indexOf('bestmove ') === 0) {
                var parts = line.split(/\s+/);
                var bestMove = parts[1] || null;
                var chosen = latestExact || latestBound;
                return {
                  bestMove: bestMove === '(none)' ? null : bestMove,
                  rawScore: chosen ? { type: chosen.type, value: chosen.value } : null,
                  depth: chosen ? chosen.depth : 0,
                };
              }
              return undefined;
            },
            timeoutMs
          );
        });
      });
    });
  };

  StockfishClient.prototype.getBotMove = function (fen, botConfig, legalMovesUci) {
    var self = this;
    return this.init().then(function () {
      if (
        botConfig.randomChance > 0 &&
        Math.random() < botConfig.randomChance &&
        Array.isArray(legalMovesUci) &&
        legalMovesUci.length > 0
      ) {
        var idx = Math.floor(Math.random() * legalMovesUci.length);
        return {
          move: legalMovesUci[idx],
          rawScore: null,
          usedRandom: true,
        };
      }

      return self._enqueue(function () {
        var optionCmds = ChessBots.buildUciOptions(botConfig, self.uciEloRange);
        var movetime = botConfig.movetime || 300;
        var timeoutMs = Math.max(10000, movetime + 8000);
        return self._applyOptions(optionCmds).then(function () {
          var latestExact = null;
          var latestBound = null;
          return self._sendAndWait(
            ['position fen ' + fen, 'go movetime ' + movetime],
            function (line) {
              var parsed = parseInfoScoreLine(line);
              if (parsed) {
                if (parsed.isBound) {
                  latestBound = parsed;
                } else {
                  latestExact = parsed;
                }
              }
              if (line.indexOf('bestmove ') === 0) {
                var parts = line.split(/\s+/);
                var bestMove = parts[1] || null;
                if (!bestMove || bestMove === '(none)') {
                  throw new Error('Stockfish returned no legal move');
                }
                var chosen = latestExact || latestBound;
                return {
                  move: bestMove,
                  rawScore: chosen ? { type: chosen.type, value: chosen.value } : null,
                  usedRandom: false,
                };
              }
              return undefined;
            },
            timeoutMs
          );
        });
      });
    });
  };

  StockfishClient.prototype.terminate = function () {
    this._initPromise = null;
    this._lineListener = null;
    this._errorReject = null;
    if (this._worker) {
      try {
        this._worker.terminate();
      } catch (_) {}
      this._worker = null;
    }
  };

  return {
    StockfishClient: StockfishClient,
    parseUciOptionLine: parseUciOptionLine,
    parseInfoScoreLine: parseInfoScoreLine,
  };
}));
