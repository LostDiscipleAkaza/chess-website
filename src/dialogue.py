"""
dialogue.py
Loads per-bot JSON personality files and serves dialogue lines in order.
Each (bot_id, event) pair cycles through its lines sequentially.
"""

import json
import os
from rating import get_bot_rating

BOTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bots')

_BOT_DEFINITIONS = [
    {
        'id': 'recruit',
        'name': 'Recruit',
        'description': 'Ambitious soldier chasing impossible dreams.',
    },
    {
        'id': 'guard',
        'name': 'Guard',
        'description': 'Loyal protector of kingdom gates.',
    },
    {
        'id': 'scout',
        'name': 'Scout',
        'description': 'Wisdom across squares.',
    },
    {
        'id': 'squad_leader',
        'name': 'Squad Leader',
        'description': 'Responsible leader.',
    },
    {
        'id': 'field_captain',
        'name': 'Field Captain',
        'description': 'Veteran commander.',
    },
    {
        'id': 'royal_knight',
        'name': 'Royal Knight',
        'description': 'Hero of the kingdom.',
    },
    {
        'id': 'grand_marshal',
        'name': 'Grand Marshal',
        'description': 'Supreme strategist.',
    },
    {
        'id': 'monarch',
        'name': 'Monarch',
        'description': 'Burdened King.',
    },
    {
        'id': 'sovereign',
        'name': 'Sovereign',
        'description': 'The Creator.',
    },
]

# Public manifest returned by /api/bots; Elo comes from rating.get_bot_rating().
BOTS_MANIFEST = [
    {**bot, 'elo': get_bot_rating(bot['id'])}
    for bot in _BOT_DEFINITIONS
]

# Cache loaded JSON in memory
_cache: dict[str, dict] = {}

# Tracks next line index per (bot_id, event) pair
_indices: dict[tuple[str, str], int] = {}


def _load_bot(bot_id: str) -> dict:
    if bot_id in _cache:
        return _cache[bot_id]

    path = os.path.join(BOTS_DIR, f'{bot_id}.json')
    if not os.path.exists(path):
        path = os.path.join(BOTS_DIR, 'recruit.json')

    with open(path, 'r', encoding='utf-8') as f:
        data = json.load(f)

    _cache[bot_id] = data
    return data


def get_dialogue_line(bot_id: str, event: str) -> str:
    """
    Return the next dialogue line in sequence for a bot + event combination.
    Cycles back to the start after the last line.
    Falls back to 'default' if the event key is missing.
    """
    try:
        data = _load_bot(bot_id)
    except FileNotFoundError:
        return ''

    lines = data.get(event) or data.get('default') or ['...']

    key = (bot_id, event)
    idx = _indices.get(key, 0)
    line = lines[idx % len(lines)]
    _indices[key] = idx + 1

    return line
