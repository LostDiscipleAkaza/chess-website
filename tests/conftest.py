import os
import re
import sys
from pathlib import Path
import pytest

SRC_DIR = str(Path(__file__).resolve().parent.parent / 'src')
if SRC_DIR not in sys.path:
    sys.path.insert(0, SRC_DIR)

from app import create_app
from extensions import db
from models import User


@pytest.fixture
def app(tmp_path):
    db_file = tmp_path / 'test.db'
    application = create_app({
        'TESTING': True,
        'SQLALCHEMY_DATABASE_URI': f'sqlite:///{db_file}',
        'WTF_CSRF_ENABLED': True,
    })
    yield application
    with application.app_context():
        db.session.remove()
        db.drop_all()


@pytest.fixture
def client(app):
    return app.test_client()


def extract_csrf_token(html_bytes):
    html = html_bytes.decode('utf-8')
    match = re.search(r'<meta\s+name="csrf-token"\s+content="([^"]+)"', html)
    if match:
        return match.group(1)
    match = re.search(r'name="csrf_token"\s+value="([^"]+)"', html)
    assert match, 'CSRF token not found in HTML response'
    return match.group(1)


def get_csrf_token(client, path='/login'):
    if path == '/api/session':
        resp = client.get('/api/session')
        assert resp.status_code == 200
        return resp.get_json()['csrf_token']
    resp = client.get(path)
    assert resp.status_code == 200
    return extract_csrf_token(resp.data)


def get_api_csrf_token(client):
    resp = client.get('/api/session')
    assert resp.status_code == 200
    return resp.get_json()['csrf_token']


def create_user(app, username='alice', email='alice@example.com', password='password123', rating=1200):
    with app.app_context():
        user = User(username=username, email=email, rating=rating)
        user.set_password(password)
        db.session.add(user)
        db.session.commit()
        return user.id


def login_as(client, username='alice', password='password123'):
    token = get_csrf_token(client, '/login')
    return client.post(
        '/login',
        data={'username': username, 'password': password, 'csrf_token': token},
        follow_redirects=False,
    )
