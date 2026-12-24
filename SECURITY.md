# Security Policy and Threat Model

## Scope

My Chess is a progressive web application (Flask backend + vanilla HTML/CSS/JS frontend + WebAssembly Stockfish worker) supporting online accounts, pass-and-play games, browser-executed bot games, client-side game analysis, offline queuing in IndexedDB, and Android TWA installation.

## Assets

1. **User accounts and credentials**: Salted password hashes (`werkzeug.security`), authenticated Flask session cookies, and CSRF tokens.
2. **Player ratings and game history**: User Elo rating (`users.rating`) and persisted games (`games` table with PGN, result, mode, timestamps, and `client_uuid` deduplication).
3. **Offline device queue**: Completed games stored locally in browser `IndexedDB` (`my-chess-offline`) and active user metadata in `localStorage` (`mychess_active_user`).
4. **Deployment and app-signing configuration**: `SECRET_KEY`, `DATABASE_URL`, and Android Digital Asset Links variables (`ANDROID_PACKAGE_NAME`, `ANDROID_SHA256_FINGERPRINTS`), plus out-of-repo keystore/signing files.

## Entry Points

| Entry Point | Auth / Access | Input & Trust Boundary |
| --- | --- | --- |
| `POST /login`, `POST /register`, `GET /logout` | Public (rate-limited POST) | Username, email, password, `next` query/form redirect target |
| `GET /play`, `/sw.js`, `/manifest.webmanifest`, `/static/bots/*.json` | Public, cacheable static/shell | Query parameters `mode`, `bot`, `color` |
| `GET /dashboard`, `GET /history`, `GET /replay/<token>` | `@login_required` (`no-store`) | Pagination `page`, game `token` owned by `current_user.id` |
| `GET /api/session`, `POST /api/save`, `GET /api/history` | `/api/save` and `/api/history` require `@login_required` + CSRF (`POST`) | JSON game payload (`pgn`, `result`, `mode`, `bot_name`, `player_color`, `client_uuid`, `played_at`, `offline`) |
| `GET /.well-known/assetlinks.json` | Public JSON | Server environment variables only |

## Controls Implemented

### Authentication, Session, and Access Control
- **Production secret enforcement (`src/app.py`)**: Refuses startup with `RuntimeError` if `SECRET_KEY` is missing when `RENDER`, `FLASK_ENV=production`, or `ENV=production` is set; generates a 32-byte random hex key (`secrets.token_hex(32)`) for local non-production startup instead of a static hardcoded secret.
- **Cookie flags (`src/app.py`)**: `SESSION_COOKIE_HTTPONLY = True`, `SESSION_COOKIE_SAMESITE = 'Lax'`, and `SESSION_COOKIE_SECURE = True` in production.
- **Open-redirect prevention (`src/auth.py`)**: `is_safe_redirect_url()` restricts `next` redirects to stripped local paths beginning with single `/`, rejecting schemes, network locations, backslashes, `//` prefixes, and control characters.
- **CSRF protection (`src/extensions.py`, `src/app.py`)**: `Flask-WTF` `CSRFProtect` protects HTML forms and JSON `POST /api/save` requests; failed CSRF checks on `/api/*` return structured JSON `400` with `csrf_error: true`.
- **Ownership & UUID isolation (`src/routes.py`, `src/api.py`)**: `/replay/<token>` and `/api/history` scope queries to `user_id=current_user.id`. Duplicate `client_uuid` retries idempotently return the existing record only for the owning user and return `409 Conflict` if submitted by another account.

### Game Integrity & Offline Sync Hardening
- **Server-side PGN replay and result validation (`src/api.py`)**: `_validate_pgn_and_result()` rejects empty/oversized PGNs (`MAX_PGN_BYTES = 32768`), syntax/move errors, custom `[FEN]` / `[SetUp]` headers, mismatched PGN `[Result]` headers, and move sequences exceeding `MAX_PGN_PLIES` (`1000`). Moves are replayed sequentially with `python-chess`:
  - Checkmate positions require the exact winning result (`1-0` or `0-1`).
  - Automatic draw positions (stalemate, insufficient material, 75-move, 5-fold repetition) require `1/2-1/2`.
  - Unfinished positions cannot claim `1/2-1/2` (unless `board.can_claim_draw()` is true); unfinished decisive results are accepted **only** as the player's own resignation (`0-1` for `white`, `1-0` for `black` in bot mode; resignation by the side on turn in `pass_and_play`).
- **Offline rating policy & timestamp validation (`src/api.py`, `src/static/js/pwa-sync.js`)**: Offline queued games (`offline=True`) are saved unrated. `played_at` is uploaded from `IndexedDB` and validated server-side as ISO-8601 within `[2020-01-01, now + 5m]`.
- **Per-account queue isolation & resilient retry (`src/static/js/offline-store.js`, `src/static/js/pwa-sync.js`)**: Queued records store `owner_id` / `owner_username`. Sync skips records owned by another account without deleting them, preserves unowned guest records (`null` owner) so they remain claimable on login, aborts immediately on `401` or CSRF failures, and marks permanent non-CSRF `4xx` rejections as `failed` while surfacing an error notice and continuing remaining queued uploads.

### Rate Limiting, Size Limits, CSP, and XSS Defenses
- **Rate limiting (`src/extensions.py`, `src/auth.py`, `src/app.py`)**: `POST /login` and `POST /register` enforce `AUTH_RATE_LIMIT` (`10 per minute` default), returning `429`. Behind a reverse proxy in production, `ProxyFix(x_for=1, x_proto=1, x_host=1)` resolves the client IP.
- **Payload bounds (`src/app.py`, `src/api.py`)**: `MAX_CONTENT_LENGTH` caps HTTP requests at `128 KB` (`413`), and PGN payloads are capped at `32768` bytes (`413`).
- **HTTP Security Headers (`src/app.py`)**:
  - `Content-Security-Policy`: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), geolocation=(), microphone=(), payment=(), usb=()`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `Cross-Origin-Resource-Policy: same-origin`, plus `Strict-Transport-Security: max-age=31536000; includeSubDomains` in production.
- **XSS prevention**: All executable JS resides in external static `.js` files (no inline `<script>` execution or `on*=` attributes; `replay.html` embeds game JSON via `<script id="replay-config" type="application/json">` using Jinja `| tojson`), and `src/static/js/*.js` uses DOM `createElement` / `textContent` APIs without `innerHTML`, `outerHTML`, or `document.write`.
- **Signing-key hygiene**: `.gitignore` excludes `*.keystore`, `*.jks`, `*.pk8`, `*.pem`, `*.apk`, `*.aab`, and `assetlinks.json`.

## Verification

- **Python test suite**: `pytest -v` (`56` automated tests covering startup/DB config, auth/CSRF/redirects, access control, Elo updates, server-side PGN replay/result checks, `played_at`, rate limits, `128 KB`/`32 KB` size limits, security headers/strict CSP, no inline scripts/handlers, XSS escaping, PWA caching, and `assetlinks.json`).
- **JavaScript test suite**: `node --test tests/js/phase2.test.js tests/js/phase3.test.js tests/js/phase5.test.js` (`15` tests covering Stockfish WASM worker integration, bot config/dialogue, game review math, offline queueing/deduplication, `4xx`/`401`/CSRF sync behavior, `played_at` sync, and multi-account queue isolation) plus `node --check` syntax verification on `src/static/js/*.js`.
- **Static & dependency scanning**: `pip-audit -r requirements.txt` (0 known vulnerabilities reported) and `bandit -r src` (0 issues across 684 lines), run in CI via `.github/workflows/ci.yml` on every pull request.

## Known Limits

1. **Client-side engine trust boundary**: Stockfish executes locally in the browser Web Worker (`stockfish-19-lite-single.js`) to support offline play and prevent server blocking. Server-side PGN replay prevents fabricated outcomes on incomplete, illegal, or contradictory PGNs, but **cannot prevent** a user from running an external chess engine or submitting a fabricated legal checkmate PGN to win Elo online.
2. **In-memory rate limiter with multiple workers**: With the default `RATELIMIT_STORAGE_URI='memory://'`, each Gunicorn worker tracks independent rate-limit counters. With `N` workers, aggregate requests up to `N * limit` can occur before each worker hits `429` unless `RATELIMIT_STORAGE_URI` points to shared storage (e.g., Redis). `render.yaml` uses Render's free tier (`WEB_CONCURRENCY=1` default single worker).
3. **`style-src 'unsafe-inline'`**: Required because `chessboard-1.0.0.min.js` applies inline style attributes directly on DOM squares/pieces; scripts remain strictly locked down (`'self' 'wasm-unsafe-eval'` with no `'unsafe-inline'`).
4. **Shared-device logged-out guest play**: While logged in (or offline before logging out), queued games remain tied to that user account (`owner_id` / `owner_username`). Games played after explicitly logging out carry `null` owner and remain claimable when any user logs in on that same browser profile so guest progress is not silently lost.
5. **Browser E2E scope in CI**: CI runs `pytest` (Flask `test_client`) and Node `node:test` suites (with mocked DOM/fetch/IndexedDB alongside the real Stockfish Node worker), not a live Chromium Playwright end-to-end test suite.
