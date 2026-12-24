from flask import Blueprint, request, jsonify
from flask_login import login_required, current_user
from models import db, Game
from rating import BOT_RATINGS, update_player_rating
import chess.pgn
import io

api_bp = Blueprint('api', __name__)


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

    if mode == 'bot':
        if not bot_name or bot_name not in BOT_RATINGS:
            return jsonify({'error': 'Invalid bot_name'}), 400
    else:
        bot_name = None

    game = Game(
        user_id=current_user.id,
        pgn=pgn_str,
        result=result,
        mode=mode,
        bot_name=bot_name,
        player_color=player_color,
    )
    db.session.add(game)

    rating_info = {}
    if mode == 'bot':
        new_rating, change = update_player_rating(
            current_user,
            result,
            mode,
            bot_id=bot_name,
            player_color=player_color,
            commit=False,
        )
        rating_info = {'new_rating': new_rating, 'change': change}

    db.session.commit()

    return jsonify({'status': 'saved', 'game_id': game.id, 'token': game.token, **rating_info})


@api_bp.route('/history', methods=['GET'])
@login_required
def game_history():
    games = Game.query.filter_by(user_id=current_user.id)\
                      .order_by(Game.played_at.desc())\
                      .limit(20).all()
    return jsonify([g.to_dict() for g in games])
