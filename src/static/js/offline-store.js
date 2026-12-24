(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OfflineStore = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DB_NAME = 'my-chess-offline';
  var DB_VERSION = 1;
  var STORE_NAME = 'pending_games';

  function generateUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      var bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      var hex = [];
      for (var i = 0; i < bytes.length; i++) {
        var h = bytes[i].toString(16);
        hex.push(h.length === 1 ? '0' + h : h);
      }
      return (
        hex.slice(0, 4).join('') + '-' +
        hex.slice(4, 6).join('') + '-' +
        hex.slice(6, 8).join('') + '-' +
        hex.slice(8, 10).join('') + '-' +
        hex.slice(10, 16).join('')
      );
    }
    throw new Error('Secure random UUID generator unavailable');
  }

  function openDb(idbFactory) {
    var factory = idbFactory || (typeof indexedDB !== 'undefined' ? indexedDB : null);
    if (!factory) {
      return Promise.reject(new Error('IndexedDB is unavailable in this browser'));
    }
    return new Promise(function (resolve, reject) {
      var req = factory.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (ev) {
        var db = ev.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'client_uuid' });
        }
      };
      req.onsuccess = function (ev) {
        resolve(ev.target.result);
      };
      req.onerror = function () {
        reject(req.error || new Error('Failed to open offline game database'));
      };
    });
  }

  function createIndexedDbStore(idbFactory) {
    function withStore(mode, fn) {
      return openDb(idbFactory).then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, mode);
          var store = tx.objectStore(STORE_NAME);
          var result;
          try {
            result = fn(store);
          } catch (err) {
            db.close();
            reject(err);
            return;
          }
          tx.oncomplete = function () {
            db.close();
            resolve(result && typeof result === 'object' && 'result' in result ? result.result : result);
          };
          tx.onerror = function () {
            db.close();
            reject(tx.error || new Error('IndexedDB transaction failed'));
          };
        });
      });
    }

    return {
      savePendingGame: function (game) {
        if (!game || !game.client_uuid) {
          return Promise.reject(new Error('client_uuid is required'));
        }
        var record = {
          client_uuid: game.client_uuid,
          pgn: game.pgn,
          result: game.result,
          mode: game.mode,
          bot_name: game.bot_name || '',
          player_color: game.player_color || 'white',
          offline: true,
          played_at: game.played_at || new Date().toISOString(),
          owner_id: (game.owner_id !== undefined) ? game.owner_id : null,
          owner_username: game.owner_username || null,
          status: game.status || 'pending',
          error: game.error || null,
          failed_at: game.failed_at || null,
        };
        return withStore('readwrite', function (store) {
          return store.put(record);
        }).then(function () {
          return record;
        });
      },

      getPendingGames: function () {
        return withStore('readonly', function (store) {
          return store.getAll();
        }).then(function (items) {
          return Array.isArray(items) ? items : [];
        });
      },

      getUploadableGames: function () {
        return withStore('readonly', function (store) {
          return store.getAll();
        }).then(function (items) {
          return Array.isArray(items) ? items.filter(function (g) { return g.status !== 'failed'; }) : [];
        });
      },

      markPendingGameFailed: function (clientUuid, errorMsg) {
        return openDb(idbFactory).then(function (db) {
          return new Promise(function (resolve, reject) {
            var tx = db.transaction(STORE_NAME, 'readwrite');
            var store = tx.objectStore(STORE_NAME);
            var req = store.get(clientUuid);
            var updated = null;
            req.onsuccess = function () {
              var existing = req.result;
              if (existing) {
                updated = Object.assign({}, existing, {
                  status: 'failed',
                  error: errorMsg || 'Upload rejected',
                  failed_at: new Date().toISOString(),
                });
                store.put(updated);
              }
            };
            tx.oncomplete = function () {
              db.close();
              resolve(updated);
            };
            tx.onerror = function () {
              db.close();
              reject(tx.error || new Error('Failed to mark game as failed'));
            };
          });
        });
      },

      removePendingGame: function (clientUuid) {
        return withStore('readwrite', function (store) {
          return store.delete(clientUuid);
        });
      },

      countPendingGames: function () {
        return withStore('readonly', function (store) {
          return store.count();
        });
      },

      countUploadableGames: function () {
        return withStore('readonly', function (store) {
          return store.getAll();
        }).then(function (items) {
          if (!Array.isArray(items)) return 0;
          return items.filter(function (g) { return g.status !== 'failed'; }).length;
        });
      },
    };
  }

  var defaultStore = createIndexedDbStore(null);

  return {
    DB_NAME: DB_NAME,
    STORE_NAME: STORE_NAME,
    generateUuid: generateUuid,
    createIndexedDbStore: createIndexedDbStore,
    savePendingGame: function (game) { return defaultStore.savePendingGame(game); },
    getPendingGames: function () { return defaultStore.getPendingGames(); },
    getUploadableGames: function () { return defaultStore.getUploadableGames(); },
    markPendingGameFailed: function (uuid, err) { return defaultStore.markPendingGameFailed(uuid, err); },
    removePendingGame: function (uuid) { return defaultStore.removePendingGame(uuid); },
    countPendingGames: function () { return defaultStore.countPendingGames(); },
    countUploadableGames: function () { return defaultStore.countUploadableGames(); },
  };
}));
