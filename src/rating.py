"""
rating.py
Elo rating system.
"""

from extensions import db

K_FACTOR = 32  # Standard K-factor for casual play

BOT_RATINGS = {
    'recruit':        400,
    'guard':          700,
    'scout':          1000,
    'squad_leader':   1300,
    'field_captain':  1700,
    'royal_knight':   2100,
    'grand_marshal':  2500,
    'monarch':        2900,
    'sovereign':      3200,
}


def expected_score(player_rating, opponent_rating):
    return 1 / (1 + 10 ** ((opponent_rating - player_rating) / 400))


def calculate_new_rating(player_rating, opponent_rating, score):
    """
    score: 1.0 = win, 0.5 = draw, 0.0 = loss
    Returns new integer rating.
    """
    expected = expected_score(player_rating, opponent_rating)
    new_rating = player_rating + K_FACTOR * (score - expected)
    return max(100, round(new_rating))


def get_bot_rating(bot_id):
    return BOT_RATINGS.get(bot_id, 1200)


def update_player_rating(user, result, mode, bot_id=None,
                         player_color='white', accuracy=None, commit=True):
    """
    Update Elo after a bot game. Pass-and-play games do not change Elo.
    If accuracy is provided, adjust K-factor:
    - High accuracy (>=85%) -> bigger rating swing
    - Low accuracy (<50%) -> smaller rating swing
    """
    if mode != 'bot':
        return user.rating or 1200, 0

    if result not in ('1-0', '0-1', '1/2-1/2'):
        raise ValueError(f'Invalid game result for rating update: {result!r}')
    if player_color not in ('white', 'black'):
        raise ValueError(f'Invalid player_color: {player_color!r}')

    opp_rating = get_bot_rating(bot_id) if bot_id else 1200

    if result == '1/2-1/2':
        score = 0.5
    elif (result == '1-0' and player_color == 'white') or \
         (result == '0-1' and player_color == 'black'):
        score = 1.0
    else:
        score = 0.0

    # Adjust K-factor based on accuracy if available
    k = K_FACTOR
    if accuracy is not None:
        if accuracy >= 85:
            k = K_FACTOR * 1.3
        elif accuracy < 50:
            k = K_FACTOR * 0.7

    current_rating = user.rating or 1200
    expected = expected_score(current_rating, opp_rating)
    new_rating = max(100, round(current_rating + k * (score - expected)))
    rating_change = new_rating - current_rating

    user.rating = new_rating
    if commit:
        db.session.commit()

    return new_rating, rating_change
