import json
import re
import uuid
from pathlib import Path
from extensions import db
from models import Game, User
from conftest import create_user, get_api_csrf_token, login_as

SRC_DIR = Path(__file__).resolve().parent.parent / 'src'


def test_play_shell_is_user_independent_and_session_free(app, client):
    create_user(app, username='alice_secret_name', email='alice@example.com')

    guest_plain = client.get('/play')
    guest_bot = client.get('/play?mode=bot&bot=recruit&color=white')
    assert guest_plain.status_code == 200
    assert guest_bot.status_code == 200
    assert 'Set-Cookie' not in guest_plain.headers

    login_as(client, username='alice_secret_name')
    auth_plain = client.get('/play')
    auth_sovereign = client.get('/play?mode=bot&bot=sovereign&color=black')
    assert auth_plain.status_code == 200
    assert auth_sovereign.status_code == 200

    # HTML shell must be identical across guests, authenticated users, and query variants
    assert guest_plain.data == guest_bot.data == auth_plain.data == auth_sovereign.data
    html = auth_plain.get_data(as_text=True)
    assert 'alice_secret_name' not in html
    assert 'csrf-token' not in html
    assert 'csrf_token' not in html


def test_manifest_icons_and_root_service_worker(client):
    manifest_resp = client.get('/manifest.webmanifest')
    assert manifest_resp.status_code == 200
    assert 'manifest+json' in manifest_resp.content_type
    manifest = json.loads(manifest_resp.get_data(as_text=True))
    assert manifest['start_url'] == '/play'
    assert manifest['display'] == 'standalone'
    assert manifest['theme_color'] == '#161512'
    assert len(manifest['icons']) >= 3
    for icon in manifest['icons']:
        assert client.get(icon['src']).status_code == 200

    sw_resp = client.get('/sw.js')
    assert sw_resp.status_code == 200
    assert sw_resp.headers.get('Service-Worker-Allowed') == '/'
    assert 'no-store' in sw_resp.headers.get('Cache-Control', '')

    sw_text = sw_resp.get_data(as_text=True)
    assert 'SKIP_WAITING' in sw_text
    assert 'caches.delete' in sw_text

    # Every precached URL in sw.js must resolve 200 OK so install never fails
    block_match = re.search(r'PRECACHE_URLS\s*=\s*\[([\s\S]*?)\];', sw_text)
    assert block_match
    urls = re.findall(r"'([^']+)'", block_match.group(1))
    assert len(urls) >= 40
    for url in urls:
        res = client.get(url)
        assert res.status_code == 200, f'Precache URL failed: {url} -> {res.status_code}'


def test_authenticated_pages_and_api_responses_are_not_cacheable(app, client):
    create_user(app)
    login_as(client)

    for path in ('/dashboard', '/history', '/api/session', '/api/history'):
        resp = client.get(path)
        assert resp.status_code == 200
        assert 'no-store' in resp.headers.get('Cache-Control', '')


def test_offline_game_deduplicates_by_client_uuid_and_remains_unrated(app, client):
    user_id = create_user(app, username='offline_player', email='off@example.com', rating=1200)
    create_user(app, username='other_player', email='other@example.com', rating=1200)
    login_as(client, username='offline_player')

    csrf = get_api_csrf_token(client)
    game_uuid = str(uuid.uuid4())
    payload = {
        'pgn': '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
        'result': '1-0',
        'mode': 'bot',
        'bot_name': 'monarch',
        'player_color': 'white',
        'client_uuid': game_uuid,
        'offline': True,
    }

    first = client.post('/api/save', json=payload, headers={'X-CSRFToken': csrf})
    assert first.status_code == 200
    d1 = first.get_json()
    assert d1['duplicate'] is False
    assert d1['rated'] is False
    assert 'new_rating' not in d1
    assert 'change' not in d1

    # Retrying upload with the same client_uuid returns duplicate=True and creates no second row
    retry = client.post('/api/save', json=payload, headers={'X-CSRFToken': csrf})
    assert retry.status_code == 200
    d2 = retry.get_json()
    assert d2['duplicate'] is True
    assert d2['game_id'] == d1['game_id']
    assert d2['token'] == d1['token']

    with app.app_context():
        user = db.session.get(User, user_id)
        assert user.rating == 1200
        rows = Game.query.filter_by(client_uuid=game_uuid).all()
        assert len(rows) == 1
        assert rows[0].is_rated is False

    # Another user cannot reuse/claim the same client_uuid
    client.get('/logout')
    login_as(client, username='other_player')
    other_csrf = get_api_csrf_token(client)
    conflict = client.post('/api/save', json=payload, headers={'X-CSRFToken': other_csrf})
    assert conflict.status_code == 409


def test_save_rejects_invalid_client_uuid(app, client):
    create_user(app)
    login_as(client)
    csrf = get_api_csrf_token(client)
    resp = client.post(
        '/api/save',
        json={
            'pgn': '1. e4 e5 1-0',
            'result': '1-0',
            'mode': 'pass_and_play',
            'client_uuid': 'not-a-valid-uuid',
        },
        headers={'X-CSRFToken': csrf},
    )
    assert resp.status_code == 400


def test_assetlinks_requires_config_and_formats_fingerprints(client, monkeypatch):
    monkeypatch.delenv('ANDROID_PACKAGE_NAME', raising=False)
    monkeypatch.delenv('ANDROID_SHA256_FINGERPRINTS', raising=False)

    unconf = client.get('/.well-known/assetlinks.json')
    assert unconf.status_code == 404

    fp1_lower = '14:6d:e9:83:c5:73:06:50:d8:ee:b9:95:2f:34:fc:64:16:a0:83:42:e6:1d:be:a8:8a:04:96:b2:3f:cf:44:e5'
    fp2_raw = 'aa' * 32
    monkeypatch.setenv('ANDROID_PACKAGE_NAME', 'com.mychess.twa')
    monkeypatch.setenv('ANDROID_SHA256_FINGERPRINTS', f'{fp1_lower}, {fp2_raw}')

    resp = client.get('/.well-known/assetlinks.json')
    assert resp.status_code == 200
    assert resp.mimetype == 'application/json'
    data = resp.get_json()
    assert isinstance(data, list)
    assert len(data) == 1
    assert data[0]['relation'] == ['delegate_permission/common.handle_all_urls']
    assert data[0]['target']['namespace'] == 'android_app'
    assert data[0]['target']['package_name'] == 'com.mychess.twa'
    assert data[0]['target']['sha256_cert_fingerprints'] == [
        fp1_lower.upper(),
        ':'.join(['AA'] * 32),
    ]

    monkeypatch.setenv('ANDROID_SHA256_FINGERPRINTS', 'invalid-fp')
    bad = client.get('/.well-known/assetlinks.json')
    assert bad.status_code == 500
    assert 'error' in bad.get_json()


def test_gitignore_excludes_signing_keys_and_sw_excludes_well_known(client):
    gitignore = (SRC_DIR.parent / '.gitignore').read_text(encoding='utf-8')
    for pattern in ('*.keystore', '*.jks', '*.apk', '*.aab'):
        assert pattern in gitignore

    sw_text = client.get('/sw.js').get_data(as_text=True)
    assert '/.well-known/' in sw_text

