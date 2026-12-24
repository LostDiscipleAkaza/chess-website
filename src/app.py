import mimetypes
import os
from flask import Flask, jsonify, redirect, request, url_for
from flask_wtf.csrf import CSRFError
from sqlalchemy import inspect, text
from extensions import csrf, db, login_manager

mimetypes.add_type('application/wasm', '.wasm')
mimetypes.add_type('application/javascript', '.js')
mimetypes.add_type('application/manifest+json', '.webmanifest')


def _is_production(test_config=None):
    if test_config and test_config.get('TESTING'):
        return False
    return bool(
        os.environ.get('RENDER')
        or os.environ.get('FLASK_ENV') == 'production'
        or os.environ.get('ENV') == 'production'
    )


def _normalize_database_url(raw_url):
    if not raw_url:
        return 'sqlite:///chess.db'
    url = raw_url.strip()
    if url.startswith('postgres://'):
        url = url.replace('postgres://', 'postgresql://', 1)
    return url


def _ensure_games_columns():
    """Add Phase 3 columns idempotently on pre-existing SQLite/Postgres databases."""
    inspector = inspect(db.engine)
    if 'games' not in inspector.get_table_names():
        return
    cols = {c['name'] for c in inspector.get_columns('games')}
    dialect = db.engine.dialect.name
    stmts = []
    if 'client_uuid' not in cols:
        stmts.append('ALTER TABLE games ADD COLUMN client_uuid VARCHAR(36)')
        stmts.append('CREATE UNIQUE INDEX IF NOT EXISTS ix_games_client_uuid ON games (client_uuid)')
    if 'is_rated' not in cols:
        default_true = 'TRUE' if dialect == 'postgresql' else '1'
        stmts.append(f'ALTER TABLE games ADD COLUMN is_rated BOOLEAN NOT NULL DEFAULT {default_true}')
    if stmts:
        with db.engine.begin() as conn:
            for sql in stmts:
                conn.execute(text(sql))


def create_app(test_config=None):
    app = Flask(__name__)
    is_prod = _is_production(test_config)

    secret_key = os.environ.get('SECRET_KEY')
    if not secret_key:
        if is_prod:
            raise RuntimeError('SECRET_KEY environment variable must be set in production.')
        secret_key = 'dev-secret-change-in-production'

    app.config['SECRET_KEY'] = secret_key
    app.config['SQLALCHEMY_DATABASE_URI'] = _normalize_database_url(
        os.environ.get('DATABASE_URL')
    )
    app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
    app.config['SESSION_COOKIE_HTTPONLY'] = True
    app.config['SESSION_COOKIE_SAMESITE'] = 'Lax'
    if is_prod:
        app.config['SESSION_COOKIE_SECURE'] = True

    if test_config is not None:
        app.config.update(test_config)

    db.init_app(app)
    login_manager.init_app(app)
    login_manager.login_view = 'auth.login'
    csrf.init_app(app)

    @login_manager.unauthorized_handler
    def unauthorized():
        if request.path.startswith('/api/'):
            return jsonify({'error': 'Authentication required. Please log in.'}), 401
        next_target = request.full_path if request.query_string else request.path
        return redirect(url_for('auth.login', next=next_target))

    @app.errorhandler(CSRFError)
    def handle_csrf_error(err):
        if request.path.startswith('/api/') or request.is_json:
            return jsonify({'error': f'CSRF validation failed: {err.description}'}), 400
        return f'Bad Request: {err.description}', 400

    import models  # noqa: F401
    from auth import auth_bp
    from routes import game_bp
    from api import api_bp

    app.register_blueprint(auth_bp)
    app.register_blueprint(game_bp)
    app.register_blueprint(api_bp, url_prefix='/api')

    with app.app_context():
        db.create_all()
        _ensure_games_columns()

    return app


if __name__ == '__main__':
    app = create_app()
    app.run(debug=False, host='0.0.0.0', port=int(os.environ.get('PORT', 5000)))
