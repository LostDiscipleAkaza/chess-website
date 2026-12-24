from datetime import datetime, timedelta, timezone
import io
import uuid
import chess
import chess.pgn
from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from flask_wtf.csrf import generate_csrf
from sqlalchemy.exc import IntegrityError
from models import Game, db
from rating import BOT_RATINGS, update_player_rating

api_bp = Blueprint('api', __name__)
MAX_PGN_BYTES = 32768
MAX_PGN_PLIES = 1000
_MIN_PLAYED_AT = datetime(2020, 1, 1)


@api_bp.after_request
def prevent_api_caching(response):
    response.headers['Cache-Control'] = 'no-store'
    return response


@api_bp.route('/session', methods=['GET'])
def session_status():
    return jsonify({
        'authenticated': current_user.is_authenticated,
        'user_id': current_user.id if current_user.is_authenticated else None,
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


def _parse_played_at(raw_value):
    if raw_value is None or raw_value == '':
        return None
    if not isinstance(raw_value, str):
        raise ValueError('Invalid played_at timestamp')
    text = raw_value.strip()
    if text.endswith(('Z', 'z')):
        text = text[:-1] + '+00:00'
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
    if dt < _MIN_PLAYED_AT or dt > now_utc + timedelta(minutes=5):
        raise ValueError('played_at timestamp is out of allowed range')
    return dt


def _validate_pgn_and_result(pgn_str, result, mode, player_color):
    if not isinstance(pgn_str, str) or not pgn_str.strip():
        return 'pgn is required', 400
    if len(pgn_str.encode('utf-8')) > MAX_PGN_BYTES:
        return f'PGN exceeds maximum allowed size ({MAX_PGN_BYTES} bytes)', 413

    parsed_game = chess.pgn.read_game(io.StringIO(pgn_str))
    if parsed_game is None or parsed_game.errors:
        return 'Invalid PGN', 400
    if 'FEN' in parsed_game.headers or 'SetUp' in parsed_game.headers:
        return 'Custom starting FEN is not permitted', 400

    header_result = parsed_game.headers.get('Result')
    if header_result in ('1-0', '0-1', '1/2-1/2') and header_result != result:
        return 'PGN Result header contradicts submitted result', 400

    board = parsed_game.board()
    move_count = 0
    for move in parsed_game.mainline_moves():
        if move_count >= MAX_PGN_PLIES:
            return f'PGN exceeds maximum allowed move limit ({MAX_PGN_PLIES} plies)', 400
        if move not in board.legal_moves:
            return 'Invalid PGN: illegal move', 400
        board.push(move)
        move_count += 1

    if move_count == 0 and header_result not in ('1-0', '0-1', '1/2-1/2'):
        return 'Invalid PGN', 400

    if board.is_checkmate():
        expected = '1-0' if board.turn == chess.BLACK else '0-1'
        if result != expected:
            return 'Submitted result contradicts checkmate position', 400
        return None, 200

    if (
        board.is_stalemate()
        or board.is_insufficient_material()
        or board.is_seventyfive_moves()
        or board.is_fivefold_repetition()
    ):
        if result != '1/2-1/2':
            return 'Submitted result contradicts drawn final position', 400
        return None, 200

    if board.can_claim_draw() and result == '1/2-1/2':
        return None, 200

    if result == '1/2-1/2':
        return 'Unfinished games cannot be saved as draws without a draw condition', 400

    if mode == 'bot':
        expected_resign = '0-1' if player_color == 'white' else '1-0'
        if result != expected_resign:
            return "Decisive unfinished bot games are only accepted as the player's resignation", 400
    else:
        expected_resign = '0-1' if board.turn == chess.WHITE else '1-0'
        if result != expected_resign:
            return 'Pass-and-play resignation must award the game to the side not on turn', 400

    return None, 200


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
    raw_played_at = data.get('played_at')
    offline = bool(data.get('offline', False))

    if mode not in ('bot', 'pass_and_play'):
        return jsonify({'error': 'Invalid mode'}), 400
    if result not in ('1-0', '0-1', '1/2-1/2'):
        return jsonify({'error': 'Invalid game result'}), 400
    if player_color not in ('white', 'black'):
        return jsonify({'error': 'Invalid player color'}), 400

    pgn_error, pgn_status = _validate_pgn_and_result(pgn_str, result, mode, player_color)
    if pgn_error:
        return jsonify({'error': pgn_error}), pgn_status

    try:
        played_at = _parse_played_at(raw_played_at)
    except ValueError as err:
        return jsonify({'error': str(err)}), 400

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
        **({'played_at': played_at} if played_at is not None else {}),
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
