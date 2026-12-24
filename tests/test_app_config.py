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
    assert app.config['SECRET_KEY'] == 'dev-secret-change-in-production'


def test_database_url_normalizes_postgres_prefix(monkeypatch):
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
    app = create_app()
    assert app.config['SQLALCHEMY_DATABASE_URI'] == 'postgresql://user:pass@localhost:5432/mychess'
