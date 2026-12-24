from conftest import create_user, get_api_csrf_token, login_as


def test_user_cannot_access_other_users_games(app, client):
    create_user(app, username='alice', email='alice@example.com')
    create_user(app, username='bob', email='bob@example.com')

    # Alice saves a game
    login_as(client, username='alice')
    csrf = get_api_csrf_token(client)
    save_resp = client.post(
        '/api/save',
        json={
            'pgn': '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
            'result': '1-0',
            'mode': 'bot',
            'bot_name': 'recruit',
            'player_color': 'white',
        },
        headers={'X-CSRFToken': csrf},
    )
    assert save_resp.status_code == 200
    game_token = save_resp.get_json()['token']

    # Alice can replay her own game
    assert client.get(f'/replay/{game_token}').status_code == 200
    assert len(client.get('/api/history').get_json()) == 1

    # Logout, then verify guest is redirected to login
    client.get('/logout')
    guest_replay = client.get(f'/replay/{game_token}', follow_redirects=False)
    assert guest_replay.status_code == 302
    assert '/login' in guest_replay.headers['Location']

    # Bob logs in and cannot replay Alice's game or see it in history/dashboard
    login_as(client, username='bob')
    assert client.get(f'/replay/{game_token}').status_code == 404
    assert client.get('/api/history').get_json() == []
    assert game_token not in client.get('/history').get_data(as_text=True)
    assert game_token not in client.get('/dashboard').get_data(as_text=True)
