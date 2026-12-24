from conftest import create_user, get_api_csrf_token, get_csrf_token, login_as


def test_save_validates_pgn_syntax_and_accepts_zero_move_resign(app, client):
    create_user(app)
    login_as(client)
    csrf = get_api_csrf_token(client)

    bad = client.post(
        '/api/save',
        json={'pgn': 'not-a-move z9', 'result': '1-0', 'mode': 'pass_and_play'},
        headers={'X-CSRFToken': csrf},
    )
    assert bad.status_code == 400

    illegal = client.post(
        '/api/save',
        json={'pgn': '1. Ke4 1-0', 'result': '1-0', 'mode': 'pass_and_play'},
        headers={'X-CSRFToken': csrf},
    )
    assert illegal.status_code == 400

    zero_move = client.post(
        '/api/save',
        json={'pgn': '[Result "0-1"]\n\n0-1', 'result': '0-1', 'mode': 'pass_and_play'},
        headers={'X-CSRFToken': csrf},
    )
    assert zero_move.status_code == 200


def test_register_validation_and_login_preserves_next_on_retry(app, client):
    token = get_csrf_token(client, '/register')

    short_pw = client.post('/register', data={
        'username': 'charlie',
        'email': 'charlie@example.com',
        'password': '123',
        'csrf_token': token,
    })
    assert short_pw.status_code == 200
    assert 'at least 6 characters' in short_pw.get_data(as_text=True)

    long_user = client.post('/register', data={
        'username': 'x' * 70,
        'email': 'charlie@example.com',
        'password': 'password123',
        'csrf_token': get_csrf_token(client, '/register'),
    })
    assert long_user.status_code == 200
    assert '64 characters or fewer' in long_user.get_data(as_text=True)

    create_user(app, username='alice', email='alice@example.com')
    dup_email = client.post('/register', data={
        'username': 'alice2',
        'email': 'ALICE@example.com',
        'password': 'password123',
        'csrf_token': get_csrf_token(client, '/register'),
    })
    assert dup_email.status_code == 200
    assert 'Email already registered.' in dup_email.get_data(as_text=True)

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
