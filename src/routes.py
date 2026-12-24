from flask import Blueprint, abort, redirect, render_template, request, url_for
from flask_login import current_user, login_required
from dialogue import BOTS_MANIFEST
from models import Game

game_bp = Blueprint('game', __name__)

VALID_BOT_IDS = {bot['id'] for bot in BOTS_MANIFEST}


@game_bp.route('/')
def home():
    if current_user.is_authenticated:
        return redirect(url_for('game.dashboard'))
    return render_template('home.html')


@game_bp.route('/dashboard')
@login_required
def dashboard():
    games = Game.query.filter_by(user_id=current_user.id)\
                      .order_by(Game.played_at.desc())\
                      .limit(5).all()
    return render_template('dashboard.html', games=games)


@game_bp.route('/play')
def play():
    mode = request.args.get('mode', 'pass_and_play')
    bot = request.args.get('bot', '')
    color = request.args.get('color', 'white')

    if mode not in ('bot', 'pass_and_play'):
        abort(400)
    if color not in ('white', 'black'):
        abort(400)
    if mode == 'bot':
        if bot not in VALID_BOT_IDS:
            abort(400)
    else:
        bot = ''

    return render_template('play.html', mode=mode, bot=bot, color=color)


@game_bp.route('/history')
@login_required
def history():
    page = max(1, request.args.get('page', 1, type=int))
    games = Game.query.filter_by(user_id=current_user.id)\
                      .order_by(Game.played_at.desc())\
                      .paginate(page=page, per_page=10, error_out=False)
    return render_template('history.html', games=games)


@game_bp.route('/replay/<token>')
@login_required
def replay(token):
    game = Game.query.filter_by(token=token, user_id=current_user.id).first_or_404()
    return render_template('replay.html', game=game)
