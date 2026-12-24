(function () {
  'use strict';

  var urlParams = new URLSearchParams(window.location.search);
  var rawMode   = urlParams.get('mode') || 'pass_and_play';
  var rawBot    = urlParams.get('bot') || '';
  var rawColor  = urlParams.get('color') || 'white';

  var MODE      = (rawMode === 'bot') ? 'bot' : 'pass_and_play';
  var MY_COLOR  = (rawColor === 'black') ? 'black' : 'white';
  var botConfig = (MODE === 'bot' && window.ChessBots) ? ChessBots.getBotById(rawBot) : null;
  var BOT_ID    = (MODE === 'bot' && botConfig) ? botConfig.id : '';

  var STOCKFISH_WORKER_URL = '/static/vendor/stockfish/stockfish-19-lite-single.js';
  var currentGameUuid = OfflineStore.generateUuid();
  var playedOffline   = !navigator.onLine;
  var sessionState    = { authenticated: false, username: null, user_id: null };

  var prefersReducedMotion = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var MOVE_SPEED     = prefersReducedMotion ? 0 : 150;
  var SNAP_SPEED     = prefersReducedMotion ? 0 : 40;
  var SNAPBACK_SPEED = prefersReducedMotion ? 0 : 40;
  var APPEAR_SPEED   = prefersReducedMotion ? 0 : 100;
  var TRASH_SPEED    = prefersReducedMotion ? 0 : 80;

  var chess    = new Chess();
  var moveList = document.getElementById('move-list');
  var engineClient = (MODE === 'bot' && botConfig) ? new ChessEngine.StockfishClient(STOCKFISH_WORKER_URL) : null;

  var ppTurn         = 'white';
  var selectedSquare = null;
  var premoveSelectedSquare = null;
  var premove        = null; // { from, to, promotion }
  var lastMoveSquares = { from: null, to: null };
  var prevSelectedBeforePointerDown = null;

  var botThinking    = false;
  var gameEnded      = false;
  var isDragging     = false;
  var boardAnimating = false;
  var pendingResize  = false;
  var pendingMoveEndCallback = null;
  var pendingAnimFallbackTimer = null;
  var ignoreMouseUntil = 0;

  var lastEvalWhite  = { type: 'cp', value: 20 };
  var lastPlayerTurnMeta = { fenBefore: null, playerColor: null };
  var endModalTimer  = null;

  var botInfoBar = document.getElementById('bot-info-bar');
  var chatStrip  = document.getElementById('chat-strip');
  if (MODE === 'bot') {
    botInfoBar.style.display = 'flex';
    chatStrip.style.display  = 'flex';
  }

  function loginUrlWithNext() {
    var nextPath = window.location.pathname + window.location.search;
    return '/login?next=' + encodeURIComponent(nextPath);
  }

  function setStatusWithLoginLink(el, prefix, linkLabel, suffix) {
    el.textContent = '';
    el.appendChild(document.createTextNode(prefix));
    var link = document.createElement('a');
    link.href = loginUrlWithNext();
    link.textContent = linkLabel;
    el.appendChild(link);
    if (suffix) {
      el.appendChild(document.createTextNode(suffix));
    }
  }

  function makeNavLink(href, text, className) {
    var a = document.createElement('a');
    a.href = href;
    a.textContent = text;
    if (className) a.className = className;
    return a;
  }

  // ── Session & Offline Sync Bar ────────────────────────────
  function updateSessionUi() {
    var authSlot = document.getElementById('nav-auth-slot');
    var homeLink = document.getElementById('modal-home-link');

    function setOfflineBadge() {
      authSlot.textContent = '';
      var badge = document.createElement('span');
      badge.className = 'nav-offline-badge';
      badge.textContent = 'Offline Mode';
      authSlot.appendChild(badge);
    }

    if (!navigator.onLine) {
      setOfflineBadge();
      homeLink.href = '/play';
      homeLink.textContent = 'Play';
      return Promise.resolve();
    }

    return PwaSync.fetchSession().then(function (s) {
      sessionState = s;
      authSlot.textContent = '';
      if (s.authenticated && s.username) {
        authSlot.appendChild(makeNavLink('/dashboard', 'Home'));
        authSlot.appendChild(makeNavLink('/history', 'Play History'));
        var userSpan = document.createElement('span');
        userSpan.className = 'nav-user';
        userSpan.textContent = s.username;
        authSlot.appendChild(userSpan);
        authSlot.appendChild(makeNavLink('/logout', 'Logout', 'btn-outline'));
        homeLink.href = '/dashboard';
        homeLink.textContent = 'Dashboard';
      } else {
        authSlot.appendChild(makeNavLink(loginUrlWithNext(), 'Login'));
        authSlot.appendChild(makeNavLink('/register', 'Register', 'btn-primary'));
        homeLink.href = '/';
        homeLink.textContent = 'Home';
      }
    }).catch(function () {
      setOfflineBadge();
    });
  }

  function updatePendingBanner(syncDetail) {
    var bar = document.getElementById('offline-sync-bar');
    var txt = document.getElementById('offline-sync-text');
    var btn = document.getElementById('btn-sync-now');

    OfflineStore.getPendingGames().then(function (allItems) {
      var uploadable = allItems.filter(function (g) { return g.status !== 'failed'; });
      var failedItems = allItems.filter(function (g) { return g.status === 'failed'; });
      var count = uploadable.length;

      if (syncDetail && syncDetail.failed > 0) {
        var firstErr = (syncDetail.failedGames && syncDetail.failedGames[0] && syncDetail.failedGames[0].error)
          || syncDetail.error || 'Rejected by server';
        bar.hidden = false;
        txt.textContent = syncDetail.failed + ' offline game' + (syncDetail.failed === 1 ? '' : 's') + ' failed to upload: ' + firstErr;
        btn.hidden = count === 0;
        return;
      }

      if (syncDetail && syncDetail.otherAccountPending > 0 && count === syncDetail.otherAccountPending) {
        bar.hidden = false;
        txt.textContent = syncDetail.otherAccountPending + ' offline game' + (syncDetail.otherAccountPending === 1 ? '' : 's') + ' belong to another account and stayed queued.';
        btn.hidden = true;
        return;
      }

      if (syncDetail && syncDetail.synced > 0 && count === 0 && failedItems.length === 0) {
        bar.hidden = false;
        txt.textContent = 'Uploaded ' + syncDetail.synced + ' offline game' + (syncDetail.synced === 1 ? '' : 's') + ' (unrated).';
        btn.hidden = true;
        return;
      }

      if (count > 0) {
        bar.hidden = false;
        if (!navigator.onLine) {
          txt.textContent = count + ' offline game' + (count === 1 ? '' : 's') + ' saved locally. Will upload when online.';
          btn.hidden = true;
        } else if (syncDetail && syncDetail.requiresLogin) {
          setStatusWithLoginLink(txt, count + ' offline game' + (count === 1 ? '' : 's') + ' waiting. ', 'Log in', ' to upload.');
          btn.hidden = true;
        } else if (syncDetail && syncDetail.csrfError) {
          txt.textContent = 'Session CSRF token expired. Reload the page to upload ' + count + ' queued game' + (count === 1 ? '' : 's') + '.';
          btn.hidden = false;
        } else {
          txt.textContent = count + ' offline game' + (count === 1 ? '' : 's') + ' ready to upload (unrated).';
          btn.hidden = false;
        }
        return;
      }

      if (failedItems.length > 0) {
        bar.hidden = false;
        txt.textContent = failedItems.length + ' queued offline game' + (failedItems.length === 1 ? '' : 's') + ' rejected by server: ' + (failedItems[0].error || 'Invalid game data');
        btn.hidden = true;
        return;
      }

      bar.hidden = true;
      btn.hidden = true;
    }).catch(function () {});
  }

  document.getElementById('btn-sync-now').addEventListener('click', function () {
    PwaSync.syncPendingGames().then(function (res) {
      updatePendingBanner(res);
    });
  });

  window.addEventListener('offline', function () {
    playedOffline = true;
    updateSessionUi();
    updatePendingBanner();
  });
  window.addEventListener('online', function () {
    updateSessionUi().then(function () {
      return PwaSync.syncPendingGames();
    }).then(function (res) {
      updatePendingBanner(res);
    }).catch(function () {});
  });
  window.addEventListener('mychess:sync', function (ev) {
    updatePendingBanner(ev.detail);
  });

  // ── Offline Mode / Bot Picker Modal ───────────────────────
  function renderModePicker() {
    var list = document.getElementById('mode-modal-bots');
    list.textContent = '';
    if (!window.ChessBots || !ChessBots.CHESS_BOTS) return;

    ChessBots.CHESS_BOTS.forEach(function (b) {
      var item = document.createElement('div');
      item.className = 'mode-bot-item';

      var h4 = document.createElement('h4');
      h4.textContent = b.name;
      item.appendChild(h4);

      var eloDiv = document.createElement('div');
      eloDiv.className = 'bot-elo';
      eloDiv.textContent = ChessBots.formatApproxElo(b);
      item.appendChild(eloDiv);

      var actions = document.createElement('div');
      actions.className = 'mode-bot-actions';

      var wBtn = document.createElement('button');
      wBtn.type = 'button';
      wBtn.className = 'btn-sm';
      wBtn.textContent = 'White';
      wBtn.addEventListener('click', function () {
        window.location.href = '/play?mode=bot&bot=' + encodeURIComponent(b.id) + '&color=white';
      });

      var bBtn = document.createElement('button');
      bBtn.type = 'button';
      bBtn.className = 'btn-sm btn-outline';
      bBtn.textContent = 'Black';
      bBtn.addEventListener('click', function () {
        window.location.href = '/play?mode=bot&bot=' + encodeURIComponent(b.id) + '&color=black';
      });

      actions.appendChild(wBtn);
      actions.appendChild(bBtn);
      item.appendChild(actions);
      list.appendChild(item);
    });
  }

  document.getElementById('btn-change-mode').addEventListener('click', function () {
    renderModePicker();
    document.getElementById('mode-modal').style.display = 'flex';
  });
  document.getElementById('mode-pass-play-btn').addEventListener('click', function () {
    window.location.href = '/play?mode=pass_and_play';
  });
  document.getElementById('mode-modal-close').addEventListener('click', function () {
    document.getElementById('mode-modal').style.display = 'none';
  });
  document.getElementById('mode-modal').addEventListener('click', function (e) {
    if (e.target === this) this.style.display = 'none';
  });

  // ── Self-hosted Piece SVGs & Turn State ───────────────────
  function pieceTheme(p) {
    return '/static/img/pieces/' + p + '.svg';
  }

  function activeColor() {
    if (MODE === 'bot') return MY_COLOR[0];
    return ppTurn[0];
  }

  function canMove() {
    if (gameEnded)         return false;
    if (chess.game_over()) return false;
    if (botThinking)       return false;
    if (boardAnimating)    return false;
    if (MODE === 'bot' && !botConfig) return false;
    return chess.turn() === activeColor();
  }

  function isWaitingForBot() {
    if (MODE !== 'bot' || !botConfig) return false;
    if (gameEnded || chess.game_over()) return false;
    return chess.turn() !== activeColor();
  }

  // ── Paced, Board-Aware Dialogue System ────────────────────
  var chatController = null;
  var greetingTimer = null;

  function cancelGreetingTimer() {
    if (greetingTimer) {
      clearTimeout(greetingTimer);
      greetingTimer = null;
    }
    if (chatController) {
      chatController.markGameplayStarted();
    }
  }

  function loadBotDialogue() {
    if (!BOT_ID) return;
    fetch('/static/bots/' + encodeURIComponent(BOT_ID) + '.json')
      .then(function (r) {
        if (!r.ok) throw new Error('Failed to load bot dialogue (HTTP ' + r.status + ')');
        return r.json();
      })
      .then(function (data) {
        chatController = BotDialogue.createChatController(data);
        showNextGreeting();
      })
      .catch(function (err) {
        console.warn('Could not load bot dialogue:', err);
      });
  }

  function showNextGreeting() {
    if (!chatController || gameEnded || chess.history().length > 0) return;
    var step = chatController.nextGreetingLine();
    if (step.line !== null) {
      addChat(step.line);
    }
    if (step.hasMore) {
      greetingTimer = setTimeout(showNextGreeting, 3200);
    }
  }

  function showEndDialogue(botWon) {
    if (!chatController) return;
    var lines = chatController.getEndLines(botWon);
    if (lines.length && lines[0]) {
      addChat(lines[0]);
    }
  }

  // ── Highlights & Premove Rendering ────────────────────────
  function renderBoardHighlights() {
    $('#board .square-55d63').removeClass(
      'highlight-last-move highlight-selected highlight-move highlight-premove highlight-premove-select'
    );
    $('#board .dot-hint').remove();

    if (lastMoveSquares.from && lastMoveSquares.to) {
      $('#board .square-' + lastMoveSquares.from).addClass('highlight-last-move');
      $('#board .square-' + lastMoveSquares.to).addClass('highlight-last-move');
    }

    if (premove) {
      $('#board .square-' + premove.from).addClass('highlight-premove');
      $('#board .square-' + premove.to).addClass('highlight-premove');
    }

    if (premoveSelectedSquare && window.Premove) {
      $('#board .square-' + premoveSelectedSquare).addClass('highlight-premove-select');
      if (gameSettings.highlightMoves) {
        Premove.getPremoveTargets(chess, premoveSelectedSquare, activeColor()).forEach(function (sq) {
          var dot = document.createElement('div');
          dot.className = 'dot-hint dot-hint-premove';
          $('#board .square-' + sq)
            .addClass('highlight-premove')
            .append(dot);
        });
      }
      return;
    }

    if (selectedSquare) {
      var legalTargets = chess.moves({ square: selectedSquare, verbose: true });
      if (!legalTargets.length) {
        selectedSquare = null;
        return;
      }
      $('#board .square-' + selectedSquare).addClass('highlight-selected');
      if (gameSettings.highlightMoves) {
        legalTargets.forEach(function (m) {
          var dot = document.createElement('div');
          dot.className = 'dot-hint';
          $('#board .square-' + m.to)
            .addClass('highlight-move')
            .append(dot);
        });
      }
    }
  }

  function clearHighlights() {
    selectedSquare = null;
    premoveSelectedSquare = null;
    renderBoardHighlights();
  }

  function selectSquare(sq) {
    premoveSelectedSquare = null;
    var legalTargets = chess.moves({ square: sq, verbose: true });
    if (!legalTargets.length) {
      selectedSquare = null;
      renderBoardHighlights();
      return;
    }
    selectedSquare = sq;
    renderBoardHighlights();
  }

  function selectPremoveSquare(sq) {
    selectedSquare = null;
    var piece = chess.get(sq);
    if (!piece || piece.color !== activeColor() || !window.Premove) {
      premoveSelectedSquare = null;
      renderBoardHighlights();
      return;
    }
    var targets = Premove.getPremoveTargets(chess, sq, activeColor());
    if (!targets.length) {
      premoveSelectedSquare = null;
      renderBoardHighlights();
      return;
    }
    premoveSelectedSquare = sq;
    renderBoardHighlights();
  }

  function setPremove(from, to, promo) {
    premove = { from: from, to: to, promotion: promo || null };
    premoveSelectedSquare = null;
    selectedSquare = null;
    renderBoardHighlights();
    if (isWaitingForBot()) {
      setStatus('Bot is thinking... (Premove ' + from + '-' + to + ', right-click to cancel)');
    }
  }

  function clearPremove() {
    var hadPremove = Boolean(premove || premoveSelectedSquare);
    premove = null;
    premoveSelectedSquare = null;
    renderBoardHighlights();
    if (hadPremove && isWaitingForBot()) {
      setStatus('Bot is thinking...');
    }
  }

  // ── Animation Synchronizer ────────────────────────────────
  function finishBoardAnimation() {
    if (pendingAnimFallbackTimer) {
      clearTimeout(pendingAnimFallbackTimer);
      pendingAnimFallbackTimer = null;
    }
    boardAnimating = false;
    renderBoardHighlights();
    var cb = pendingMoveEndCallback;
    pendingMoveEndCallback = null;
    if (pendingResize) {
      pendingResize = false;
      resizeBoard();
    }
    if (typeof cb === 'function') {
      cb();
    }
  }

  function animateBoardTo(fen, useAnimation, onDone) {
    if (pendingAnimFallbackTimer) {
      clearTimeout(pendingAnimFallbackTimer);
      pendingAnimFallbackTimer = null;
    }
    pendingMoveEndCallback = onDone || null;

    if (!useAnimation || MOVE_SPEED === 0) {
      boardAnimating = false;
      board.position(fen, false);
      renderBoardHighlights();
      finishBoardAnimation();
      return;
    }

    boardAnimating = true;
    board.position(fen, true);
    pendingAnimFallbackTimer = setTimeout(finishBoardAnimation, MOVE_SPEED + 80);
  }

  // ── Promotion picker ──────────────────────────────────────
  function isPromoMove(from, to) {
    return chess.moves({ square: from, verbose: true }).some(function (m) {
      return m.to === to && m.flags.indexOf('p') !== -1;
    });
  }

  function pickPromotion(color) {
    return new Promise(function (resolve) {
      var defs = [
        { code: 'q', label: 'Queen' },
        { code: 'r', label: 'Rook' },
        { code: 'b', label: 'Bishop' },
        { code: 'n', label: 'Knight' },
      ];
      var c = (color === 'w') ? 'w' : 'b';
      var container = document.getElementById('promo-pieces');
      container.textContent = '';

      defs.forEach(function (d) {
        var key = c + d.code.toUpperCase();
        var item = document.createElement('div');
        item.className = 'promo-item';

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'promo-piece';
        btn.setAttribute('aria-label', 'Promote to ' + d.label);

        var img = document.createElement('img');
        img.src = pieceTheme(key);
        img.alt = d.label;
        btn.appendChild(img);

        btn.addEventListener('click', function () {
          document.getElementById('promo-modal').style.display = 'none';
          resolve(d.code);
        }, { once: true });

        var label = document.createElement('span');
        label.className = 'promo-label';
        label.textContent = d.label;

        item.appendChild(btn);
        item.appendChild(label);
        container.appendChild(item);
      });

      document.getElementById('promo-modal').style.display = 'flex';
    });
  }

  // ── Core move executor ────────────────────────────────────
  function afterPlayerMoveRendered(move, fenBeforePlayerMove) {
    if (MODE === 'bot' && chatController && !chess.game_over()) {
      var pLine = chatController.reactToPlayerMove(chess, move, { playerColor: MY_COLOR[0] });
      if (pLine) addChat(pLine);
    }

    checkGameOver();

    if (!chess.game_over()) {
      if (MODE === 'bot') {
        botThinking = true;
        lastPlayerTurnMeta = { fenBefore: fenBeforePlayerMove, playerColor: move.color };
        setStatus(
          premove
            ? 'Bot is thinking... (Premove ' + premove.from + '-' + premove.to + ', right-click to cancel)'
            : 'Bot is thinking...'
        );
        var nextFen = chess.fen();
        setTimeout(function () { fetchBotMove(nextFen); }, 40);
      } else {
        ppTurn = (ppTurn === 'white') ? 'black' : 'white';
        setStatus(ppTurn.charAt(0).toUpperCase() + ppTurn.slice(1) + "'s turn");
      }
    }
  }

  function doMove(from, to, promo, opts) {
    var fromDrag = Boolean(opts && opts.fromDrag);

    if (promo === undefined && isPromoMove(from, to)) {
      var movingColor = chess.get(from).color;
      pickPromotion(movingColor).then(function (chosen) {
        doMove(from, to, chosen, { fromDrag: false });
      });
      return true;
    }

    cancelGreetingTimer();
    var fenBeforePlayerMove = chess.fen();
    var move = chess.move({ from: from, to: to, promotion: promo || 'q' });
    if (!move) return false;

    lastMoveSquares = { from: move.from, to: move.to };
    selectedSquare = null;
    premoveSelectedSquare = null;
    appendMove(move.san);

    if (fromDrag) {
      // Drop snapback/snap is handled natively by chessboard.js + onSnapEnd.
      // Sync board for special moves in onSnapEnd without launching a competing animation.
      afterPlayerMoveRendered(move, fenBeforePlayerMove);
    } else {
      animateBoardTo(chess.fen(), true, function () {
        afterPlayerMoveRendered(move, fenBeforePlayerMove);
      });
    }
    return true;
  }

  // ── Board init ────────────────────────────────────────────
  var board = Chessboard('board', {
    draggable:     true,
    position:      'start',
    orientation:   MODE === 'bot' ? MY_COLOR : 'white',
    pieceTheme:    pieceTheme,
    moveSpeed:     MOVE_SPEED,
    snapbackSpeed: SNAPBACK_SPEED,
    snapSpeed:     SNAP_SPEED,
    appearSpeed:   APPEAR_SPEED,
    trashSpeed:    TRASH_SPEED,

    onDragStart: function (source, piece) {
      if (!enableDragMove) return false;
      if (gameEnded || chess.game_over()) return false;
      if (piece[0] !== activeColor()) return false;

      if (canMove()) {
        isDragging = true;
        selectSquare(source);
        return true;
      }

      if (isWaitingForBot()) {
        isDragging = true;
        premove = null;
        selectPremoveSquare(source);
        return true;
      }

      return false;
    },

    onDrop: function (source, target) {
      if (isWaitingForBot()) {
        isDragging = false;
        if (source === target) {
          if (enableClickToMove) {
            if (prevSelectedBeforePointerDown === source) {
              clearPremove();
            } else {
              selectPremoveSquare(source);
            }
          } else {
            clearPremove();
          }
          return 'snapback';
        }

        if (window.Premove && Premove.isValidPremoveMove(chess, source, target, activeColor())) {
          if (Premove.isPremovePromotion(chess, source, target, activeColor())) {
            premoveSelectedSquare = null;
            renderBoardHighlights();
            pickPromotion(activeColor()).then(function (chosen) {
              if (isWaitingForBot()) {
                setPremove(source, target, chosen);
              } else if (canMove()) {
                doMove(source, target, chosen, { fromDrag: false });
              }
            });
          } else {
            setPremove(source, target, null);
          }
        } else {
          clearPremove();
        }
        return 'snapback';
      }

      if (source === target) {
        isDragging = false;
        if (enableClickToMove) {
          if (prevSelectedBeforePointerDown === source) {
            clearHighlights();
          } else {
            selectSquare(source);
          }
        } else {
          clearHighlights();
        }
        return 'snapback';
      }

      if (!canMove()) {
        isDragging = false;
        clearHighlights();
        return 'snapback';
      }

      if (isPromoMove(source, target)) {
        isDragging = false;
        clearHighlights();
        var movingColor = chess.get(source).color;
        pickPromotion(movingColor).then(function (chosen) {
          var ok = doMove(source, target, chosen, { fromDrag: false });
          if (!ok) {
            board.position(chess.fen(), false);
            renderBoardHighlights();
          }
        });
        return 'snapback';
      }

      var ok = doMove(source, target, undefined, { fromDrag: true });
      isDragging = false;
      if (!ok) {
        clearHighlights();
        return 'snapback';
      }
    },

    onSnapEnd: function () {
      isDragging = false;
      board.position(chess.fen(), false);
      renderBoardHighlights();
    },

    onSnapbackEnd: function () {
      isDragging = false;
      renderBoardHighlights();
    },

    onMoveEnd: function () {
      if (boardAnimating) {
        finishBoardAnimation();
      } else {
        renderBoardHighlights();
      }
    },
  });

  function resizeBoard() {
    if (boardAnimating || isDragging) {
      pendingResize = true;
      return;
    }
    board.resize();
    renderBoardHighlights();
  }
  resizeBoard();
  window.addEventListener('resize', resizeBoard);

  // ── Browser Stockfish Engine ──────────────────────────────
  var retryBotBtn = document.getElementById('btn-retry-bot');
  retryBotBtn.addEventListener('click', function () {
    if (gameEnded || chess.game_over() || botThinking) return;
    retryBotBtn.style.display = 'none';
    botThinking = true;
    setStatus('Bot is thinking...');
    fetchBotMove(chess.fen());
  });

  function fetchBotMove(fen) {
    retryBotBtn.style.display = 'none';
    if (!engineClient || !botConfig) {
      botThinking = false;
      setStatus('Engine error: missing bot configuration.');
      return;
    }

    var expectedFen = fen;
    var turnBeforeBot = chess.turn();
    var legalMovesUci = chess.moves({ verbose: true }).map(function (m) {
      return m.from + m.to + (m.promotion || '');
    });

    var beforePromise = Promise.resolve(lastEvalWhite);
    if (!lastEvalWhite && lastPlayerTurnMeta.fenBefore) {
      beforePromise = engineClient.evaluatePosition(lastPlayerTurnMeta.fenBefore, { depth: 6, movetime: 80 })
        .then(function (r) {
          var prevTurn = lastPlayerTurnMeta.fenBefore.split(' ')[1];
          return GameReview.toWhiteScore(r.rawScore, prevTurn, false);
        });
    }

    var scoreBeforePlayerWhite = null;

    beforePromise
      .then(function (beforeScore) {
        scoreBeforePlayerWhite = beforeScore;
        return engineClient.getBotMove(expectedFen, botConfig, legalMovesUci);
      })
      .then(function (botRes) {
        if (gameEnded || chess.fen() !== expectedFen) return null;
        if (botRes.rawScore) {
          return { botRes: botRes, rawAfterPlayer: botRes.rawScore };
        }
        return engineClient.evaluatePosition(expectedFen, { depth: 6, movetime: 80 })
          .then(function (evalRes) {
            return { botRes: botRes, rawAfterPlayer: evalRes.rawScore };
          });
      })
      .then(function (bundle) {
        botThinking = false;
        if (!bundle || gameEnded || chess.fen() !== expectedFen) return;

        var uci = bundle.botRes.move;
        var scoreAfterPlayerWhite = GameReview.toWhiteScore(
          bundle.rawAfterPlayer,
          turnBeforeBot,
          chess.in_checkmate()
        );

        var move = chess.move({
          from:      uci.slice(0, 2),
          to:        uci.slice(2, 4),
          promotion: uci.length === 5 ? uci[4] : undefined,
        });
        if (!move) {
          setStatus('Engine returned an illegal move.');
          retryBotBtn.style.display = 'inline-block';
          return;
        }

        lastMoveSquares = { from: move.from, to: move.to };
        appendMove(move.san);

        animateBoardTo(chess.fen(), true, function () {
          if (gameEnded) return;

          if (chatController) {
            var line = chatController.reactToBotMove(chess, move, {
              inCheckAfterBotMove: chess.in_check(),
              playerScoreBeforeWhite: scoreBeforePlayerWhite,
              playerScoreAfterWhite: scoreAfterPlayerWhite,
              playerColor: lastPlayerTurnMeta.playerColor,
            });
            if (line) addChat(line);
          }

          checkGameOver();
          if (gameEnded || chess.game_over()) {
            premove = null;
            premoveSelectedSquare = null;
            renderBoardHighlights();
            return;
          }

          // Execute queued premove if it remains strictly legal after the bot moved
          if (premove && window.Premove) {
            var queued = premove;
            premove = null;
            premoveSelectedSquare = null;
            renderBoardHighlights();
            var legalPremove = Premove.findMatchingLegalMove(chess, queued);
            if (legalPremove) {
              doMove(legalPremove.from, legalPremove.to, legalPremove.promotion, { fromDrag: false });
              return;
            }
          }

          setStatus('Your turn');
          lastEvalWhite = null;
          var fenAfterBot = chess.fen();
          var turnAfterBot = chess.turn();
          engineClient.evaluatePosition(fenAfterBot, { depth: 6, movetime: 80 })
            .then(function (evalRes) {
              if (!gameEnded && chess.fen() === fenAfterBot) {
                lastEvalWhite = GameReview.toWhiteScore(evalRes.rawScore, turnAfterBot, chess.in_checkmate());
              }
            })
            .catch(function (err) {
              console.warn('Background position eval failed:', err);
            });
        });
      })
      .catch(function (err) {
        botThinking = false;
        if (!gameEnded) {
          setStatus('Engine error: ' + (err && err.message ? err.message : 'Failed to compute move'));
          retryBotBtn.style.display = 'inline-block';
        }
      });
  }

  // ── UI helpers ────────────────────────────────────────────
  function appendMove(san) {
    var li = document.createElement('li');
    li.textContent = san;
    moveList.appendChild(li);
    moveList.scrollTop = moveList.scrollHeight;
  }

  function addChat(text) {
    var strip = document.getElementById('chat-strip');
    var msg   = document.createElement('div');
    msg.className   = 'chat-msg';
    msg.textContent = text;
    strip.appendChild(msg);
    strip.scrollTop = strip.scrollHeight;
  }

  function setStatus(msg) {
    document.getElementById('board-status').textContent = msg;
  }

  function checkGameOver() {
    if (!chess.game_over()) return;
    gameEnded = true;
    cancelGreetingTimer();
    premove = null;
    premoveSelectedSquare = null;
    renderBoardHighlights();

    var title, body, result, botWon;
    if (chess.in_checkmate()) {
      var winner = chess.turn() === 'w' ? 'Black' : 'White';
      title  = 'Checkmate — ' + winner + ' wins!';
      body   = 'The king has fallen.';
      result = chess.turn() === 'w' ? '0-1' : '1-0';
      botWon = (winner.toLowerCase() !== MY_COLOR);
    } else if (chess.in_draw()) {
      title  = 'Draw';
      body   = chess.in_stalemate()          ? 'Stalemate.'
             : chess.insufficient_material() ? 'Insufficient material.'
             :                                 'Draw by repetition.';
      result = '1/2-1/2';
      botWon = false;
    }
    if (title) {
      setStatus(title);
      if (MODE === 'bot') {
        showEndDialogue(botWon);
        endModalTimer = setTimeout(function () { showModal(title, body, result); }, 1400);
      } else {
        showModal(title, body, result);
      }
    }
  }

  function showModal(title, body, result) {
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').textContent  = body;
    var saveBtn = document.getElementById('modal-save');
    var statusEl = document.getElementById('modal-save-status');
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save Game';

    if (!navigator.onLine) {
      statusEl.style.display = 'block';
      statusEl.textContent = 'You are offline. Save Game stores this game locally (unrated) for upload when online and logged in.';
    } else if (!sessionState.authenticated) {
      statusEl.style.display = 'block';
      setStatusWithLoginLink(statusEl, 'Guests cannot save online. ', 'Log in', ' to save games to your history.');
    } else {
      statusEl.style.display = 'none';
      statusEl.textContent = '';
    }

    document.getElementById('modal').style.display = 'flex';
    saveBtn.onclick = function () { saveGame(result); };
  }

  function saveGame(result) {
    var saveBtn = document.getElementById('modal-save');
    var statusEl = document.getElementById('modal-save-status');
    var pgn = chess.pgn();
    if (!pgn) {
      pgn = '[Result "' + result + '"]\n\n' + result;
    }
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    PwaSync.saveGameOrQueue({
      pgn: pgn,
      result: result,
      mode: MODE,
      bot_name: BOT_ID,
      player_color: MY_COLOR,
      client_uuid: currentGameUuid,
      played_offline: playedOffline,
    }).then(function (res) {
      statusEl.style.display = 'block';
      if (res.savedOffline) {
        saveBtn.textContent = 'Saved Offline';
        statusEl.textContent = res.requiresLogin
          ? 'Saved offline on this device (unrated). Log in while online to upload it.'
          : 'Saved offline (unrated). Will upload automatically when online and logged in.';
        updatePendingBanner();
        return;
      }
      if (res.requiresLogin) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Game';
        setStatusWithLoginLink(statusEl, 'Login required to save games. ', 'Login', '');
        return;
      }
      if (res.error) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Game';
        statusEl.textContent = res.error;
        return;
      }
      saveBtn.textContent = 'Saved';
      if (typeof res.new_rating === 'number') {
        var sign = res.change >= 0 ? '+' : '';
        statusEl.textContent = 'Game saved. Rating: ' + res.new_rating + ' (' + sign + res.change + ')';
      } else if (res.rated === false && MODE === 'bot') {
        statusEl.textContent = 'Game saved (unrated offline game).';
      } else {
        statusEl.textContent = 'Game saved.';
      }
    }).catch(function () {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save Game';
      statusEl.style.display = 'block';
      statusEl.textContent = 'Could not save game.';
    });
  }

  document.getElementById('btn-resign').addEventListener('click', function () {
    if (gameEnded || chess.game_over()) return;
    gameEnded = true;
    botThinking = false;
    cancelGreetingTimer();
    premove = null;
    clearHighlights();
    if (MODE === 'pass_and_play') {
      var turnColor = chess.turn();
      var loser  = (turnColor === 'w') ? 'White' : 'Black';
      var winner = (turnColor === 'w') ? 'Black' : 'White';
      var result = (turnColor === 'w') ? '0-1' : '1-0';
      setStatus(loser + ' resigned. ' + winner + ' wins.');
      showModal(loser + ' resigned.', winner + ' wins!', result);
    } else {
      setStatus('You resigned.');
      showEndDialogue(true);
      showModal('You resigned.', 'Better luck next time.',
                MY_COLOR === 'white' ? '0-1' : '1-0');
    }
  });

  document.getElementById('btn-new').addEventListener('click', function () {
    window.location.reload();
  });
  document.getElementById('modal-new-game').addEventListener('click', function () {
    window.location.reload();
  });

  // ── Settings ──────────────────────────────────────────────
  var gameSettings = {
    boardTheme: localStorage.getItem('chess_board_theme') || 'classic',
    movementStyle: localStorage.getItem('chess_movement_style') || 'both',
    highlightMoves: localStorage.getItem('chess_highlight_moves') !== 'false',
    flipBoard: localStorage.getItem('chess_flip_board') === 'true',
    soundEnabled: localStorage.getItem('chess_sound_enabled') !== 'false',
  };

  var enableClickToMove = true;
  var enableDragMove = true;

  function updateMovementStyle() {
    var style = gameSettings.movementStyle;
    enableDragMove = (style === 'drag' || style === 'both');
    enableClickToMove = (style === 'click' || style === 'both');
    var boardEl = document.getElementById('board');
    if (boardEl) {
      boardEl.classList.toggle('board-drag-enabled', enableDragMove);
    }
  }

  function applyBoardTheme() {
    var boardEl = document.getElementById('board');
    if (boardEl) boardEl.setAttribute('data-board-theme', gameSettings.boardTheme);
  }

  function loadSettings() {
    document.getElementById('board-theme').value = gameSettings.boardTheme;
    document.getElementById('movement-style').value = gameSettings.movementStyle;
    document.getElementById('highlight-moves').checked = gameSettings.highlightMoves;
    document.getElementById('flip-board').checked = gameSettings.flipBoard;
    document.getElementById('sound-enabled').checked = gameSettings.soundEnabled;
  }

  function saveSettings() {
    gameSettings.boardTheme = document.getElementById('board-theme').value;
    gameSettings.movementStyle = document.getElementById('movement-style').value;
    gameSettings.highlightMoves = document.getElementById('highlight-moves').checked;
    gameSettings.flipBoard = document.getElementById('flip-board').checked;
    gameSettings.soundEnabled = document.getElementById('sound-enabled').checked;

    localStorage.setItem('chess_board_theme', gameSettings.boardTheme);
    localStorage.setItem('chess_movement_style', gameSettings.movementStyle);
    localStorage.setItem('chess_highlight_moves', gameSettings.highlightMoves);
    localStorage.setItem('chess_flip_board', gameSettings.flipBoard);
    localStorage.setItem('chess_sound_enabled', gameSettings.soundEnabled);

    updateMovementStyle();
    applyBoardFlip();
    applyBoardTheme();
  }

  function applyBoardFlip() {
    try {
      var orientation = gameSettings.flipBoard
        ? (MODE === 'bot' ? (MY_COLOR === 'white' ? 'black' : 'white') : 'black')
        : (MODE === 'bot' ? MY_COLOR : 'white');
      if (board && board.orientation) {
        board.orientation(orientation);
        renderBoardHighlights();
      }
    } catch (e) {
      console.warn('Could not flip board:', e);
    }
  }

  document.getElementById('btn-settings').addEventListener('click', function () {
    loadSettings();
    document.getElementById('settings-modal').style.display = 'flex';
  });
  document.getElementById('settings-close').addEventListener('click', function () {
    saveSettings();
    document.getElementById('settings-modal').style.display = 'none';
  });
  document.getElementById('settings-modal').addEventListener('click', function (e) {
    if (e.target === this) {
      saveSettings();
      this.style.display = 'none';
    }
  });
  document.getElementById('movement-style').addEventListener('change', function () {
    gameSettings.movementStyle = this.value;
    updateMovementStyle();
  });
  document.getElementById('highlight-moves').addEventListener('change', function () {
    gameSettings.highlightMoves = this.checked;
    renderBoardHighlights();
  });
  document.getElementById('flip-board').addEventListener('change', function () {
    gameSettings.flipBoard = this.checked;
    applyBoardFlip();
  });
  document.getElementById('board-theme').addEventListener('change', function () {
    gameSettings.boardTheme = this.value;
    applyBoardTheme();
  });

  updateMovementStyle();
  applyBoardTheme();
  if (gameSettings.flipBoard) applyBoardFlip();

  // ── Touch-safe Click-to-Move & Click-to-Premove ───────────
  (function setupTouchAndClickToMove() {
    var boardEl = document.getElementById('board');
    var startX, startY;

    boardEl.addEventListener('contextmenu', function (e) {
      if (premove || premoveSelectedSquare || selectedSquare) {
        e.preventDefault();
        premove = null;
        clearHighlights();
        if (isWaitingForBot()) {
          setStatus('Bot is thinking...');
        }
      }
    });

    boardEl.addEventListener('touchend', function () {
      ignoreMouseUntil = Date.now() + 600;
    }, true);
    boardEl.addEventListener('mousedown', function (e) {
      if (Date.now() < ignoreMouseUntil) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }, true);
    boardEl.addEventListener('mouseup', function (e) {
      if (Date.now() < ignoreMouseUntil) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }, true);

    boardEl.addEventListener('pointerdown', function (e) {
      startX = e.clientX;
      startY = e.clientY;
      prevSelectedBeforePointerDown = isWaitingForBot() ? premoveSelectedSquare : selectedSquare;
    });

    boardEl.addEventListener('pointerup', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (!enableClickToMove || isDragging) return;

      var dx = e.clientX - startX;
      var dy = e.clientY - startY;
      if (Math.sqrt(dx * dx + dy * dy) > 8) return;

      var boardRect = boardEl.getBoundingClientRect();
      var x = e.clientX - boardRect.left;
      var y = e.clientY - boardRect.top;
      var sq = pixelToSquare(x, y, boardRect.width, boardRect.height);
      if (!sq) return;

      var clickedPiece = chess.get(sq);

      if (isWaitingForBot()) {
        if (premoveSelectedSquare !== null) {
          if (sq === premoveSelectedSquare) {
            clearPremove();
            return;
          }
          if (window.Premove && Premove.isValidPremoveMove(chess, premoveSelectedSquare, sq, activeColor())) {
            var pFrom = premoveSelectedSquare;
            if (Premove.isPremovePromotion(chess, pFrom, sq, activeColor())) {
              premoveSelectedSquare = null;
              renderBoardHighlights();
              pickPromotion(activeColor()).then(function (chosen) {
                if (isWaitingForBot()) {
                  setPremove(pFrom, sq, chosen);
                } else if (canMove()) {
                  doMove(pFrom, sq, chosen, { fromDrag: false });
                }
              });
            } else {
              setPremove(pFrom, sq, null);
            }
            return;
          }
          if (clickedPiece && clickedPiece.color === activeColor()) {
            premove = null;
            selectPremoveSquare(sq);
            return;
          }
          clearPremove();
          return;
        }

        if (premove) {
          var prevPremoveFrom = premove.from;
          clearPremove();
          if (clickedPiece && clickedPiece.color === activeColor() && sq !== prevPremoveFrom) {
            selectPremoveSquare(sq);
          }
          return;
        }

        if (clickedPiece && clickedPiece.color === activeColor()) {
          selectPremoveSquare(sq);
        }
        return;
      }

      if (!canMove()) return;

      if (selectedSquare !== null) {
        if (sq === selectedSquare) { clearHighlights(); return; }

        if (clickedPiece && clickedPiece.color === activeColor()) {
          selectSquare(sq);
          return;
        }

        var legal = chess.moves({ square: selectedSquare, verbose: true })
                        .some(function (m) { return m.to === sq; });
        var from = selectedSquare;
        clearHighlights();
        if (legal) doMove(from, sq, undefined, { fromDrag: false });
        return;
      }

      if (!clickedPiece || clickedPiece.color !== activeColor()) return;
      selectSquare(sq);
    });

    function pixelToSquare(x, y, boardW, boardH) {
      var squareW = boardW / 8;
      var squareH = boardH / 8;
      var col = Math.floor(x / squareW);
      var row = Math.floor(y / squareH);
      if (col < 0 || col > 7 || row < 0 || row > 7) return null;

      var files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
      var isFlipped = gameSettings.flipBoard
        ? !(MODE === 'bot' && MY_COLOR === 'black')
        : (MODE === 'bot' && MY_COLOR === 'black');
      var file = isFlipped ? files[7 - col] : files[col];
      var rank = isFlipped ? (row + 1) : (8 - row);
      return file + rank;
    }
  })();

  // ── Init ──────────────────────────────────────────────────
  window.addEventListener('beforeunload', function () {
    cancelGreetingTimer();
    if (endModalTimer) clearTimeout(endModalTimer);
    if (pendingAnimFallbackTimer) clearTimeout(pendingAnimFallbackTimer);
    if (engineClient) engineClient.terminate();
  });

  updateSessionUi().then(function () {
    updatePendingBanner();
  });

  if (MODE === 'bot') {
    if (!botConfig) {
      setStatus('Unknown bot selected. Choose an opponent to start.');
      renderModePicker();
      document.getElementById('mode-modal').style.display = 'flex';
    } else {
      document.getElementById('bot-avatar').textContent    = botConfig.name.charAt(0);
      document.getElementById('bot-name').textContent      = botConfig.name;
      document.getElementById('bot-elo-label').textContent = ChessBots.formatApproxElo(botConfig);
      loadBotDialogue();
      engineClient.newGame().then(function () {
        if (MY_COLOR === 'black' && !gameEnded) {
          botThinking = true;
          setStatus('Bot is thinking...');
          fetchBotMove(chess.fen());
        } else if (!gameEnded) {
          setStatus('Your turn');
        }
      }).catch(function (err) {
        botThinking = false;
        setStatus('Engine error: ' + (err && err.message ? err.message : 'Could not start Stockfish'));
        if (MY_COLOR === 'black') {
          retryBotBtn.style.display = 'inline-block';
        }
      });
    }
  } else {
    setStatus("White's turn");
  }
})();
