import pytest
from conftest import create_user, get_csrf_token, login_as


def test_home_offers_play_and_login_to_guests(client):
    resp = client.get('/')
    assert resp.status_code == 200
    body = resp.get_data(as_text=True)
    assert '/play' in body
    assert '/login' in body


def test_home_redirects_logged_in_user_to_dashboard(app, client):
    create_user(app)
    login_resp = login_as(client)
    assert login_resp.status_code == 302

    resp = client.get('/', follow_redirects=False)
    assert resp.status_code == 302
    assert resp.headers['Location'].endswith('/dashboard')


def test_register_and_duplicate_checks(client):
    token = get_csrf_token(client, '/register')
    resp = client.post(
        '/register',
        data={
            'username': 'newplayer',
            'email': 'newplayer@example.com',
            'password': 'password123',
            'csrf_token': token,
        },
        follow_redirects=False,
    )
    assert resp.status_code == 302
    assert resp.headers['Location'].endswith('/dashboard')

    # Logout, then verify duplicate username is rejected
    client.get('/logout')
    token2 = get_csrf_token(client, '/register')
    dup_resp = client.post(
        '/register',
        data={
            'username': 'newplayer',
            'email': 'other@example.com',
            'password': 'password123',
            'csrf_token': token2,
        },
    )
    assert dup_resp.status_code == 200
    assert 'Username already taken.' in dup_resp.get_data(as_text=True)


@pytest.mark.parametrize('safe_next', [
    '/history',
    '/play?mode=bot&bot=recruit&color=white',
    '/dashboard',
])
def test_login_follows_safe_local_next_path(app, client, safe_next):
    create_user(app)
    token = get_csrf_token(client, '/login')
    resp = client.post(
        f'/login?next={safe_next}',
        data={
            'username': 'alice',
            'password': 'password123',
            'next': safe_next,
            'csrf_token': token,
        },
        follow_redirects=False,
    )
    assert resp.status_code == 302
    assert resp.headers['Location'].endswith(safe_next)


@pytest.mark.parametrize('unsafe_next', [
    'https://evil.com',
    'http://evil.com/steal',
    '//evil.com',
    '///evil.com',
    '/\\evil.com',
    'javascript:alert(1)',
    'dashboard',
    ' /dashboard',
])
def test_login_rejects_unsafe_next_redirect(app, client, unsafe_next):
    create_user(app)
    token = get_csrf_token(client, '/login')
    resp = client.post(
        '/login',
        data={
            'username': 'alice',
            'password': 'password123',
            'next': unsafe_next,
            'csrf_token': token,
        },
        follow_redirects=False,
    )
    assert resp.status_code == 302
    assert resp.headers['Location'].endswith('/dashboard')


def test_csrf_required_on_forms_and_json_posts(app, client):
    create_user(app)

    # Form POSTs without CSRF fail with 400
    assert client.post('/login', data={'username': 'alice', 'password': 'password123'}).status_code == 400
    assert client.post('/register', data={
        'username': 'bob', 'email': 'bob@example.com', 'password': 'password123'
    }).status_code == 400

    # Log in legitimately
    login_as(client)

    # JSON POSTs without CSRF token fail with 400 JSON
    for endpoint, payload in [
        ('/api/save', {'pgn': '1. e4 e5 1-0', 'result': '1-0', 'mode': 'pass_and_play'}),
        ('/api/move', {'fen': 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'}),
        ('/api/review', {'pgn': '1. e4 e5 *'}),
    ]:
        resp = client.post(endpoint, json=payload)
        assert resp.status_code == 400
        assert 'error' in resp.get_json()
