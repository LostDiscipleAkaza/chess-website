(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./offline-store.js'));
  } else {
    root.PwaSync = factory(root.OfflineStore);
  }
}(typeof self !== 'undefined' ? self : this, function (OfflineStore) {
  'use strict';

  var ACTIVE_USER_KEY = 'mychess_active_user';

  function createMemorySessionStorage() {
    var map = {};
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null; },
      setItem: function (k, v) { map[k] = String(v); },
      removeItem: function (k) { delete map[k]; },
    };
  }

  function resolveSessionStorage(customStorage) {
    if (customStorage) return customStorage;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage;
      }
    } catch (_) {
      // Ignore storage access errors in restricted contexts
    }
    return createMemorySessionStorage();
  }

  function isCsrfResponse(res) {
    if (!res || res.status !== 400 || !res.data) return false;
    if (res.data.csrf_error === true) return true;
    return typeof res.data.error === 'string' && /csrf/i.test(res.data.error);
  }

  function belongsToSession(item, session) {
    var hasOwnerId = item.owner_id !== undefined && item.owner_id !== null;
    var hasOwnerName = typeof item.owner_username === 'string' && item.owner_username.length > 0;
    if (!hasOwnerId && !hasOwnerName) {
      return true;
    }
    if (hasOwnerId && session.user_id !== undefined && session.user_id !== null) {
      return item.owner_id === session.user_id;
    }
    if (hasOwnerName && typeof session.username === 'string' && session.username.length > 0) {
      return item.owner_username === session.username;
    }
    return false;
  }

  function createSyncManager(deps) {
    var d = deps || {};
    var store = d.store || OfflineStore;
    var fetchFn = d.fetch || (typeof fetch === 'function' ? fetch.bind(window) : null);
    var isOnlineFn = d.isOnline || function () {
      return typeof navigator !== 'undefined' ? navigator.onLine : true;
    };
    var sessionStorage = resolveSessionStorage(d.sessionStorage);
    var syncInFlight = null;

    function getActiveUser() {
      try {
        var raw = sessionStorage.getItem(ACTIVE_USER_KEY);
        if (!raw) return null;
        var parsed = JSON.parse(raw);
        if (!parsed || (parsed.user_id == null && !parsed.username)) return null;
        return {
          user_id: parsed.user_id !== undefined ? parsed.user_id : null,
          username: parsed.username || null,
        };
      } catch (_) {
        return null;
      }
    }

    function setActiveUserFromSession(session) {
      try {
        if (session && session.authenticated && (session.user_id != null || session.username)) {
          sessionStorage.setItem(ACTIVE_USER_KEY, JSON.stringify({
            user_id: session.user_id !== undefined ? session.user_id : null,
            username: session.username || null,
          }));
        } else if (session && session.authenticated === false) {
          sessionStorage.removeItem(ACTIVE_USER_KEY);
        }
      } catch (_) {
        // Ignore storage quota errors
      }
    }

    function clearActiveUser() {
      try {
        sessionStorage.removeItem(ACTIVE_USER_KEY);
      } catch (_) {
        // Ignore
      }
    }

    function markItemFailed(item, errorMsg) {
      if (typeof store.markPendingGameFailed === 'function') {
        return store.markPendingGameFailed(item.client_uuid, errorMsg);
      }
      return store.savePendingGame(Object.assign({}, item, {
        status: 'failed',
        error: errorMsg,
        failed_at: new Date().toISOString(),
      }));
    }

    function getUploadable() {
      if (typeof store.getUploadableGames === 'function') {
        return store.getUploadableGames();
      }
      return store.getPendingGames().then(function (items) {
        return items.filter(function (g) { return g.status !== 'failed'; });
      });
    }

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
      }).then(function (session) {
        setActiveUserFromSession(session);
        return session;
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
      var activeUser = getActiveUser();
      var record = {
        client_uuid: clientUuid,
        pgn: gameData.pgn,
        result: gameData.result,
        mode: gameData.mode,
        bot_name: gameData.bot_name || '',
        player_color: gameData.player_color || 'white',
        offline: playedOffline,
        played_at: gameData.played_at || new Date().toISOString(),
        owner_id: activeUser ? activeUser.user_id : null,
        owner_username: activeUser ? activeUser.username : null,
      };

      if (!isOnlineFn()) {
        return store.savePendingGame(record).then(function () {
          return { savedOffline: true, queued: true, rated: false, client_uuid: clientUuid };
        });
      }

      return fetchSession()
        .then(function (session) {
          if (!session.authenticated) {
            var guestRecord = Object.assign({}, record, { owner_id: null, owner_username: null });
            if (playedOffline) {
              return store.savePendingGame(guestRecord).then(function () {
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

          var ownedRecord = Object.assign({}, record, {
            owner_id: session.user_id !== undefined ? session.user_id : null,
            owner_username: session.username || null,
          });

          return uploadGame(ownedRecord, session.csrf_token).then(function (res) {
            if (!res.ok) {
              if (res.status >= 500) {
                return store.savePendingGame(Object.assign({}, ownedRecord, { offline: true })).then(function () {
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
          return getUploadable().then(function (items) {
            return { synced: 0, pending: items.length, failed: 0, offline: true };
          });
        }

        return store.getPendingGames().then(function (allItems) {
          var existingFailed = allItems.filter(function (g) { return g.status === 'failed'; });
          var candidateItems = allItems.filter(function (g) { return g.status !== 'failed'; });

          if (!candidateItems.length) {
            return {
              synced: 0,
              pending: 0,
              failed: existingFailed.length,
              failedGames: existingFailed,
            };
          }

          return fetchSession().then(function (session) {
            if (!session.authenticated) {
              return {
                synced: 0,
                pending: candidateItems.length,
                failed: existingFailed.length,
                requiresLogin: true,
              };
            }

            var eligibleItems = [];
            var otherAccountCount = 0;
            candidateItems.forEach(function (item) {
              if (belongsToSession(item, session)) {
                eligibleItems.push(item);
              } else {
                otherAccountCount++;
              }
            });

            if (!eligibleItems.length) {
              return {
                synced: 0,
                pending: candidateItems.length,
                failed: existingFailed.length,
                otherAccountPending: otherAccountCount,
              };
            }

            var syncedCount = 0;
            var newlyFailed = [];
            var chain = Promise.resolve();

            eligibleItems.forEach(function (item) {
              chain = chain.then(function () {
                var payload = {
                  pgn: item.pgn,
                  result: item.result,
                  mode: item.mode,
                  bot_name: item.bot_name,
                  player_color: item.player_color,
                  client_uuid: item.client_uuid,
                  played_at: item.played_at,
                  offline: true,
                };
                return uploadGame(payload, session.csrf_token).then(function (res) {
                  if (res.ok && (res.data.game_id || res.data.duplicate)) {
                    syncedCount++;
                    return store.removePendingGame(item.client_uuid);
                  }
                  if (res.status === 401) {
                    throw Object.assign(
                      new Error('Login required to sync offline games'),
                      { stopCode: 401 }
                    );
                  }
                  if (isCsrfResponse(res)) {
                    throw Object.assign(
                      new Error((res.data && res.data.error) || 'CSRF validation failed'),
                      { stopCode: 400, csrfError: true }
                    );
                  }
                  if (res.status >= 400 && res.status < 500) {
                    var errMsg = (res.data && res.data.error) || ('Rejected offline game (HTTP ' + res.status + ')');
                    newlyFailed.push({
                      client_uuid: item.client_uuid,
                      status: res.status,
                      error: errMsg,
                    });
                    return markItemFailed(item, errMsg);
                  }
                  throw new Error((res.data && res.data.error) || ('Server error (HTTP ' + res.status + ')'));
                });
              });
            });

            return chain.then(function () {
              return getUploadable().then(function (remaining) {
                return {
                  synced: syncedCount,
                  failed: newlyFailed.length,
                  failedGames: newlyFailed,
                  totalFailed: existingFailed.length + newlyFailed.length,
                  pending: remaining.length,
                  otherAccountPending: otherAccountCount,
                  error: newlyFailed.length ? newlyFailed[0].error : undefined,
                };
              });
            }).catch(function (err) {
              return getUploadable().then(function (remaining) {
                return {
                  synced: syncedCount,
                  failed: newlyFailed.length,
                  failedGames: newlyFailed,
                  totalFailed: existingFailed.length + newlyFailed.length,
                  pending: remaining.length,
                  otherAccountPending: otherAccountCount,
                  requiresLogin: Boolean(err && err.stopCode === 401),
                  csrfError: Boolean(err && err.csrfError),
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
      clearActiveUser: clearActiveUser,
      getActiveUser: getActiveUser,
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
    if (!detail || typeof document === 'undefined') return;

    var parts = [];
    if (detail.synced > 0) {
      parts.push('Uploaded ' + detail.synced + ' offline game' + (detail.synced === 1 ? '' : 's') + ' (unrated).');
    }
    if (detail.failed > 0) {
      var firstErr = (detail.failedGames && detail.failedGames[0] && detail.failedGames[0].error)
        || detail.error || 'Rejected by server';
      parts.push(detail.failed + ' offline game' + (detail.failed === 1 ? '' : 's') + ' failed to upload (' + firstErr + ').');
    }
    if (detail.otherAccountPending > 0) {
      parts.push(detail.otherAccountPending + ' offline game' + (detail.otherAccountPending === 1 ? '' : 's') + ' belong to another account and stayed queued.');
    }
    if (!parts.length) return;

    var el = document.getElementById('pwa-sync-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pwa-sync-toast';
      el.className = 'pwa-banner pwa-banner-sync';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    el.textContent = parts.join(' ');
    el.hidden = false;
    setTimeout(function () {
      if (el) el.hidden = true;
    }, 6000);
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', function () {
      registerServiceWorker();
      if (defaultManager) {
        defaultManager.syncPendingGames().then(dispatchSyncNotice).catch(function () {});
      }
    });
    document.addEventListener('click', function (ev) {
      if (!defaultManager || !ev.target || typeof ev.target.closest !== 'function') return;
      var link = ev.target.closest('a[href]');
      if (!link) return;
      try {
        var url = new URL(link.getAttribute('href'), window.location.origin);
        if (url.pathname === '/logout') {
          defaultManager.clearActiveUser();
        }
      } catch (_) {
        // Ignore malformed links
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
    clearActiveUser: function () { if (defaultManager) defaultManager.clearActiveUser(); },
    registerServiceWorker: registerServiceWorker,
  };
}));
