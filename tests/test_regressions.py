import requests
from conftest import create_user, get_csrf_token, login_as


def test_api_move_does_not_fallback_to_random_on_engine_failure(app, client, monkeypatch):
    def fail_post(*args, **kwargs):
        raise requests.Timeout('upstream timeout')

    monkeypatch.setattr('engine.requests.post', fail_post)
    csrf = get_csrf_token(client, '/play')

    # Use sovereign (error_chance=0.0) so it always calls the engine API
    resp = client.post(
        '/api/move',
        json={
            'fen': 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
            'bot_id': 'sovereign',
        },
        headers={'X-CSRFToken': csrf},
    )
    assert resp.status_code == 502
    data = resp.get_json()
    assert 'Engine failed' in data['error']


def test_api_move_validates_bot_id_and_game_over_fen(client):
    csrf = get_csrf_token(client, '/play')

    bad_bot = client.post(
        '/api/move',
        json={
            'fen': 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
            'bot_id': 'not_a_bot',
        },
        headers={'X-CSRFToken': csrf},
    )
    assert bad_bot.status_code == 400

    # Fool's mate checkmate position
    over_fen = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'
    over_resp = client.post(
        '/api/move',
        json={'fen': over_fen, 'bot_id': 'sovereign'},
        headers={'X-CSRFToken': csrf},
    )
    assert over_resp.status_code == 400
    assert 'already over' in over_resp.get_json()['error'].lower()


def test_api_review_returns_502_on_engine_failure_and_400_on_bad_pgn(client, monkeypatch):
    def fail_post(*args, **kwargs):
        raise requests.ConnectionError('network down')

    monkeypatch.setattr('api.requests.post', fail_post)
    csrf = get_csrf_token(client, '/play')

    bad_pgn = client.post(
        '/api/review',
        json={'pgn': '1. Ke4'},
        headers={'X-CSRFToken': csrf},
    )
    assert bad_pgn.status_code == 400

    empty_pgn = client.post(
        '/api/review',
        json={'pgn': 'not-a-move z9'},
        headers={'X-CSRFToken': csrf},
    )
    assert empty_pgn.status_code == 400

    fail_resp = client.post(
        '/api/review',
        json={'pgn': '1. e4 e5 1-0'},
        headers={'X-CSRFToken': csrf},
    )
    assert fail_resp.status_code == 502
    assert 'error' in fail_resp.get_json()


def test_bot_dialogue_rejects_unknown_bot(client):
    assert client.get('/api/bot_dialogue/recruit').status_code == 200
    assert client.get('/api/bot_dialogue/unknown_bot').status_code == 404


def test_save_validates_pgn_syntax_and_accepts_zero_move_resign(app, client):
    create_user(app)
    login_as(client)
    csrf = get_csrf_token(client, '/play')

    bad = client.post(
        '/api/save',
        json={'pgn': 'not-a-move z9', 'result': '1-0', 'mode': 'pass_and_play'},
        headers={'X-CSRFToken': csrf},
    )
    assert bad.status_code == 400

    zero_move = client.post(
        '/api/save',
        json={'pgn': '[Result "0-1"]\n\n0-1', 'result': '0-1', 'mode': 'pass_and_play'},
        headers={'X-CSRFToken': csrf},
    )
    assert zero_move.status_code == 200


def test_register_validation_and_login_preserves_next_on_retry(app, client):
    token = get_csrf_token(client, '/register')

    # Short password rejected
    short_pw = client.post('/register', data={
        'username': 'charlie',
        'email': 'charlie@example.com',
        'password': '123',
        'csrf_token': token,
    })
    assert short_pw.status_code == 200
    assert 'at least 6 characters' in short_pw.get_data(as_text=True)

    # Too-long username rejected cleanly without DB DataError
    long_user = client.post('/register', data={
        'username': 'x' * 70,
        'email': 'charlie@example.com',
        'password': 'password123',
        'csrf_token': get_csrf_token(client, '/register'),
    })
    assert long_user.status_code == 200
    assert '64 characters or fewer' in long_user.get_data(as_text=True)

    # Case-insensitive email deduplication
    create_user(app, username='alice', email='alice@example.com')
    dup_email = client.post('/register', data={
        'username': 'alice2',
        'email': 'ALICE@example.com',
        'password': 'password123',
        'csrf_token': get_csrf_token(client, '/register'),
    })
    assert dup_email.status_code == 200
    assert 'Email already registered.' in dup_email.get_data(as_text=True)

    # Failed login preserves next hidden field for retry
    bad_login = client.post('/login?next=/history', data={
        'username': 'alice',
        'password': 'wrongpassword',
        'next': '/history',
        'csrf_token': get_csrf_token(client, '/login'),
    })
    assert bad_login.status_code == 200
    assert 'value="/history"' in bad_login.get_data(as_text=True)


def test_history_clamps_invalid_page_numbers(app, client):
    create_user(app)
    login_as(client)
    assert client.get('/history?page=0').status_code == 200
    assert client.get('/history?page=-3').status_code == 200


def test_history_dashboard_replay_handle_null_player_color(app, client):
    from extensions import db
    from models import Game

    user_id = create_user(app)
    with app.app_context():
        g = Game(
            user_id=user_id,
            pgn='1. e4 e5 1-0',
            result='1-0',
            mode='pass_and_play',
            bot_name=None,
            player_color=None,
        )
        db.session.add(g)
        db.session.commit()
        token = g.token

    login_as(client)
    assert client.get('/history').status_code == 200
    assert client.get('/dashboard').status_code == 200
    assert client.get(f'/replay/{token}').status_code == 200

