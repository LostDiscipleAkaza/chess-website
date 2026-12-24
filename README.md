# My Chess

A progressive web application (PWA) for playing pass-and-play chess, challenging 9 personality-driven Stockfish bots in the browser, reviewing completed games, and playing offline on desktop or mobile (including Android Trusted Web Activity packaging).

Live app: https://chess-website-zxwb.onrender.com

---

## Features

- **Pass & Play** and **Play vs Bot** modes running directly in the browser, both online and offline.
- **9 Stockfish.js 19.0.2 levels** (`~400` to `~3200` approximate Elo) executed locally in a Web Worker using single-threaded WebAssembly, with live event-driven dialogue.
- **Client-side Game Review** with position-by-position evaluation progress bar, centipawn/mate scoring, move classification counts, and accuracy estimation.
- **Offline PWA Support**: self-hosted scripts, fonts, styles, board/piece assets, service worker (`sw.js`) shell caching for `/play`, and IndexedDB offline game queuing (`pwa-sync.js`) with client UUID deduplication and per-account isolation.
- **Hardened Flask API & Accounts**: server-side PGN replay and result validation (`python-chess`), Elo updates for online bot games only, CSRF protection, auth rate limiting, strict CSP (`'wasm-unsafe-eval'` without `'unsafe-inline'` scripts), and Android Digital Asset Links (`/.well-known/assetlinks.json`).

---

## Screenshots (Placeholder)

> Add captured screenshots before tagging a release:
> - Dashboard & Bot Picker (`docs/screenshots/dashboard.png`)
> - Play View — Mobile 360px & Desktop (`docs/screenshots/play.png`)
> - Game Review & Eval Bar (`docs/screenshots/review.png`)

---

## Architecture

```mermaid
flowchart LR
    UI["Browser UI (Jinja2 HTML, CSS, External JS)"] --> SF["Stockfish 19.0.2 WASM Web Worker"]
    UI --> SW["Service Worker (/sw.js static cache)"]
    UI --> IDB["IndexedDB (my-chess-offline queue + pwa-sync.js)"]
    UI -->|"HTTPS JSON + CSRF"| FLASK["Flask App Factory (src/app.py via Gunicorn)"]
    IDB -->|"Background Sync on Login"| FLASK

    subgraph Server["Backend (src/)"]
        FLASK --> AUTH["Auth & Rate Limiter (src/auth.py + Flask-Limiter)"]
        FLASK --> API["Game Save & History API (src/api.py)"]
        API --> VERIFY["python-chess PGN Replay & Result Check"]
        API --> ELO["Elo Calculator (src/rating.py)"]
        FLASK --> DB[("SQLAlchemy: SQLite dev / PostgreSQL prod")]
    end
```

---

## Bot Roster

Ratings are approximate and calibrated in [bots-config.js](src/static/js/bots-config.js) and [rating.py](src/rating.py):

| Bot | Approx. Elo | Think Time | Style |
| --- | --- | --- | --- |
| Recruit | ~400 | 100 ms | Ambitious soldier chasing impossible dreams. |
| Guard | ~700 | 150 ms | Loyal protector of kingdom gates. |
| Scout | ~1000 | 200 ms | Wisdom across squares. |
| Squad Leader | ~1300 | 250 ms | Responsible leader. |
| Field Captain | ~1700 | 350 ms | Veteran commander. |
| Royal Knight | ~2100 | 550 ms | Hero of the kingdom. |
| Grand Marshal | ~2500 | 800 ms | Supreme strategist. |
| Monarch | ~2900 | 1100 ms | Burdened King. |
| Sovereign | ~3200 | 1500 ms | The Creator. |

---

## Local Setup

### Prerequisites
- Python 3.12+ (tested on Python 3.14)
- Node.js 22+ (for JavaScript tests and syntax checks)

### Install and Run Locally

```bash
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# Linux/macOS: source .venv/bin/activate

pip install -r requirements-dev.txt
python src/app.py
```

By default in non-production mode, `src/app.py` binds to `127.0.0.1:5000`, uses `sqlite:///chess.db`, and generates an ephemeral random `SECRET_KEY` per process unless `SECRET_KEY` is set in the environment.

### Tests & Security Checks

```bash
# Python tests (Flask + SQLAlchemy + security regression suite)
pytest -v

# JavaScript tests (bot config, review math, Stockfish WASM worker, offline sync)
node --test tests/js/phase2.test.js tests/js/phase3.test.js tests/js/phase5.test.js

# Vulnerability and static security checks
pip-audit -r requirements.txt
bandit -r src
```

Automated CI runs these checks on every pull request via [.github/workflows/ci.yml](.github/workflows/ci.yml).

---

## Deployment (Render)

[render.yaml](render.yaml) defines the Blueprint configuration for Render (`my-chess` web service + `my-chess-db` PostgreSQL database):

- **Build command**: `pip install -r requirements.txt`
- **Start command**: `gunicorn --chdir src "app:create_app()" --bind 0.0.0.0:$PORT`
- **Required environment variables in production**:
  - `FLASK_ENV=production`
  - `SECRET_KEY`: strong random secret (if unset while `RENDER` or `FLASK_ENV=production` is set, startup raises `RuntimeError` rather than falling back to a default key)
  - `DATABASE_URL`: PostgreSQL connection string (`postgres://` prefixes are normalized to `postgresql://`)
- **Optional environment variables**:
  - `RATELIMIT_STORAGE_URI`: shared backend URI (e.g., Redis) if scaling beyond one Gunicorn worker; default `memory://` tracks limits per worker process
  - `ANDROID_PACKAGE_NAME` & `ANDROID_SHA256_FINGERPRINTS`: enables `/.well-known/assetlinks.json` for Android TWA verification (keep `.keystore`/`.jks` signing keys outside git)

If deploying via a manually created Render Web Service rather than a Blueprint, make sure the Render dashboard **Start Command** and **Environment Variables** match `render.yaml` (`gunicorn`, `SECRET_KEY`, and `DATABASE_URL`) rather than running `cd src && python app.py`.

See [SECURITY.md](SECURITY.md) for the application threat model, security headers, and documented trust boundaries.

---

## Licenses

- **My Chess application code**: Licensed under the **Apache License 2.0** — see [LICENSE](LICENSE).
- **Stockfish.js (`19.0.2`, lite single-threaded WASM build)**: Licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see [Copying.txt](src/static/vendor/stockfish/Copying.txt) and [NOTICE.txt](src/static/vendor/stockfish/NOTICE.txt).
  - Stockfish.js source: https://github.com/nmrugg/stockfish.js
  - Upstream Stockfish engine: https://github.com/official-stockfish/Stockfish
- **Bundled frontend vendor libraries**: `chessboard.js v1.0.0` (MIT License) and `jQuery v3.7.1` (OpenJS Foundation / MIT License), alongside `chess.js` stored locally under `src/static/vendor/`.
