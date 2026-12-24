'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const JS_DIR = path.resolve(__dirname, '../../src/static/js');
const OfflineStore = require(path.join(JS_DIR, 'offline-store.js'));
const PwaSync = require(path.join(JS_DIR, 'pwa-sync.js'));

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
    async getUploadableGames() {
      return Array.from(rows.values()).filter((g) => g.status !== 'failed');
    },
    async markPendingGameFailed(uuid, errorMsg) {
      const cur = rows.get(uuid);
      if (cur) {
        rows.set(uuid, { ...cur, status: 'failed', error: errorMsg });
      }
    },
    async removePendingGame(uuid) {
      rows.delete(uuid);
    },
    async countPendingGames() {
      return rows.size;
    },
  };
}

function createMemorySessionStorage() {
  const data = new Map();
  return {
    getItem(k) { return data.has(k) ? data.get(k) : null; },
    setItem(k, v) { data.set(k, String(v)); },
    removeItem(k) { data.delete(k); },
  };
}

function createConfigurableServer({ user = { user_id: 1, username: 'alice' }, csrfToken = 'csrf-ok' } = {}) {
  let currentUser = user;
  let validCsrf = csrfToken;
  const saved = [];
  const customStatuses = new Map();

  return {
    setUser(nextUser) { currentUser = nextUser; },
    setCsrfToken(token) { validCsrf = token; },
    setResponseForUuid(clientUuid, status, body) {
      customStatuses.set(clientUuid, { status, body });
    },
    getSaved() { return saved.slice(); },
    async fetch(url, opts = {}) {
      if (url === '/api/session') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              authenticated: Boolean(currentUser),
              user_id: currentUser ? currentUser.user_id : null,
              username: currentUser ? currentUser.username : null,
              csrf_token: validCsrf,
            };
          },
        };
      }
      if (url === '/api/save') {
        const body = JSON.parse(opts.body);
        if (!currentUser) {
          return {
            ok: false,
            status: 401,
            async json() { return { error: 'Authentication required' }; },
          };
        }
        if (opts.headers['X-CSRFToken'] !== validCsrf) {
          return {
            ok: false,
            status: 400,
            async json() { return { error: 'CSRF validation failed', csrf_error: true }; },
          };
        }
        if (customStatuses.has(body.client_uuid)) {
          const override = customStatuses.get(body.client_uuid);
          return {
            ok: override.status >= 200 && override.status < 300,
            status: override.status,
            async json() { return override.body; },
          };
        }
        saved.push({ user: { ...currentUser }, body });
        return {
          ok: true,
          status: 200,
          async json() {
            return { status: 'saved', duplicate: false, game_id: saved.length, rated: false };
          },
        };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };
}

test('Bug 1: 4xx on one queued game marks it failed and continues uploading later games', async () => {
  const store = createMemoryStore();
  const server = createConfigurableServer();
  const sessionStorage = createMemorySessionStorage();
  const mgr = PwaSync.createSyncManager({
    store,
    fetch: server.fetch,
    isOnline: () => true,
    sessionStorage,
  });

  const badUuid = OfflineStore.generateUuid();
  const goodUuid = OfflineStore.generateUuid();
  server.setResponseForUuid(badUuid, 400, { error: 'Invalid PGN' });

  await store.savePendingGame({
    client_uuid: badUuid,
    pgn: '1. e4 e5 1-0',
    result: '1-0',
    mode: 'bot',
    bot_name: 'recruit',
    player_color: 'white',
    played_at: '2026-01-15T10:00:00.000Z',
  });
  await store.savePendingGame({
    client_uuid: goodUuid,
    pgn: '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
    result: '1-0',
    mode: 'bot',
    bot_name: 'recruit',
    player_color: 'white',
    played_at: '2026-01-15T10:05:00.000Z',
  });

  const res = await mgr.syncPendingGames();
  assert.equal(res.synced, 1, 'Later valid game must still be uploaded');
  assert.equal(res.failed, 1, 'Rejected game must be reported as failed');
  assert.equal(res.failedGames.length, 1);
  assert.equal(res.failedGames[0].client_uuid, badUuid);
  assert.match(res.failedGames[0].error, /Invalid PGN/);
  assert.equal(server.getSaved().length, 1);
  assert.equal(server.getSaved()[0].body.client_uuid, goodUuid);

  const stored = await store.getPendingGames();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].client_uuid, badUuid);
  assert.equal(stored[0].status, 'failed');

  // Subsequent sync does not retry failed item repeatedly or block
  const res2 = await mgr.syncPendingGames();
  assert.equal(res2.synced, 0);
  assert.equal(res2.pending, 0);
});

test('Bug 1b: 401 and CSRF failures still abort sync immediately without marking failed', async () => {
  const store = createMemoryStore();
  const server = createConfigurableServer();
  const sessionStorage = createMemorySessionStorage();
  const mgr = PwaSync.createSyncManager({
    store,
    fetch: server.fetch,
    isOnline: () => true,
    sessionStorage,
  });

  const u1 = OfflineStore.generateUuid();
  const u2 = OfflineStore.generateUuid();
  await store.savePendingGame({
    client_uuid: u1,
    pgn: '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
    result: '1-0',
    mode: 'pass_and_play',
    player_color: 'white',
  });
  await store.savePendingGame({
    client_uuid: u2,
    pgn: '1. e4 e5 0-1',
    result: '0-1',
    mode: 'pass_and_play',
    player_color: 'white',
  });

  // 401 on u1 aborts before u2
  server.setResponseForUuid(u1, 401, { error: 'Login required' });
  const r401 = await mgr.syncPendingGames();
  assert.equal(r401.requiresLogin, true);
  assert.equal(r401.synced, 0);
  assert.equal(server.getSaved().length, 0);
  assert.equal((await store.getPendingGames()).every((g) => g.status !== 'failed'), true);

  // CSRF failure on u1 aborts before u2
  server.setResponseForUuid(u1, 400, { error: 'CSRF validation failed: expired', csrf_error: true });
  const rCsrf = await mgr.syncPendingGames();
  assert.equal(rCsrf.csrfError, true);
  assert.equal(rCsrf.synced, 0);
  assert.equal(server.getSaved().length, 0);
  assert.equal((await store.getPendingGames()).every((g) => g.status !== 'failed'), true);
});

test('Bug 2: syncPendingGames sends original played_at timestamp', async () => {
  const store = createMemoryStore();
  const server = createConfigurableServer();
  const sessionStorage = createMemorySessionStorage();
  let online = true;
  const mgr = PwaSync.createSyncManager({
    store,
    fetch: server.fetch,
    isOnline: () => online,
    sessionStorage,
  });

  // Prime session while online
  await mgr.fetchSession();

  // Go offline and play a game with explicit historical played_at
  online = false;
  const originalTimestamp = '2026-02-01T14:22:33.000Z';
  await mgr.saveGameOrQueue({
    pgn: '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
    result: '1-0',
    mode: 'bot',
    bot_name: 'recruit',
    player_color: 'white',
    played_offline: true,
    played_at: originalTimestamp,
  });

  online = true;
  const syncRes = await mgr.syncPendingGames();
  assert.equal(syncRes.synced, 1);
  assert.equal(server.getSaved()[0].body.played_at, originalTimestamp);
});

test('Bug 3: queued games are bound to the active account and never upload to another user; guest games are preserved', async () => {
  const store = createMemoryStore();
  const server = createConfigurableServer({ user: { user_id: 1, username: 'alice' } });
  const sessionStorage = createMemorySessionStorage();
  let online = true;

  const mgr = PwaSync.createSyncManager({
    store,
    fetch: server.fetch,
    isOnline: () => online,
    sessionStorage,
  });

  // Alice visits online -> active user recorded as alice (id=1)
  await mgr.fetchSession();

  // Alice goes offline and plays a game -> tagged to Alice
  online = false;
  const aliceGameUuid = OfflineStore.generateUuid();
  await mgr.saveGameOrQueue({
    client_uuid: aliceGameUuid,
    pgn: '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
    result: '1-0',
    mode: 'bot',
    bot_name: 'recruit',
    player_color: 'white',
    played_offline: true,
  });

  // Explicit logout clears active user before guest plays a game offline
  mgr.clearActiveUser();
  const guestGameUuid = OfflineStore.generateUuid();
  await mgr.saveGameOrQueue({
    client_uuid: guestGameUuid,
    pgn: '1. e4 e5 0-1',
    result: '0-1',
    mode: 'pass_and_play',
    player_color: 'white',
    played_offline: true,
  });

  // Bob logs in on the same device and reconnects
  online = true;
  server.setUser({ user_id: 2, username: 'bob' });
  const bobSync = await mgr.syncPendingGames();

  // Alice's queued game must NOT be uploaded to Bob
  const uploadedToBob = server.getSaved().filter((s) => s.user.username === 'bob').map((s) => s.body.client_uuid);
  assert.equal(uploadedToBob.includes(aliceGameUuid), false, "Alice's queued game must not upload to Bob");
  assert.equal(bobSync.otherAccountPending, 1);

  // Guest game was NOT silently lost (kept safely / claimable without stealing Alice's game)
  assert.equal(uploadedToBob.includes(guestGameUuid), true, 'Guest game should upload instead of being silently dropped');

  // Alice's game is still safely in IndexedDB; when Alice logs back in, it uploads to Alice
  server.setUser({ user_id: 1, username: 'alice' });
  const aliceSync = await mgr.syncPendingGames();
  assert.equal(aliceSync.synced, 1);
  const uploadedToAlice = server.getSaved().filter((s) => s.user.username === 'alice').map((s) => s.body.client_uuid);
  assert.deepEqual(uploadedToAlice, [aliceGameUuid]);
  assert.equal(await store.countPendingGames(), 0);
});
