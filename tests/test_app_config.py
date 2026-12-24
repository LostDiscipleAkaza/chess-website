import pytest
from app import create_app


def test_missing_secret_key_fails_in_production_render(monkeypatch):
    monkeypatch.delenv('SECRET_KEY', raising=False)
    monkeypatch.setenv('RENDER', 'true')
    with pytest.raises(RuntimeError, match='SECRET_KEY'):
        create_app()


def test_missing_secret_key_fails_in_production_flask_env(monkeypatch):
    monkeypatch.delenv('SECRET_KEY', raising=False)
    monkeypatch.delenv('RENDER', raising=False)
    monkeypatch.setenv('FLASK_ENV', 'production')
    with pytest.raises(RuntimeError, match='SECRET_KEY'):
        create_app()


def test_production_startup_succeeds_with_secret_key(monkeypatch, tmp_path):
    monkeypatch.setenv('RENDER', 'true')
    monkeypatch.setenv('SECRET_KEY', 'prod-super-secret')
    monkeypatch.setenv('DATABASE_URL', f'sqlite:///{tmp_path / "prod.db"}')
    app = create_app()
    assert app.config['SECRET_KEY'] == 'prod-super-secret'
    assert app.config['SESSION_COOKIE_SECURE'] is True


def test_local_startup_allows_default_secret_key_and_sqlite(monkeypatch, tmp_path):
    monkeypatch.delenv('SECRET_KEY', raising=False)
    monkeypatch.delenv('RENDER', raising=False)
    monkeypatch.delenv('FLASK_ENV', raising=False)
    monkeypatch.delenv('ENV', raising=False)
    monkeypatch.delenv('DATABASE_URL', raising=False)
    app = create_app({'TESTING': True, 'SQLALCHEMY_DATABASE_URI': f'sqlite:///{tmp_path / "local.db"}'})
    assert isinstance(app.config['SECRET_KEY'], str)
    assert len(app.config['SECRET_KEY']) >= 64


def test_database_url_normalizes_postgres_prefix(monkeypatch):
    import app as app_module
    from app import _normalize_database_url
    from extensions import db

    assert _normalize_database_url('postgres://user:pass@localhost:5432/mychess') == (
        'postgresql://user:pass@localhost:5432/mychess'
    )
    assert _normalize_database_url('postgresql://user:pass@localhost:5432/mychess') == (
        'postgresql://user:pass@localhost:5432/mychess'
    )
    assert _normalize_database_url(None) == 'sqlite:///chess.db'

    monkeypatch.setenv('SECRET_KEY', 'test-secret')
    monkeypatch.setenv('DATABASE_URL', 'postgres://user:pass@localhost:5432/mychess')
    monkeypatch.setattr(db, 'create_all', lambda: None)
    monkeypatch.setattr(app_module, '_ensure_games_columns', lambda: None)
    app = create_app()
    assert app.config['SQLALCHEMY_DATABASE_URI'] == 'postgresql://user:pass@localhost:5432/mychess'


def test_legacy_games_table_auto_upgrades_phase3_columns(tmp_path):
    import sqlite3
    from sqlalchemy import inspect
    from extensions import db

    db_file = tmp_path / 'legacy.db'
    conn = sqlite3.connect(db_file)
    conn.execute(
        '''
        CREATE TABLE games (
            id INTEGER PRIMARY KEY,
            token VARCHAR(16) UNIQUE NOT NULL,
            user_id INTEGER,
            pgn TEXT NOT NULL,
            result VARCHAR(10),
            mode VARCHAR(20),
            bot_name VARCHAR(50),
            player_color VARCHAR(10),
            white_accuracy FLOAT,
            black_accuracy FLOAT,
            played_at DATETIME
        )
        '''
    )
    conn.commit()
    conn.close()

    app = create_app({
        'TESTING': True,
        'SQLALCHEMY_DATABASE_URI': f'sqlite:///{db_file}',
    })
    with app.app_context():
        cols = {c['name'] for c in inspect(db.engine).get_columns('games')}
        assert 'client_uuid' in cols
        assert 'is_rated' in cols
        db.session.remove()
        db.engine.dispose()
