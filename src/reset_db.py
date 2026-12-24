import os
import time
from app import create_app
from extensions import db

app = create_app()
db_uri = app.config.get('SQLALCHEMY_DATABASE_URI', '')

if db_uri.startswith('sqlite:///') and not db_uri.endswith(':memory:'):
    rel_or_abs = db_uri.removeprefix('sqlite:///')
    db_path = rel_or_abs if os.path.isabs(rel_or_abs) else os.path.join(app.instance_path, rel_or_abs)
    if os.path.exists(db_path):
        try:
            os.remove(db_path)
            print(f'Deleted old database file: {db_path}')
        except PermissionError:
            print(f'Warning: Could not delete {db_path} (file locked). Proceeding with reset...')
            time.sleep(1)

with app.app_context():
    db.drop_all()
    db.create_all()
    print('Database reset successfully with new schema.')
