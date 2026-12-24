from pathlib import Path
from rating import get_bot_rating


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


def test_bot_manifest_matches_get_bot_rating(client):
    resp = client.get('/api/bots')
    assert resp.status_code == 200
    bots = resp.get_json()
    assert len(bots) == 9

    by_id = {b['id']: b for b in bots}
    for bot_id, bot in by_id.items():
        assert bot['elo'] == get_bot_rating(bot_id)

    assert by_id['monarch']['elo'] == 2900
    assert by_id['sovereign']['elo'] == 3200


def test_play_page_resign_and_guest_save_handlers_present(client):
    resp = client.get('/play')
    assert resp.status_code == 200
    html = resp.get_data(as_text=True)
    # Pass-and-play resign checks side on turn via chess.turn()
    assert "MODE === 'pass_and_play'" in html
    assert "chess.turn()" in html
    # Guest save handling displays clear message
    assert "res.status === 401" in html
    assert "Guests cannot save games" in html


def test_render_yaml_has_gunicorn_app_factory_start_command():
    render_yaml = Path(__file__).resolve().parent.parent / 'render.yaml'
    assert render_yaml.exists()
    content = render_yaml.read_text(encoding='utf-8')
    assert 'gunicorn' in content
    assert '--chdir src' in content
    assert 'app:create_app()' in content
