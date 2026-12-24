import json
import re
from pathlib import Path
from rating import BOT_RATINGS, get_bot_rating

ROOT_DIR = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT_DIR / 'src'


def test_play_query_parameter_validation(client):
    assert client.get('/play').status_code == 200
    assert client.get('/play?mode=pass_and_play').status_code == 200
    assert client.get('/play?mode=bot&bot=recruit&color=white').status_code == 200
    assert client.get('/play?mode=bot&bot=sovereign&color=black').status_code == 200

    # Invalid parameters rejected with 400
    assert client.get('/play?mode=bot').status_code == 400
    assert client.get('/play?mode=bot&bot=unknown_bot').status_code == 400
    assert client.get('/play?mode=invalid').status_code == 400
    assert client.get('/play?mode=bot&bot=recruit&color=green').status_code == 400

    # Old token route & API removed
    assert client.get('/play/abc123').status_code == 404
    assert client.post('/api/play_token', json={'mode': 'bot', 'bot': 'recruit'}).status_code == 404


def test_server_engine_removed_and_endpoints_return_404(client):
    assert not (SRC_DIR / 'engine.py').exists()
    assert not (SRC_DIR / 'dialogue.py').exists()
    assert not (SRC_DIR / 'bots').exists()

    assert client.post('/api/move', json={'fen': 'startpos'}).status_code == 404
    assert client.post('/api/review', json={'pgn': '1. e4 e5'}).status_code == 404
    assert client.get('/api/bot_dialogue/recruit').status_code == 404
    assert client.get('/api/bots').status_code == 404


def test_static_stockfish_assets_and_license_served(client):
    js_resp = client.get('/static/vendor/stockfish/stockfish-19-lite-single.js')
    assert js_resp.status_code == 200

    wasm_resp = client.get('/static/vendor/stockfish/stockfish-19-lite-single.wasm')
    assert wasm_resp.status_code == 200
    assert wasm_resp.mimetype == 'application/wasm'

    license_resp = client.get('/static/vendor/stockfish/Copying.txt')
    assert license_resp.status_code == 200
    assert 'GNU GENERAL PUBLIC LICENSE' in license_resp.get_data(as_text=True)

    notice_resp = client.get('/static/vendor/stockfish/NOTICE.txt')
    assert notice_resp.status_code == 200
    notice_text = notice_resp.get_data(as_text=True)
    assert 'GPL-3.0' in notice_text
    assert 'https://github.com/nmrugg/stockfish.js' in notice_text


def test_static_bot_json_files_and_js_config_match_backend_ratings(client):
    bots_js = (SRC_DIR / 'static' / 'js' / 'bots-config.js').read_text(encoding='utf-8')
    pairs = re.findall(r"id:\s*'([^']+)'[\s\S]*?approxElo:\s*(\d+)", bots_js)
    assert len(pairs) == 9
    assert dict((bot_id, int(elo)) for bot_id, elo in pairs) == BOT_RATINGS

    for bot_id in BOT_RATINGS:
        resp = client.get(f'/static/bots/{bot_id}.json')
        assert resp.status_code == 200
        data = json.loads(resp.get_data(as_text=True))
        assert 'greeting' in data and 'default' in data
        assert get_bot_rating(bot_id) == BOT_RATINGS[bot_id]


def test_no_runtime_third_party_asset_requests(client):
    forbidden_hosts = (
        'cdnjs.cloudflare.com',
        'fonts.googleapis.com',
        'fonts.gstatic.com',
        'upload.wikimedia.org',
    )
    for folder in ('templates', 'static/css', 'static/js'):
        for path in (SRC_DIR / folder).rglob('*'):
            if path.is_file() and path.suffix in ('.html', '.css', '.js'):
                text = path.read_text(encoding='utf-8')
                for host in forbidden_hosts:
                    assert host not in text, f'Found third-party host {host} in {path}'


def test_templates_render_browser_engine_license_and_progress_bar(app, client):
    home_html = client.get('/').get_data(as_text=True)
    assert 'GPL-3.0' in home_html
    assert 'https://github.com/nmrugg/stockfish.js' in home_html
    assert 'bots-config.js' in home_html

    play_html = client.get('/play?mode=bot&bot=recruit&color=white').get_data(as_text=True)
    play_page_js = client.get('/static/js/play-page.js').get_data(as_text=True)
    assert 'stockfish-client.js' in play_html
    assert 'bot-dialogue.js' in play_html
    assert 'offline-store.js' in play_html
    assert 'pwa-sync.js' in play_html
    assert '/static/bots/' in play_page_js
    assert '/api/move' not in play_html
    assert '/api/move' not in play_page_js
    assert '/static/js/play-page.js' in play_html
    assert "MODE === 'pass_and_play'" in play_page_js
    assert 'saveGameOrQueue' in play_page_js

    from conftest import create_user, get_api_csrf_token, login_as
    create_user(app)
    login_as(client)
    csrf = get_api_csrf_token(client)
    save_resp = client.post(
        '/api/save',
        json={'pgn': '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0', 'result': '1-0', 'mode': 'pass_and_play'},
        headers={'X-CSRFToken': csrf},
    )
    token = save_resp.get_json()['token']
    replay_html = client.get(f'/replay/{token}').get_data(as_text=True)
    assert '<progress id="review-progress"' in replay_html
    assert 'game-review.js' in replay_html
    assert '/api/review' not in replay_html


def test_render_yaml_has_gunicorn_app_factory_start_command():
    render_yaml = ROOT_DIR / 'render.yaml'
    assert render_yaml.exists()
    content = render_yaml.read_text(encoding='utf-8')
    assert 'gunicorn' in content
    assert '--chdir src' in content
    assert 'app:create_app()' in content
