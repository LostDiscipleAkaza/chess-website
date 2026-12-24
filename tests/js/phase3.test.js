'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const JS_DIR = path.resolve(__dirname, '../../src/static/js');
const OfflineStore = require(path.join(JS_DIR, 'offline-store.js'));
const PwaSync = require(path.join(JS_DIR, 'pwa-sync.js'));

/**
 * In-memory mock implementing the OfflineStore interface (persisted across
 * simulated page reloads within a test).
 */
function createMemoryStore() {
  const rows = new Map();
  return {
    generateUuid: OfflineStore.generateUuid,
    async savePendingGame(game) {
      const rec = { ...game, offline: true };
      rows.set(rec.client_uuid, rec);
      return rec;
    },
    async getPendingGames() {
      return Array.from(rows.values());
    },
    async removePendingGame(uuid) {
      rows.delete(uuid);
    },
    async countPendingGames() {
      return rows.size;
    },
  };
}

/**
 * Stateful server simulator enforcing CSRF, auth, client_uuid deduplication,
 * and unrated offline games.
 */
function createMockServer({ authenticated = true } = {}) {
  let authed = authenticated;
  const savedGames = new Map();
  const saveRequests = [];
  let transientFailuresRemaining = 0;

  return {
    setAuthenticated(v) { authed = v; },
    failNextSaves(n) { transientFailuresRemaining = n; },
    getSavedGames() { return Array.from(savedGames.values()); },
    getSaveRequestCount() { return saveRequests.length; },
    async fetch(url, opts = {}) {
      if (url === '/api/session') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              authenticated: authed,
              username: authed ? 'alice' : null,
              csrf_token: 'csrf-123',
            };
          },
        };
      }
      if (url === '/api/save') {
        const body = JSON.parse(opts.body);
        saveRequests.push(body);
        if (transientFailuresRemaining > 0) {
          transientFailuresRemaining--;
          return {
            ok: false,
            status: 503,
            async json() { return { error: 'Temporary outage' }; },
          };
        }
        if (!authed) {
          return {
            ok: false,
            status: 401,
            async json() { return { error: 'Login required' }; },
          };
        }
        if (opts.headers['X-CSRFToken'] !== 'csrf-123') {
          return {
            ok: false,
            status: 400,
            async json() { return { error: 'Invalid CSRF' }; },
          };
        }
        if (savedGames.has(body.client_uuid)) {
          const existing = savedGames.get(body.client_uuid);
          return {
            ok: true,
            status: 200,
            async json() {
              return { status: 'saved', duplicate: true, game_id: existing.id, rated: existing.rated };
            },
          };
        }
        const entry = {
          id: savedGames.size + 1,
          ...body,
          rated: body.mode === 'bot' && !body.offline,
        };
        savedGames.set(body.client_uuid, entry);
        return {
          ok: true,
          status: 200,
          async json() {
            return { status: 'saved', duplicate: false, game_id: entry.id, rated: entry.rated };
          },
        };
      }
      throw new Error('Unexpected fetch URL: ' + url);
    },
  };
}

test('OfflineStore generates valid v4 UUIDs', () => {
  const id1 = OfflineStore.generateUuid();
  const id2 = OfflineStore.generateUuid();
  assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.notEqual(id1, id2);
});

test('Load once -> go offline -> reload -> finish bot game -> reconnect -> syncs exactly once (unrated)', async () => {
  const persistedDb = createMemoryStore();
  const server = createMockServer({ authenticated: true });
  let online = true;

  // 1. Online initial load: nothing pending
  const mgrOnline = PwaSync.createSyncManager({
    store: persistedDb,
    fetch: server.fetch,
    isOnline: () => online,
  });
  const s0 = await mgrOnline.syncPendingGames();
  assert.equal(s0.synced, 0);
  assert.equal(s0.pending, 0);

  // 2. Go offline & simulate page reload (new manager instance reading same IndexedDB)
  online = false;
  const mgrOfflineReloaded = PwaSync.createSyncManager({
    store: persistedDb,
    fetch: () => { throw new Error('Network offline'); },
    isOnline: () => online,
  });
  const sOffline = await mgrOfflineReloaded.syncPendingGames();
  assert.equal(sOffline.offline, true);
  assert.equal(sOffline.synced, 0);

  // 3. Finish a bot game offline and save -> stored in IndexedDB with client_uuid
  const gameUuid = OfflineStore.generateUuid();
  const saveRes = await mgrOfflineReloaded.saveGameOrQueue({
    pgn: '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
    result: '1-0',
    mode: 'bot',
    bot_name: 'recruit',
    player_color: 'white',
    client_uuid: gameUuid,
    played_offline: true,
  });
  assert.equal(saveRes.savedOffline, true);
  assert.equal(saveRes.rated, false);
  assert.equal(await persistedDb.countPendingGames(), 1);
  assert.equal(server.getSavedGames().length, 0);

  // 4. Reconnect & trigger concurrent sync calls (e.g. online event + focus/reload)
  online = true;
  const mgrReconnected = PwaSync.createSyncManager({
    store: persistedDb,
    fetch: server.fetch,
    isOnline: () => online,
  });
  const [syncA, syncB] = await Promise.all([
    mgrReconnected.syncPendingGames(),
    mgrReconnected.syncPendingGames(),
  ]);
  assert.equal(syncA.synced, 1);
  assert.equal(syncB.synced, 1); // same in-flight promise
  assert.equal(await persistedDb.countPendingGames(), 0);
  assert.equal(server.getSaveRequestCount(), 1);
  assert.equal(server.getSavedGames().length, 1);
  assert.equal(server.getSavedGames()[0].client_uuid, gameUuid);
  assert.equal(server.getSavedGames()[0].offline, true);
  assert.equal(server.getSavedGames()[0].rated, false);

  // 5. Subsequent sync does nothing
  const syncAfter = await mgrReconnected.syncPendingGames();
  assert.equal(syncAfter.synced, 0);
  assert.equal(syncAfter.pending, 0);
  assert.equal(server.getSaveRequestCount(), 1);
});

test('Offline game waits for login when reconnecting unauthenticated, then syncs once logged in', async () => {
  const persistedDb = createMemoryStore();
  const server = createMockServer({ authenticated: false });
  let online = false;

  const mgr = PwaSync.createSyncManager({
    store: persistedDb,
    fetch: server.fetch,
    isOnline: () => online,
  });

  await mgr.saveGameOrQueue({
    pgn: '1. d4 d5 1/2-1/2',
    result: '1/2-1/2',
    mode: 'bot',
    bot_name: 'guard',
    player_color: 'black',
    played_offline: true,
  });
  assert.equal(await persistedDb.countPendingGames(), 1);

  // Reconnect while logged out -> stays in IndexedDB
  online = true;
  const beforeLogin = await mgr.syncPendingGames();
  assert.equal(beforeLogin.requiresLogin, true);
  assert.equal(beforeLogin.synced, 0);
  assert.equal(await persistedDb.countPendingGames(), 1);

  // Log in -> syncs cleanly once
  server.setAuthenticated(true);
  const afterLogin = await mgr.syncPendingGames();
  assert.equal(afterLogin.synced, 1);
  assert.equal(await persistedDb.countPendingGames(), 0);
  assert.equal(server.getSavedGames()[0].rated, false);
});

test('Transient server error preserves game in IndexedDB and retry deduplicates cleanly', async () => {
  const persistedDb = createMemoryStore();
  const server = createMockServer({ authenticated: true });
  server.failNextSaves(1);

  const mgr = PwaSync.createSyncManager({
    store: persistedDb,
    fetch: server.fetch,
    isOnline: () => true,
  });

  const gameUuid = OfflineStore.generateUuid();
  await persistedDb.savePendingGame({
    client_uuid: gameUuid,
    pgn: '1. e4 e5 1-0',
    result: '1-0',
    mode: 'bot',
    bot_name: 'scout',
    player_color: 'white',
  });

  const failAttempt = await mgr.syncPendingGames();
  assert.equal(failAttempt.synced, 0);
  assert.equal(failAttempt.pending, 1);
  assert.equal(await persistedDb.countPendingGames(), 1);

  const okAttempt = await mgr.syncPendingGames();
  assert.equal(okAttempt.synced, 1);
  assert.equal(okAttempt.pending, 0);
  assert.equal(server.getSavedGames().length, 1);
});
