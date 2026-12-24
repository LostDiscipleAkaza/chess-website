from urllib.parse import urlsplit
from flask import Blueprint, current_app, flash, redirect, render_template, request, url_for
from flask_login import login_user, logout_user, login_required, current_user
from sqlalchemy.exc import IntegrityError
from extensions import db, limiter
from models import User

auth_bp = Blueprint('auth', __name__)


def _auth_rate_limit():
    # NOTE: With the default in-memory storage backend (memory://), each Gunicorn
    # worker process tracks its own independent counters. Effective aggregate throughput
    # scales with worker count unless RATELIMIT_STORAGE_URI points to a shared store (e.g. Redis).
    return current_app.config.get('AUTH_RATE_LIMIT', '10 per minute')


def is_safe_redirect_url(target):
    """Return True only for local relative URLs such as '/dashboard' or '/play?mode=bot'."""
    if not target or not isinstance(target, str):
        return False
    if target != target.strip() or '\\' in target:
        return False
    if any(ord(ch) < 32 for ch in target):
        return False
    parsed = urlsplit(target)
    if parsed.scheme or parsed.netloc:
        return False
    return target.startswith('/') and not target.startswith('//')


@auth_bp.route('/register', methods=['GET', 'POST'])
@limiter.limit(_auth_rate_limit, methods=['POST'])
def register():
    if current_user.is_authenticated:
        return redirect(url_for('game.dashboard'))

    if request.method == 'POST':
        username = request.form.get('username', '').strip()
        email = request.form.get('email', '').strip().lower()
        password = request.form.get('password', '')

        if not username or not email or not password:
            flash('All fields are required.', 'error')
            return render_template('register.html')

        if len(username) > 64:
            flash('Username must be 64 characters or fewer.', 'error')
            return render_template('register.html')

        if len(email) > 120 or '@' not in email or '.' not in email.split('@')[-1]:
            flash('Please enter a valid email address.', 'error')
            return render_template('register.html')

        if len(password) < 6:
            flash('Password must be at least 6 characters.', 'error')
            return render_template('register.html')

        if User.query.filter_by(username=username).first():
            flash('Username already taken.', 'error')
            return render_template('register.html')

        if User.query.filter_by(email=email).first():
            flash('Email already registered.', 'error')
            return render_template('register.html')

        user = User(username=username, email=email)
        user.set_password(password)
        db.session.add(user)
        try:
            db.session.commit()
        except IntegrityError:
            db.session.rollback()
            flash('Username or email already registered.', 'error')
            return render_template('register.html')

        login_user(user)
        return redirect(url_for('game.dashboard'))

    return render_template('register.html')


@auth_bp.route('/login', methods=['GET', 'POST'])
@limiter.limit(_auth_rate_limit, methods=['POST'])
def login():
    if current_user.is_authenticated:
        return redirect(url_for('game.dashboard'))

    if request.method == 'POST':
        username = request.form.get('username', '').strip()
        password = request.form.get('password', '')

        user = User.query.filter_by(username=username).first()
        if user and user.check_password(password):
            login_user(user)
            next_page = request.form.get('next') or request.args.get('next')
            if is_safe_redirect_url(next_page):
                return redirect(next_page)
            return redirect(url_for('game.dashboard'))

        flash('Invalid username or password.', 'error')

    return render_template('login.html')


@auth_bp.route('/logout')
@login_required
def logout():
    logout_user()
    return redirect(url_for('auth.login'))
