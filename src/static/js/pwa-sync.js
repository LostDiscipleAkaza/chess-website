(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./offline-store.js'));
  } else {
    root.PwaSync = factory(root.OfflineStore);
  }
}(typeof self !== 'undefined' ? self : this, function (OfflineStore) {
  'use strict';

  function createSyncManager(deps) {
    var d = deps || {};
    var store = d.store || OfflineStore;
    var fetchFn = d.fetch || (typeof fetch === 'function' ? fetch.bind(window) : null);
    var isOnlineFn = d.isOnline || function () {
      return typeof navigator !== 'undefined' ? navigator.onLine : true;
    };
    var syncInFlight = null;

    function fetchSession() {
      if (!fetchFn) {
        return Promise.reject(new Error('fetch is unavailable'));
      }
      return fetchFn('/api/session', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      }).then(function (r) {
        if (!r.ok) {
          throw new Error('Session check failed (HTTP ' + r.status + ')');
        }
        return r.json();
      });
    }

    function uploadGame(payload, csrfToken) {
      return fetchFn('/api/save', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken,
        },
        body: JSON.stringify(payload),
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          return { ok: r.ok, status: r.status, data: data };
        });
      });
    }

    function saveGameOrQueue(gameData) {
      var clientUuid = gameData.client_uuid || store.generateUuid();
      var playedOffline = Boolean(gameData.played_offline) || !isOnlineFn();
      var record = {
        client_uuid: clientUuid,
        pgn: gameData.pgn,
        result: gameData.result,
        mode: gameData.mode,
        bot_name: gameData.bot_name || '',
        player_color: gameData.player_color || 'white',
        offline: playedOffline,
        played_at: gameData.played_at || new Date().toISOString(),
      };

      if (!isOnlineFn()) {
        return store.savePendingGame(record).then(function () {
          return { savedOffline: true, queued: true, rated: false, client_uuid: clientUuid };
        });
      }

      return fetchSession()
        .then(function (session) {
          if (!session.authenticated) {
            if (playedOffline) {
              return store.savePendingGame(record).then(function () {
                return {
                  savedOffline: true,
                  queued: true,
                  requiresLogin: true,
                  rated: false,
                  client_uuid: clientUuid,
                };
              });
            }
            return { requiresLogin: true, client_uuid: clientUuid };
          }

          return uploadGame(record, session.csrf_token).then(function (res) {
            if (!res.ok) {
              if (res.status >= 500) {
                return store.savePendingGame(Object.assign({}, record, { offline: true })).then(function () {
                  return {
                    savedOffline: true,
                    queued: true,
                    rated: false,
                    client_uuid: clientUuid,
                    warning: res.data.error || ('HTTP ' + res.status),
                  };
                });
              }
              return { error: res.data.error || ('Could not save game (HTTP ' + res.status + ')'), status: res.status };
            }
            return Object.assign({ savedOnline: true }, res.data);
          });
        })
        .catch(function () {
          return store.savePendingGame(Object.assign({}, record, { offline: true })).then(function () {
            return { savedOffline: true, queued: true, rated: false, client_uuid: clientUuid };
          });
        });
    }

    function syncPendingGames() {
      if (syncInFlight) return syncInFlight;

      syncInFlight = Promise.resolve().then(function () {
        if (!isOnlineFn()) {
          return store.getPendingGames().then(function (items) {
            return { synced: 0, pending: items.length, offline: true };
          });
        }

        return store.getPendingGames().then(function (items) {
          if (!items.length) {
            return { synced: 0, pending: 0 };
          }

          return fetchSession().then(function (session) {
            if (!session.authenticated) {
              return { synced: 0, pending: items.length, requiresLogin: true };
            }

            var syncedCount = 0;
            var chain = Promise.resolve();

            items.forEach(function (item) {
              chain = chain.then(function () {
                var payload = {
                  pgn: item.pgn,
                  result: item.result,
                  mode: item.mode,
                  bot_name: item.bot_name,
                  player_color: item.player_color,
                  client_uuid: item.client_uuid,
                  offline: true,
                };
                return uploadGame(payload, session.csrf_token).then(function (res) {
                  if (res.ok && (res.data.game_id || res.data.duplicate)) {
                    syncedCount++;
                    return store.removePendingGame(item.client_uuid);
                  }
                  if (res.status === 401) {
                    throw Object.assign(new Error('Login required to sync offline games'), { stopCode: 401 });
                  }
                  if (res.status >= 400 && res.status < 500) {
                    throw Object.assign(
                      new Error(res.data.error || ('Rejected offline game (HTTP ' + res.status + ')')),
                      { stopCode: res.status }
                    );
                  }
                  throw new Error(res.data.error || ('Server error (HTTP ' + res.status + ')'));
                });
              });
            });

            return chain.then(function () {
              return store.getPendingGames().then(function (remaining) {
                return { synced: syncedCount, pending: remaining.length };
              });
            }).catch(function (err) {
              return store.getPendingGames().then(function (remaining) {
                return {
                  synced: syncedCount,
                  pending: remaining.length,
                  requiresLogin: err && err.stopCode === 401,
                  error: err ? err.message : 'Sync failed',
                };
              });
            });
          });
        });
      }).finally(function () {
        syncInFlight = null;
      });

      return syncInFlight;
    }

    return {
      fetchSession: fetchSession,
      saveGameOrQueue: saveGameOrQueue,
      syncPendingGames: syncPendingGames,
    };
  }

  var defaultManager = (typeof window !== 'undefined') ? createSyncManager() : null;

  function showUpdateBanner(waitingWorker) {
    if (typeof document === 'undefined' || !waitingWorker) return;
    var existing = document.getElementById('pwa-update-banner');
    if (existing) return;

    var banner = document.createElement('div');
    banner.id = 'pwa-update-banner';
    banner.className = 'pwa-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');

    var text = document.createElement('span');
    text.textContent = 'A new version of My Chess is ready.';

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-sm';
    btn.textContent = 'Reload to Update';
    btn.addEventListener('click', function () {
      btn.disabled = true;
      btn.textContent = 'Updating...';
      waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    });

    banner.appendChild(text);
    banner.appendChild(btn);
    document.body.appendChild(banner);
  }

  function registerServiceWorker() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return Promise.resolve(null);
    }

    var refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    return navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(function (reg) {
      if (reg.waiting && navigator.serviceWorker.controller) {
        showUpdateBanner(reg.waiting);
      }
      reg.addEventListener('updatefound', function () {
        var nextWorker = reg.installing;
        if (!nextWorker) return;
        nextWorker.addEventListener('statechange', function () {
          if (nextWorker.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateBanner(nextWorker);
          }
        });
      });
      return reg;
    }).catch(function (err) {
      console.warn('Service worker registration failed:', err);
      return null;
    });
  }

  function dispatchSyncNotice(detail) {
    if (typeof window === 'undefined' || typeof CustomEvent !== 'function') return;
    window.dispatchEvent(new CustomEvent('mychess:sync', { detail: detail }));
    var el = document.getElementById('pwa-sync-toast');
    if (detail && detail.synced > 0) {
      if (!el && typeof document !== 'undefined') {
        el = document.createElement('div');
        el.id = 'pwa-sync-toast';
        el.className = 'pwa-banner pwa-banner-sync';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        document.body.appendChild(el);
      }
      if (el) {
        el.textContent = 'Uploaded ' + detail.synced + ' offline game' + (detail.synced === 1 ? '' : 's') + ' (unrated).';
        el.hidden = false;
        setTimeout(function () {
          if (el) el.hidden = true;
        }, 5000);
      }
    }
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', function () {
      registerServiceWorker();
      if (defaultManager) {
        defaultManager.syncPendingGames().then(dispatchSyncNotice).catch(function () {});
      }
    });
    window.addEventListener('online', function () {
      if (defaultManager) {
        defaultManager.syncPendingGames().then(dispatchSyncNotice).catch(function () {});
      }
    });
  }

  return {
    createSyncManager: createSyncManager,
    fetchSession: function () { return defaultManager.fetchSession(); },
    saveGameOrQueue: function (g) { return defaultManager.saveGameOrQueue(g); },
    syncPendingGames: function () { return defaultManager.syncPendingGames(); },
    registerServiceWorker: registerServiceWorker,
  };
}));
