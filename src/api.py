from flask import Blueprint, request, jsonify
from flask_login import login_required, current_user
from models import db, Game
from engine import get_bot_move, detect_event
from dialogue import BOTS_MANIFEST, get_dialogue_line
from rating import BOT_RATINGS, update_player_rating, classify_move, build_style_profile
import chess
import chess.pgn
import io
import json
import os
import requests

api_bp = Blueprint('api', __name__)


@api_bp.route('/move', methods=['POST'])
def bot_move():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({'error': 'Invalid JSON payload'}), 400

    fen = data.get('fen')
    bot_id = data.get('bot_id', 'recruit')

    if not fen:
        return jsonify({'error': 'fen is required'}), 400
    if bot_id not in BOT_RATINGS:
        return jsonify({'error': 'Invalid bot_id'}), 400

    try:
        board = chess.Board(fen)
    except ValueError:
        return jsonify({'error': 'invalid FEN'}), 400

    if board.is_game_over():
        return jsonify({'error': 'Game is already over'}), 400

    try:
        bot_uci, new_fen = get_bot_move(fen, bot_id)
    except Exception as e:
        return jsonify({'error': f'Engine failed: {str(e)}'}), 502

    event = detect_event(fen, new_fen, bot_id)
    line = get_dialogue_line(bot_id, event)

    return jsonify({
        'move': bot_uci,
        'fen_after': new_fen,
        'dialogue': line,
        'event': event,
    })


@api_bp.route('/review', methods=['POST'])
def review_game():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({'error': 'Invalid JSON payload'}), 400

    pgn_str = data.get('pgn', '')
    if not pgn_str:
        return jsonify({'error': 'pgn is required'}), 400

    try:
        game = chess.pgn.read_game(io.StringIO(pgn_str))
        if game is None or game.errors or not any(game.mainline_moves()):
            return jsonify({'error': 'invalid PGN'}), 400
    except Exception as e:
        return jsonify({'error': str(e)}), 400

    moves_data = []
    white_classifications = []
    black_classifications = []

    board = game.board()
    move_num = 1

    try:
        cp_before = _eval_via_api(board.fen())

        for move in game.mainline_moves():
            color = 'white' if board.turn == chess.WHITE else 'black'
            san = board.san(move)
            board.push(move)
            fen_after = board.fen()

            cp_after = _eval_via_api(fen_after)

            if cp_before is not None and cp_after is not None:
                if color == 'white':
                    cp_loss = max(0, cp_before - cp_after)
                else:
                    cp_loss = max(0, cp_after - cp_before)
            else:
                cp_loss = None

            classification, symbol, color_hex = classify_move(cp_loss)

            move_entry = {
                'san': san,
                'move_num': move_num,
                'color': color,
                'cp_loss': cp_loss,
                'classification': classification,
                'symbol': symbol,
                'color_hex': color_hex,
                'eval_before': cp_before,
                'eval_after': cp_after,
            }
            moves_data.append(move_entry)

            if color == 'white':
                white_classifications.append((classification, symbol, color_hex))
            else:
                black_classifications.append((classification, symbol, color_hex))
                move_num += 1

            cp_before = cp_after
    except requests.RequestException as e:
        return jsonify({'error': f'Evaluation engine failed: {str(e)}'}), 502

    white_profile = build_style_profile(white_classifications, len(white_classifications))
    black_profile = build_style_profile(black_classifications, len(black_classifications))

    return jsonify({
        'moves': moves_data,
        'white': white_profile,
        'black': black_profile,
    })


def _eval_via_api(fen: str):
    """Evaluate a position using chess-api.com. Returns centipawns or None for mate."""
    resp = requests.post('https://chess-api.com/v1', json={'fen': fen, 'depth': 8}, timeout=10)
    resp.raise_for_status()
    d = resp.json()
    if d.get('mate') is not None:
        return None
    cp = d.get('centipawns')
    return int(cp) if cp is not None else None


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


@api_bp.route('/bots', methods=['GET'])
def list_bots():
    return jsonify(BOTS_MANIFEST)


@api_bp.route('/bot_dialogue/<bot_id>', methods=['GET'])
def bot_dialogue(bot_id):
    """Return the full dialogue JSON for a bot so the frontend can manage sequencing."""
    if bot_id not in BOT_RATINGS:
        return jsonify({'error': 'Unknown bot'}), 404
    bots_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bots')
    path = os.path.join(bots_dir, f'{bot_id}.json')
    if not os.path.exists(path):
        return jsonify({'error': 'Dialogue file not found'}), 404
    with open(path, 'r', encoding='utf-8') as f:
        return jsonify(json.load(f))
