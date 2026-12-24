(function () {
  'use strict';

  function startGame(botId, color) {
    window.location.href = '/play?mode=bot&bot=' + encodeURIComponent(botId) + '&color=' + encodeURIComponent(color);
  }

  function renderBotGrid() {
    var grid = document.getElementById('bot-grid');
    if (!grid) return;

    grid.textContent = '';
    if (!window.ChessBots || !ChessBots.CHESS_BOTS || !ChessBots.CHESS_BOTS.length) {
      var errP = document.createElement('p');
      errP.className = 'loading-text';
      errP.textContent = 'Could not load bot configuration.';
      grid.appendChild(errP);
      return;
    }

    ChessBots.CHESS_BOTS.forEach(function (bot) {
      var card = document.createElement('div');
      card.className = 'bot-card';

      var initial = document.createElement('div');
      initial.className = 'bot-initial';
      initial.textContent = String(bot.name || '?').charAt(0);
      card.appendChild(initial);

      var title = document.createElement('h3');
      title.textContent = bot.name;
      card.appendChild(title);

      var elo = document.createElement('p');
      elo.className = 'bot-elo';
      elo.textContent = ChessBots.formatApproxElo(bot);
      card.appendChild(elo);

      var desc = document.createElement('p');
      desc.className = 'bot-desc';
      desc.textContent = bot.description;
      card.appendChild(desc);

      var actions = document.createElement('div');
      actions.className = 'bot-actions';

      var whiteBtn = document.createElement('button');
      whiteBtn.type = 'button';
      whiteBtn.className = 'btn-sm';
      whiteBtn.textContent = 'White';
      whiteBtn.addEventListener('click', function () {
        startGame(bot.id, 'white');
      });

      var blackBtn = document.createElement('button');
      blackBtn.type = 'button';
      blackBtn.className = 'btn-sm btn-outline';
      blackBtn.textContent = 'Black';
      blackBtn.addEventListener('click', function () {
        startGame(bot.id, 'black');
      });

      actions.appendChild(whiteBtn);
      actions.appendChild(blackBtn);
      card.appendChild(actions);
      grid.appendChild(card);
    });
  }

  document.addEventListener('DOMContentLoaded', renderBotGrid);
})();
