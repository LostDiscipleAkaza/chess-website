from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
from app import create_app
from extensions import db
from models import Game, User
from conftest import create_user, get_api_csrf_token, get_csrf_token, login_as

SCHOLARS_MATE_PGN = '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0'
FOOLS_MATE_PGN = '1. f3 e5 2. g4 Qh4# 0-1'
STALEMATE_PGN = '1. e3 a5 2. Qh5 Ra6 3. Qxa5 h5 4. h4 Rah6 5. Qxc7 f6 6. Qxd7+ Kf7 7. Qxb7 Qd3 8. Qxb8 Qh7 9. Qxc8 Kg6 10. Qe6 1/2-1/2'
THREEFOLD_PGN = '1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 1/2-1/2'


def _save(client, payload):
    csrf = get_api_csrf_token(client)
    return client.post('/api/save', json=payload, headers={'X-CSRFToken': csrf})


def test_bug2_played_at_preserved_and_validated(app, client):
    create_user(app)
    login_as(client)

    past_ts = '2026-01-10T08:30:45Z'
    ok_resp = _save(client, {
        'pgn': SCHOLARS_MATE_PGN,
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'white',
        'offline': True,
        'played_at': past_ts,
    })
    assert ok_resp.status_code == 200
    gid = ok_resp.get_json()['game_id']
    with app.app_context():
        game = db.session.get(Game, gid)
        assert game.played_at == datetime(2026, 1, 10, 8, 30, 45)

    # Malformed played_at must be rejected
    bad_fmt = _save(client, {
        'pgn': SCHOLARS_MATE_PGN,
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'white',
        'offline': True,
        'played_at': 'not-a-timestamp',
    })
    assert bad_fmt.status_code == 400

    # Far-future played_at must be rejected
    future_ts = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
    bad_future = _save(client, {
        'pgn': SCHOLARS_MATE_PGN,
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'white',
        'offline': True,
        'played_at': future_ts,
    })
    assert bad_future.status_code == 400


def test_bug4_rejects_one_move_win_claim_and_contradictory_results(app, client):
    uid = create_user(app, rating=1200)
    login_as(client)

    # Exploit check: 1-move PGN claiming 1-0 win vs Sovereign as white must be rejected
    exploit = _save(client, {
        'pgn': '1. e4 e5 1-0',
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'sovereign',
        'player_color': 'white',
    })
    assert exploit.status_code == 400
    with app.app_context():
        assert db.session.get(User, uid).rating == 1200

    # Black unfinished win claim vs Sovereign must also be rejected
    exploit_black = _save(client, {
        'pgn': '1. e4 0-1',
        'result': '0-1',
        'mode': 'bot',
        'bot_name': 'sovereign',
        'player_color': 'black',
    })
    assert exploit_black.status_code == 400

    # Unfinished draw claim without draw condition must be rejected
    exploit_draw = _save(client, {
        'pgn': '1. e4 e5 1/2-1/2',
        'result': '1/2-1/2',
        'mode': 'bot',
        'bot_name': 'sovereign',
        'player_color': 'white',
    })
    assert exploit_draw.status_code == 400

    # Contradictory checkmate results rejected
    bad_mate_1 = _save(client, {
        'pgn': FOOLS_MATE_PGN,
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'white',
    })
    assert bad_mate_1.status_code == 400

    bad_mate_2 = _save(client, {
        'pgn': SCHOLARS_MATE_PGN,
        'result': '0-1',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'black',
    })
    assert bad_mate_2.status_code == 400

    # Custom FEN header cannot bypass starting position
    custom_fen = _save(client, {
        'pgn': '[FEN "6k1/5Q2/6K1/8/8/8/8/8 b - - 0 1"]\n[SetUp "1"]\n\n1... Kh8 2. Qg7# 1-0',
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'sovereign',
        'player_color': 'white',
    })
    assert custom_fen.status_code == 400


def test_bug4_accepts_player_resignation_stalemate_and_threefold(app, client):
    uid = create_user(app, rating=1200)
    login_as(client)

    # White player resigning unfinished bot game (0-1) is allowed and loses Elo
    resign_w = _save(client, {
        'pgn': '1. e4 e5 0-1',
        'result': '0-1',
        'mode': 'bot',
        'bot_name': 'squad_leader',
        'player_color': 'white',
    })
    assert resign_w.status_code == 200
    assert resign_w.get_json()['change'] < 0

    with app.app_context():
        db.session.get(User, uid).rating = 1200
        db.session.commit()

    # Black player resigning unfinished bot game (1-0) is allowed and loses Elo
    resign_b = _save(client, {
        'pgn': '1. e4 e5 1-0',
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'squad_leader',
        'player_color': 'black',
    })
    assert resign_b.status_code == 200
    assert resign_b.get_json()['change'] < 0

    # Stalemate: 1/2-1/2 accepted, 1-0 rejected
    assert _save(client, {
        'pgn': STALEMATE_PGN,
        'result': '1-0',
        'mode': 'pass_and_play',
        'player_color': 'white',
    }).status_code == 400

    assert _save(client, {
        'pgn': STALEMATE_PGN,
        'result': '1/2-1/2',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'white',
    }).status_code == 200

    # Threefold repetition draw accepted
    assert _save(client, {
        'pgn': THREEFOLD_PGN,
        'result': '1/2-1/2',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'white',
    }).status_code == 200


def test_item5_login_and_register_rate_limits(app, client):
    create_user(app, username='rate_user', email='rate@example.com')

    # GET requests to /login and /register must not consume POST rate-limit quota
    for _ in range(12):
        assert client.get('/login').status_code == 200
        assert client.get('/register').status_code == 200

    # Default limit is 10 per minute on POST /login
    for _ in range(10):
        tok = get_csrf_token(client, '/login')
        resp = client.post('/login', data={
            'username': 'rate_user',
            'password': 'wrong-password',
            'csrf_token': tok,
        })
        assert resp.status_code == 200

    over_login = client.post('/login', data={
        'username': 'rate_user',
        'password': 'wrong-password',
        'csrf_token': get_csrf_token(client, '/login'),
    })
    assert over_login.status_code == 429

    # Default limit is 10 per minute on POST /register
    for i in range(10):
        tok = get_csrf_token(client, '/register')
        resp = client.post('/register', data={
            'username': f'rate_{i}',
            'email': 'invalid-email',
            'password': 'short',
            'csrf_token': tok,
        })
        assert resp.status_code == 200

    over_register = client.post('/register', data={
        'username': 'rate_over',
        'email': 'rate_over@example.com',
        'password': 'password123',
        'csrf_token': get_csrf_token(client, '/register'),
    })
    assert over_register.status_code == 429


def test_item5_request_and_pgn_size_limits(app, client):
    create_user(app)
    login_as(client)
    csrf = get_api_csrf_token(client)

    # PGN exceeding 32 KB (while still inside 128 KB request body limit) -> 413 JSON
    huge_comment = 'A' * 33000
    huge_pgn = f'{{ {huge_comment} }} 1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0'
    pgn_too_large = client.post(
        '/api/save',
        json={
            'pgn': huge_pgn,
            'result': '1-0',
            'mode': 'pass_and_play',
            'player_color': 'white',
        },
        headers={'X-CSRFToken': csrf},
    )
    assert pgn_too_large.status_code == 413
    assert 'error' in pgn_too_large.get_json()

    # Entire HTTP body exceeding 128 KB MAX_CONTENT_LENGTH -> 413 JSON
    giant_body = {'pgn': 'B' * 140000, 'result': '1-0', 'mode': 'pass_and_play'}
    body_too_large = client.post(
        '/api/save',
        json=giant_body,
        headers={'X-CSRFToken': csrf},
    )
    assert body_too_large.status_code == 413
    assert 'error' in body_too_large.get_json()


def test_item6_security_headers_and_strict_csp(app, client, monkeypatch, tmp_path):
    uid = create_user(app)
    login_as(client)
    save_resp = _save(client, {
        'pgn': SCHOLARS_MATE_PGN,
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'white',
    })
    token = save_resp.get_json()['token']

    for path in (
        '/dashboard',
        '/play',
        '/history',
        f'/replay/{token}',
        '/api/session',
        '/static/vendor/stockfish/stockfish-19-lite-single.js',
    ):
        resp = client.get(path)
        assert resp.status_code == 200
        csp = resp.headers.get('Content-Security-Policy', '')
        assert "script-src 'self' 'wasm-unsafe-eval'" in csp
        assert "worker-src 'self'" in csp
        assert "connect-src 'self'" in csp
        assert "object-src 'none'" in csp
        assert "frame-ancestors 'none'" in csp
        assert "base-uri 'self'" in csp
        script_directive = [d.strip() for d in csp.split(';') if d.strip().startswith('script-src')][0]
        assert "'unsafe-inline'" not in script_directive

        assert resp.headers.get('X-Content-Type-Options') == 'nosniff'
        assert resp.headers.get('X-Frame-Options') == 'DENY'
        assert resp.headers.get('Referrer-Policy') == 'strict-origin-when-cross-origin'
        assert 'camera=()' in resp.headers.get('Permissions-Policy', '')
        assert resp.headers.get('Cross-Origin-Resource-Policy') == 'same-origin'
        assert 'Strict-Transport-Security' not in resp.headers

    # Production config includes HSTS header
    monkeypatch.setenv('RENDER', 'true')
    monkeypatch.setenv('SECRET_KEY', 'prod-secret-for-header-check')
    monkeypatch.setenv('DATABASE_URL', f'sqlite:///{tmp_path / "prod_hdr.db"}')
    prod_app = create_app()
    prod_client = prod_app.test_client()
    prod_resp = prod_client.get('/')
    assert 'max-age=31536000' in prod_resp.headers.get('Strict-Transport-Security', '')


def test_item6_no_inline_scripts_or_onclick_handlers(app, client):
    create_user(app)
    guest_paths = ('/', '/login', '/register', '/play')
    for path in guest_paths:
        html = client.get(path).get_data(as_text=True)
        _assert_no_inline_scripts_or_handlers(html, path)

    login_as(client)
    save_resp = _save(client, {
        'pgn': SCHOLARS_MATE_PGN,
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'white',
    })
    token = save_resp.get_json()['token']
    for path in ('/dashboard', '/history', f'/replay/{token}'):
        html = client.get(path).get_data(as_text=True)
        _assert_no_inline_scripts_or_handlers(html, path)

    # Also verify no dangerous DOM sinks in project static JS
    js_dir = Path(__file__).resolve().parent.parent / 'src' / 'static' / 'js'
    for js_file in js_dir.glob('*.js'):
        text = js_file.read_text(encoding='utf-8')
        assert 'innerHTML' not in text, f'Unexpected innerHTML in {js_file.name}'
        assert 'outerHTML' not in text, f'Unexpected outerHTML in {js_file.name}'
        assert 'document.write' not in text, f'Unexpected document.write in {js_file.name}'


def _assert_no_inline_scripts_or_handlers(html, label):
    scripts = re.findall(r'<script\b([^>]*)>', html, flags=re.IGNORECASE)
    for attrs in scripts:
        if 'src=' in attrs.lower():
            continue
        assert 'type="application/json"' in attrs.lower(), f'Disallowed inline script in {label}: <script{attrs}>'
    assert not re.search(r'<[^>]+\son[a-z]+\s*=', html, flags=re.IGNORECASE), (
        f'Found inline event handler attribute in {label}'
    )


def test_item7_xss_escaping_for_username_and_pgn_headers(app, client):
    evil_username = 'xss"<img src=x onerror=alert(1)>'
    create_user(app, username=evil_username, email='xss@example.com')
    login_as(client, username=evil_username)

    dash_html = client.get('/dashboard').get_data(as_text=True)
    assert '<img src=x onerror=alert(1)>' not in dash_html
    assert '&lt;img src=x onerror=alert(1)&gt;' in dash_html

    evil_pgn = (
        '[Event "<script>alert(2)</script>"]\n'
        '[White "<img src=x onerror=alert(3)>"]\n\n'
        '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0'
    )
    save_resp = _save(client, {
        'pgn': evil_pgn,
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'recruit',
        'player_color': 'white',
    })
    assert save_resp.status_code == 200
    token = save_resp.get_json()['token']

    replay_html = client.get(f'/replay/{token}').get_data(as_text=True)
    assert '<script>alert(2)</script>' not in replay_html
    assert '<img src=x onerror=alert(3)>' not in replay_html
    assert '<img src=x onerror=alert(1)>' not in replay_html

