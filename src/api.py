import io
import uuid
import chess.pgn
from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from flask_wtf.csrf import generate_csrf
from sqlalchemy.exc import IntegrityError
from models import Game, db
from rating import BOT_RATINGS, update_player_rating

api_bp = Blueprint('api', __name__)


@api_bp.after_request
def prevent_api_caching(response):
    response.headers['Cache-Control'] = 'no-store'
    return response


@api_bp.route('/session', methods=['GET'])
def session_status():
    return jsonify({
        'authenticated': current_user.is_authenticated,
        'username': current_user.username if current_user.is_authenticated else None,
        'rating': (current_user.rating or 1200) if current_user.is_authenticated else None,
        'csrf_token': generate_csrf(),
    })


def _duplicate_response(existing):
    if existing.user_id != current_user.id:
        return jsonify({'error': 'Conflict: game UUID belongs to another account'}), 409
    return jsonify({
        'status': 'saved',
        'duplicate': True,
        'game_id': existing.id,
        'token': existing.token,
        'client_uuid': existing.client_uuid,
        'rated': bool(existing.is_rated),
    })


@api_bp.route('/save', methods=['POST'])
@login_required
def save_game():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({'error': 'Invalid JSON payload'}), 400

    pgn_str = data.get('pgn', '')
    result = data.get('result', '')
    mode = data.get('mode', 'pass_and_play')
    bot_name = data.get('bot_name')
    player_color = data.get('player_color', 'white')
    raw_uuid = data.get('client_uuid')
    offline = bool(data.get('offline', False))

    if not isinstance(pgn_str, str) or not pgn_str.strip():
        return jsonify({'error': 'pgn is required'}), 400
    parsed_game = chess.pgn.read_game(io.StringIO(pgn_str))
    if (
        parsed_game is None
        or parsed_game.errors
        or (not any(parsed_game.mainline_moves()) and parsed_game.headers.get('Result') not in ('1-0', '0-1', '1/2-1/2'))
    ):
        return jsonify({'error': 'Invalid PGN'}), 400
    if mode not in ('bot', 'pass_and_play'):
        return jsonify({'error': 'Invalid mode'}), 400
    if result not in ('1-0', '0-1', '1/2-1/2'):
        return jsonify({'error': 'Invalid game result'}), 400
    if player_color not in ('white', 'black'):
        return jsonify({'error': 'Invalid player color'}), 400

    client_uuid = None
    if raw_uuid is not None and raw_uuid != '':
        try:
            client_uuid = str(uuid.UUID(str(raw_uuid)))
        except (ValueError, AttributeError, TypeError):
            return jsonify({'error': 'Invalid client_uuid'}), 400

    if mode == 'bot':
        if not bot_name or bot_name not in BOT_RATINGS:
            return jsonify({'error': 'Invalid bot_name'}), 400
    else:
        bot_name = None

    if client_uuid:
        existing = Game.query.filter_by(client_uuid=client_uuid).first()
        if existing:
            return _duplicate_response(existing)

    is_rated = (mode == 'bot') and (not offline)

    game = Game(
        user_id=current_user.id,
        client_uuid=client_uuid,
        pgn=pgn_str,
        result=result,
        mode=mode,
        bot_name=bot_name,
        player_color=player_color,
        is_rated=is_rated,
    )
    db.session.add(game)

    rating_info = {}
    if is_rated:
        new_rating, change = update_player_rating(
            current_user,
            result,
            mode,
            bot_id=bot_name,
            player_color=player_color,
            commit=False,
        )
        rating_info = {'new_rating': new_rating, 'change': change}

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        if client_uuid:
            existing = Game.query.filter_by(client_uuid=client_uuid).first()
            if existing:
                return _duplicate_response(existing)
        raise

    return jsonify({
        'status': 'saved',
        'duplicate': False,
        'game_id': game.id,
        'token': game.token,
        'client_uuid': game.client_uuid,
        'rated': is_rated,
        **rating_info,
    })


@api_bp.route('/history', methods=['GET'])
@login_required
def game_history():
    games = Game.query.filter_by(user_id=current_user.id)\
                      .order_by(Game.played_at.desc())\
                      .limit(20).all()
    return jsonify([g.to_dict() for g in games])
