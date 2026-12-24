(function () {
  'use strict';

  var cfgEl = document.getElementById('replay-config');
  if (!cfgEl) return;

  var cfg = JSON.parse(cfgEl.textContent || '{}');
  var PGN = cfg.pgn || '';
  var PLAYER_COLOR = cfg.player_color || 'white';
  var STOCKFISH_WORKER_URL = cfg.worker_url || '/static/vendor/stockfish/stockfish-19-lite-single.js';

  function pieceTheme(p) {
    return '/static/img/pieces/' + p + '.svg';
  }

  var chess = new Chess();
  chess.load_pgn(PGN);
  var fullHistory = chess.history({ verbose: true });

  var positions = (function () {
    var c = new Chess();
    var arr = [{ fen: c.fen(), eval: null }];
    for (var i = 0; i < fullHistory.length; i++) {
      c.move(fullHistory[i]);
      arr.push({ fen: c.fen(), eval: null });
    }
    return arr;
  })();

  var cursor = 0;
  var reviewData = null;

  var board = Chessboard('replay-board', {
    position: positions[0].fen,
    orientation: PLAYER_COLOR,
    pieceTheme: pieceTheme,
  });

  function resizeReplayBoard() {
    board.resize();
  }
  resizeReplayBoard();
  window.addEventListener('resize', resizeReplayBoard);

  function goTo(idx) {
    cursor = Math.max(0, Math.min(idx, positions.length - 1));
    render();
  }

  function step(dir) {
    goTo(cursor + dir);
  }

  function render() {
    board.position(positions[cursor].fen, false);
    updateMoveIndicator();
    updateEvalBar();
    updateMoveHighlight();
    highlightActiveMove();
  }

  function updateMoveIndicator() {
    var el = document.getElementById('move-indicator');
    if (cursor === 0) {
      el.textContent = 'Start';
    } else {
      var moveIdx = cursor - 1;
      var moveNum = Math.floor(moveIdx / 2) + 1;
      var color = moveIdx % 2 === 0 ? 'W' : 'B';
      el.textContent = moveNum + '. ' + color;
    }
  }

  function updateEvalBar() {
    if (!reviewData || cursor === 0) {
      setEvalBar({ type: 'cp', value: 0 });
      return;
    }
    var m = reviewData.moves[cursor - 1];
    if (!m) return;
    setEvalBar(m.eval_after);
  }

  function setEvalBar(whiteScore) {
    var bar = document.getElementById('eval-bar');
    var top = document.getElementById('eval-top');
    var bot = document.getElementById('eval-bot');

    if (!whiteScore) {
      bar.style.height = '50%';
      top.textContent = '';
      bot.textContent = '';
      return;
    }

    var pct = GameReview.evalToBarPercent(whiteScore);
    bar.style.height = pct + '%';

    var display = GameReview.formatEvalText(whiteScore);
    var whiteAdvantage = whiteScore.type === 'mate'
      ? whiteScore.winner === 'w'
      : whiteScore.value >= 0;

    if (whiteAdvantage) {
      top.textContent = '';
      bot.textContent = display;
    } else {
      top.textContent = display;
      bot.textContent = '';
    }
  }

  function updateMoveHighlight() {
    var el = document.getElementById('move-classification');
    if (!reviewData || cursor === 0) {
      el.textContent = '';
      return;
    }
    var m = reviewData.moves[cursor - 1];
    if (!m) {
      el.textContent = '';
      return;
    }
    el.textContent = '';
    var span = document.createElement('span');
    span.style.color = m.color_hex;
    span.style.fontWeight = '700';
    span.textContent = m.symbol + ' ' + m.classification.charAt(0).toUpperCase() + m.classification.slice(1);
    el.appendChild(span);
  }

  function highlightActiveMove() {
    document.querySelectorAll('.mpair-move').forEach(function (el) {
      el.classList.remove('active');
    });
    if (cursor > 0) {
      var activeEl = document.querySelector('[data-move-idx="' + (cursor - 1) + '"]');
      if (activeEl) {
        activeEl.classList.add('active');
        activeEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function buildMoveCell(moveIdx, move, cls) {
    var cell = document.createElement('span');
    cell.className = 'mpair-move';
    cell.setAttribute('data-move-idx', String(moveIdx));
    if (cls) {
      var sym = document.createElement('span');
      sym.className = 'move-cls-sym';
      sym.style.color = cls.color_hex;
      sym.textContent = cls.symbol;
      cell.appendChild(sym);
    }
    cell.appendChild(document.createTextNode(move ? move.san : ''));
    cell.addEventListener('click', function () {
      goTo(moveIdx + 1);
    });
    return cell;
  }

  function renderMoveList(withClassifications) {
    var inner = document.getElementById('move-list-inner');
    inner.textContent = '';

    if (!fullHistory.length) {
      var empty = document.createElement('div');
      empty.style.color = 'var(--muted)';
      empty.style.fontSize = '.78rem';
      empty.style.padding = '.5rem';
      empty.textContent = 'No moves';
      inner.appendChild(empty);
      highlightActiveMove();
      return;
    }

    for (var i = 0; i < fullHistory.length; i += 2) {
      var num = Math.floor(i / 2) + 1;
      var wMove = fullHistory[i];
      var bMove = fullHistory[i + 1];

      var wCls = withClassifications && reviewData ? reviewData.moves[i] : null;
      var bCls = withClassifications && reviewData && bMove ? reviewData.moves[i + 1] : null;

      var row = document.createElement('div');
      row.className = 'move-pair-row';

      var numEl = document.createElement('span');
      numEl.className = 'mpair-num';
      numEl.textContent = num + '.';
      row.appendChild(numEl);

      row.appendChild(buildMoveCell(i, wMove, wCls));
      row.appendChild(buildMoveCell(i + 1, bMove, bCls));
      inner.appendChild(row);
    }

    highlightActiveMove();
  }

  function showClassGrid(white, black) {
    var panel = document.getElementById('class-panel');
    var grid = document.getElementById('class-grid');
    panel.style.display = 'block';
    grid.textContent = '';

    var rows = [
      { key: 'best',        sym: '★',  label: 'Best',        color: '#1bada6' },
      { key: 'excellent',   sym: '✓',  label: 'Excellent',   color: '#96bc4b' },
      { key: 'good',        sym: '●',  label: 'Good',        color: '#96bc4b' },
      { key: 'inaccuracy',  sym: '?!', label: 'Inaccuracy',  color: '#f0c15f' },
      { key: 'mistake',     sym: '?',  label: 'Mistake',     color: '#e87b2e' },
      { key: 'blunder',     sym: '??', label: 'Blunder',     color: '#ca3431' },
    ];

    rows.forEach(function (r) {
      var cell = document.createElement('div');
      cell.className = 'class-cell';

      var sym = document.createElement('span');
      sym.className = 'class-sym';
      sym.style.color = r.color;
      sym.textContent = r.sym;

      var info = document.createElement('div');
      info.className = 'class-info';

      var label = document.createElement('div');
      label.className = 'class-name';
      label.textContent = r.label;

      var counts = document.createElement('div');
      counts.className = 'class-counts';

      var wSpan = document.createElement('span');
      wSpan.className = 'class-w';
      wSpan.textContent = String(white[r.key] || 0);

      var sep = document.createElement('span');
      sep.style.color = 'var(--border)';
      sep.textContent = ' / ';

      var bSpan = document.createElement('span');
      bSpan.className = 'class-b';
      bSpan.textContent = String(black[r.key] || 0);

      counts.appendChild(wSpan);
      counts.appendChild(sep);
      counts.appendChild(bSpan);
      info.appendChild(label);
      info.appendChild(counts);
      cell.appendChild(sym);
      cell.appendChild(info);
      grid.appendChild(cell);
    });
  }

  var activeReviewClient = null;
  window.addEventListener('beforeunload', function () {
    if (activeReviewClient) {
      activeReviewClient.terminate();
      activeReviewClient = null;
    }
  });

  function analyseGame() {
    var btn = document.getElementById('analyse-btn');
    var statusEl = document.getElementById('acc-status');
    var progressEl = document.getElementById('review-progress');

    if (!fullHistory.length) {
      statusEl.textContent = 'No moves to analyse.';
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Analysing...';

    var totalPositions = fullHistory.length + 1;
    progressEl.hidden = false;
    progressEl.max = totalPositions;
    progressEl.value = 0;
    statusEl.textContent = 'Starting Stockfish (0 / ' + totalPositions + ')...';

    if (activeReviewClient) {
      activeReviewClient.terminate();
    }
    var client = new ChessEngine.StockfishClient(STOCKFISH_WORKER_URL);
    activeReviewClient = client;

    client.newGame()
      .then(function () {
        return GameReview.analyseGameMoves(fullHistory, Chess, client, function (done, total) {
          progressEl.max = total;
          progressEl.value = done;
          statusEl.textContent = 'Analysing position ' + done + ' of ' + total + '...';
        });
      })
      .then(function (data) {
        reviewData = data;

        document.getElementById('acc-loader').style.display = 'none';
        document.getElementById('acc-content').style.display = 'block';

        var wa = typeof data.white.accuracy === 'number' ? data.white.accuracy : 0;
        var ba = typeof data.black.accuracy === 'number' ? data.black.accuracy : 0;

        document.getElementById('white-acc').textContent = wa.toFixed(1) + '%';
        document.getElementById('black-acc').textContent = ba.toFixed(1) + '%';
        document.getElementById('white-acc-bar').style.width = wa + '%';
        document.getElementById('black-acc-bar').style.width = ba + '%';

        showClassGrid(data.white, data.black);
        renderMoveList(true);
        updateEvalBar();
        updateMoveHighlight();

        btn.textContent = 'Analysis Complete';
      })
      .catch(function (err) {
        progressEl.hidden = true;
        statusEl.textContent = 'Analysis error: ' + (err && err.message ? err.message : 'Failed');
        btn.disabled = false;
        btn.textContent = 'Retry Analysis';
      })
      .finally(function () {
        client.terminate();
        if (activeReviewClient === client) {
          activeReviewClient = null;
        }
      });
  }

  document.getElementById('nav-first').addEventListener('click', function () { goTo(0); });
  document.getElementById('nav-prev').addEventListener('click', function () { step(-1); });
  document.getElementById('nav-next').addEventListener('click', function () { step(1); });
  document.getElementById('nav-last').addEventListener('click', function () { goTo(positions.length - 1); });
  document.getElementById('analyse-btn').addEventListener('click', analyseGame);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight') step(1);
    if (e.key === 'ArrowLeft') step(-1);
    if (e.key === 'Home') goTo(0);
    if (e.key === 'End') goTo(positions.length - 1);
  });

  renderMoveList(false);
  render();
})();
