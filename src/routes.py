import os
import re
from flask import Blueprint, abort, current_app, jsonify, make_response, redirect, render_template, request, send_from_directory, url_for
from flask_login import current_user, login_required
from models import Game
from rating import BOT_RATINGS

game_bp = Blueprint('game', __name__)

VALID_BOT_IDS = set(BOT_RATINGS.keys())
_SHA256_RE = re.compile(r'^[0-9A-F]{2}(:[0-9A-F]{2}){31}$')


def _normalize_sha256_fingerprint(raw: str) -> str:
    cleaned = raw.strip().upper()
    if re.fullmatch(r'[0-9A-F]{64}', cleaned):
        cleaned = ':'.join(cleaned[i:i + 2] for i in range(0, 64, 2))
    if not _SHA256_RE.fullmatch(cleaned):
        raise ValueError(f'Invalid SHA-256 certificate fingerprint: {raw!r}')
    return cleaned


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
    resp = make_response(render_template('dashboard.html', games=games))
    resp.headers['Cache-Control'] = 'private, no-store'
    return resp


@game_bp.route('/play')
def play():
    mode = request.args.get('mode', 'pass_and_play')
    bot = request.args.get('bot', '')
    color = request.args.get('color', 'white')

    if mode not in ('bot', 'pass_and_play'):
        abort(400)
    if color not in ('white', 'black'):
        abort(400)
    if mode == 'bot' and bot not in VALID_BOT_IDS:
        abort(400)

    # Render a user-independent HTML shell (no username, session, or CSRF token).
    resp = make_response(render_template('play.html'))
    resp.headers['Cache-Control'] = 'public, max-age=0, must-revalidate'
    return resp


@game_bp.route('/history')
@login_required
def history():
    page = max(1, request.args.get('page', 1, type=int))
    games = Game.query.filter_by(user_id=current_user.id)\
                      .order_by(Game.played_at.desc())\
                      .paginate(page=page, per_page=10, error_out=False)
    resp = make_response(render_template('history.html', games=games))
    resp.headers['Cache-Control'] = 'private, no-store'
    return resp


@game_bp.route('/replay/<token>')
@login_required
def replay(token):
    game = Game.query.filter_by(token=token, user_id=current_user.id).first_or_404()
    resp = make_response(render_template('replay.html', game=game))
    resp.headers['Cache-Control'] = 'private, no-store'
    return resp


@game_bp.route('/sw.js')
def service_worker():
    resp = send_from_directory(
        current_app.static_folder,
        'sw.js',
        mimetype='application/javascript',
    )
    resp.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate'
    resp.headers['Service-Worker-Allowed'] = '/'
    return resp


@game_bp.route('/manifest.webmanifest')
@game_bp.route('/manifest.json')
def web_manifest():
    resp = send_from_directory(
        current_app.static_folder,
        'manifest.webmanifest',
        mimetype='application/manifest+json',
    )
    resp.headers['Cache-Control'] = 'public, max-age=3600'
    return resp


@game_bp.route('/.well-known/assetlinks.json')
def assetlinks():
    package_name = os.environ.get('ANDROID_PACKAGE_NAME', '').strip()
    raw_fps = os.environ.get('ANDROID_SHA256_FINGERPRINTS', '').strip()
    if not package_name or not raw_fps:
        return jsonify({
            'error': 'Digital Asset Links not configured. Set ANDROID_PACKAGE_NAME and ANDROID_SHA256_FINGERPRINTS.'
        }), 404

    try:
        fingerprints = [
            _normalize_sha256_fingerprint(part)
            for part in raw_fps.split(',')
            if part.strip()
        ]
    except ValueError as err:
        return jsonify({'error': str(err)}), 500

    if not fingerprints:
        return jsonify({'error': 'ANDROID_SHA256_FINGERPRINTS is empty.'}), 404

    payload = [
        {
            'relation': ['delegate_permission/common.handle_all_urls'],
            'target': {
                'namespace': 'android_app',
                'package_name': package_name,
                'sha256_cert_fingerprints': fingerprints,
            },
        }
    ]
    resp = jsonify(payload)
    resp.headers['Cache-Control'] = 'public, max-age=300'
    return resp
