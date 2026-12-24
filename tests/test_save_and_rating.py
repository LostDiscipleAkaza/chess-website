import pytest
from extensions import db
from models import Game, User
from rating import get_bot_rating
from conftest import create_user, get_api_csrf_token, login_as


def _save_game(client, payload):
    csrf = get_api_csrf_token(client)
    return client.post(
        '/api/save',
        json=payload,
        headers={'X-CSRFToken': csrf},
    )


def test_guest_save_returns_401_json(client):
    resp = _save_game(client, {
        'pgn': '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
        'result': '1-0',
        'mode': 'pass_and_play',
        'player_color': 'white',
    })
    assert resp.status_code == 401
    data = resp.get_json()
    assert 'error' in data


@pytest.mark.parametrize('player_color,win_result,win_pgn,loss_result', [
    ('white', '1-0', '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0', '0-1'),
    ('black', '0-1', '1. f3 e5 2. g4 Qh4# 0-1', '1-0'),
])
def test_bot_save_updates_elo_for_white_and_black_win_loss(app, client, player_color, win_result, win_pgn, loss_result):
    user_id = create_user(app, username=f'player_{player_color}', email=f'{player_color}@example.com', rating=1200)
    login_as(client, username=f'player_{player_color}')

    # Win against equal-ish / 1300-rated Squad Leader
    win_resp = _save_game(client, {
        'pgn': win_pgn,
        'result': win_result,
        'mode': 'bot',
        'bot_name': 'squad_leader',
        'player_color': player_color,
    })
    assert win_resp.status_code == 200
    win_data = win_resp.get_json()
    assert win_data['change'] > 0
    assert win_data['new_rating'] > 1200
    win_change = win_data['change']

    # Reset rating to 1200 and verify loss (via player resignation)
    with app.app_context():
        user = db.session.get(User, user_id)
        assert user.rating == win_data['new_rating']
        user.rating = 1200
        db.session.commit()

    loss_resp = _save_game(client, {
        'pgn': f'1. e4 e5 {loss_result}',
        'result': loss_result,
        'mode': 'bot',
        'bot_name': 'squad_leader',
        'player_color': player_color,
    })
    assert loss_resp.status_code == 200
    loss_data = loss_resp.get_json()
    assert loss_data['change'] < 0
    assert loss_data['new_rating'] < 1200
    assert win_change > 0


def test_bot_save_color_symmetry_and_draws(app, client):
    w_id = create_user(app, username='w_user', email='w@example.com', rating=1200)
    b_id = create_user(app, username='b_user', email='b@example.com', rating=1200)
    threefold_pgn = '1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 1/2-1/2'

    # White draw vs higher-rated Squad Leader (1300) gains rating
    login_as(client, username='w_user')
    w_draw = _save_game(client, {
        'pgn': threefold_pgn,
        'result': '1/2-1/2',
        'mode': 'bot',
        'bot_name': 'squad_leader',
        'player_color': 'white',
    }).get_json()
    client.get('/logout')

    # Black draw vs higher-rated Squad Leader (1300) gains identical rating
    login_as(client, username='b_user')
    b_draw = _save_game(client, {
        'pgn': threefold_pgn,
        'result': '1/2-1/2',
        'mode': 'bot',
        'bot_name': 'squad_leader',
        'player_color': 'black',
    }).get_json()
    client.get('/logout')

    assert w_draw['change'] > 0
    assert w_draw['change'] == b_draw['change']
    assert w_draw['new_rating'] == b_draw['new_rating']

    # Draw vs lower-rated Scout (1000) loses rating for both White and Black
    with app.app_context():
        db.session.get(User, w_id).rating = 1200
        db.session.get(User, b_id).rating = 1200
        db.session.commit()

    assert get_bot_rating('scout') == 1000
    login_as(client, username='w_user')
    w_low_draw = _save_game(client, {
        'pgn': threefold_pgn,
        'result': '1/2-1/2',
        'mode': 'bot',
        'bot_name': 'scout',
        'player_color': 'white',
    }).get_json()
    client.get('/logout')

    login_as(client, username='b_user')
    b_low_draw = _save_game(client, {
        'pgn': threefold_pgn,
        'result': '1/2-1/2',
        'mode': 'bot',
        'bot_name': 'scout',
        'player_color': 'black',
    }).get_json()

    assert w_low_draw['change'] < 0
    assert w_low_draw['change'] == b_low_draw['change']


@pytest.mark.parametrize('result,pgn', [
    ('1-0', '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0'),
    ('0-1', '1. f3 e5 2. g4 Qh4# 0-1'),
    ('1/2-1/2', '1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 1/2-1/2'),
])
def test_pass_and_play_save_does_not_change_elo(app, client, result, pgn):
    user_id = create_user(app, username='pp_user', email='pp@example.com', rating=1345)
    login_as(client, username='pp_user')

    resp = _save_game(client, {
        'pgn': pgn,
        'result': result,
        'mode': 'pass_and_play',
        'bot_name': '',
        'player_color': 'white',
    })
    assert resp.status_code == 200
    data = resp.get_json()
    assert data['status'] == 'saved'
    assert 'new_rating' not in data
    assert 'change' not in data

    with app.app_context():
        user = db.session.get(User, user_id)
        assert user.rating == 1345
        saved = db.session.get(Game, data['game_id'])
        assert saved.mode == 'pass_and_play'
        assert saved.bot_name is None


def test_save_rejects_invalid_payloads(app, client):
    create_user(app)
    login_as(client)

    assert _save_game(client, {'pgn': '', 'result': '1-0', 'mode': 'pass_and_play'}).status_code == 400
    assert _save_game(client, {'pgn': '1. e4', 'result': '*', 'mode': 'pass_and_play'}).status_code == 400
    assert _save_game(client, {'pgn': '1. e4', 'result': '1-0', 'mode': 'ranked'}).status_code == 400
    assert _save_game(client, {'pgn': '1. e4', 'result': '1-0', 'mode': 'bot', 'bot_name': 'fake'}).status_code == 400
    assert _save_game(client, {'pgn': '1. e4', 'result': '1-0', 'mode': 'bot', 'bot_name': 'recruit', 'player_color': 'red'}).status_code == 400
