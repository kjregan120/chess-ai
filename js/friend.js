/*
 * Play a friend online. One player creates a game and reads out its 5-digit
 * code; the other types it in. The moves travel through a small relay
 * (zerosparse.com); both browsers check the rules with chess.js.
 *
 * Added for Zero Sparse. Uses board, $board, game and squareClass from main.js.
 */
var friend = (function () {
  var LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var API = (LOCAL ? 'http://127.0.0.1:8099' : 'https://api.zerosparse.com') + '/api/rooms/';
  var SAVE = 'zs-chess-room'; // this tab's seat, so a reload comes back to the game
  var TITLE = document.title;
  var PIECES = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' };

  var seat = null; // {code, token}
  var state = null; // the relay's last answer
  var moves = []; // moves on our board, like "e2e4" or "e7e8q"
  var sending = false;
  var offline = false;
  var broken = false;
  var screen = 'start'; // start | join | room
  var note = '';
  var choice = null; // a pawn waiting for its new piece: {from, to}
  var sureTimer = null;
  var settled = 0; // when the friend's move has finished sliding
  var $panel = $('#friendPanel');

  /* ── Relay ─────────────────────────────────────────────────────────── */

  function call(path, body, keepalive) {
    // A request that hangs (a phone changing networks) must not block the game.
    var stop = new AbortController();
    var timer = setTimeout(function () { stop.abort(); }, 28000);
    return fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
      keepalive: !!keepalive,
      signal: stop.signal,
    }).then(function (res) {
      return res.json().then(function (data) {
        if (res.ok) return data;
        var err = new Error(data.message || 'Something went wrong. Please try again.');
        err.status = res.status;
        throw err;
      });
    }).finally(function () { clearTimeout(timer); });
  }

  function withSeat(extra) {
    return $.extend({ code: seat.code, token: seat.token, game: state ? state.game : 0 }, extra);
  }

  function pause(ms) {
    return new Promise(function (done) { setTimeout(done, ms); });
  }

  // Keeps asking for news until this seat is given up. The relay holds each
  // question open until something happens, so moves arrive right away.
  async function listen(mySeat) {
    var wait = 1000;
    while (seat === mySeat) {
      try {
        var data = await call('poll', withSeat({ rev: state ? state.rev : 0 }));
        if (seat !== mySeat) return;
        offline = false;
        wait = 1000;
        take(data.state);
      } catch (err) {
        if (seat !== mySeat) return;
        if (err.status === 404) {
          quit('That game has ended.');
          return;
        }
        offline = true;
        draw();
        await pause(wait);
        wait = Math.min(wait * 2, 10000);
      }
    }
  }

  async function send(n, move) {
    var mySeat = seat;
    var body = withSeat({ n: n, move: move });
    sending = true;
    while (seat === mySeat) {
      try {
        var data = await call('move', body); // safe to repeat
        if (seat !== mySeat) return;
        sending = false;
        offline = false;
        take(data.state);
        return;
      } catch (err) {
        if (seat !== mySeat) return;
        if (err.status >= 400 && err.status < 500 && err.status !== 429) {
          // Refused (the friend resigned first, say): go back to the relay's board.
          sending = false;
          if (state) showMoves(state.moves);
          draw();
          return;
        }
        offline = true;
        draw();
        await pause(1500);
      }
    }
    sending = false;
  }

  /* ── Board ─────────────────────────────────────────────────────────── */

  function take(next) {
    // Answers can arrive out of order.
    if (state && next.rev < state.rev) return;
    var newGame = !state || next.game !== state.game;
    state = next;
    if (newGame) {
      moves = [];
      choice = null;
      game.reset();
      clearMarks();
      board.orientation(state.color === 'w' ? 'white' : 'black');
      board.position(game.fen(), false);
    }
    // While our own move is on its way, an answer may not know about it yet.
    if (!(sending && !newGame && state.moves.length < moves.length)) showMoves(state.moves);
    draw();
  }

  function showMoves(list) {
    var same = list.length >= moves.length && moves.every(function (m, i) { return m === list[i]; });
    if (same && list.length === moves.length) return;
    if (!same) {
      game.reset();
      moves = [];
    }
    for (var i = moves.length; i < list.length; i++) {
      if (!play(list[i])) {
        broken = true;
        break;
      }
    }
    choice = null;
    // The board redraws its pieces when the slide ends (0.2 s). A piece held at
    // that moment would vanish and, on touch screens, leave the drag stuck.
    settled = Date.now() + 300;
    board.position(game.fen());
    markLast();
  }

  function play(m) {
    if (!game.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] })) return false;
    moves.push(m);
    return true;
  }

  function clearMarks() {
    $board.find('.' + squareClass).removeClass('highlight-white highlight-black highlight-hint');
  }

  function markLast() {
    clearMarks();
    if (!moves.length) return;
    var m = moves[moves.length - 1];
    var mark = moves.length % 2 ? 'highlight-white' : 'highlight-black';
    $board.find('.square-' + m.slice(0, 2) + ', .square-' + m.slice(2, 4)).addClass(mark);
  }

  function over() {
    return broken || !!state.resigned || game.game_over();
  }

  function myTurn() {
    return !!state && state.joined && !sending && !over() && !state.friendLeft && game.turn() === state.color;
  }

  function myMove(m) {
    var n = moves.length;
    if (!play(m)) return false;
    markLast();
    send(n, m);
    draw();
    return true;
  }

  function drop(from, to) {
    if (!myTurn()) return 'snapback';
    var legal = game.moves({ square: from, verbose: true }).filter(function (m) { return m.to === to; });
    if (!legal.length) return 'snapback';
    if (legal[0].promotion) {
      choice = { from: from, to: to };
      draw();
      return 'snapback';
    }
    choice = null;
    return myMove(from + to) ? undefined : 'snapback';
  }

  /* ── Starting and stopping ─────────────────────────────────────────── */

  function sit(data) {
    reset(); // stops Computer vs. Computer
    seat = { code: data.state.code, token: data.token };
    state = null;
    broken = offline = sending = false;
    note = '';
    screen = 'room';
    try { sessionStorage.setItem(SAVE, JSON.stringify(seat)); } catch (e) { /* private mode */ }
    document.body.classList.add('friend-mode');
    if (data.state.color) take(data.state);
    else draw();
    listen(seat);
  }

  function quit(message) {
    seat = state = choice = null;
    moves = [];
    sending = false;
    screen = 'start';
    note = message || '';
    try { sessionStorage.removeItem(SAVE); } catch (e) { /* private mode */ }
    document.body.classList.remove('friend-mode');
    reset();
    clearMarks();
    board.orientation('white');
    checkStatus('white');
    draw();
  }

  function ask(path, body, $btn) {
    $btn.prop('disabled', true);
    call(path, body).then(sit, function (err) {
      note = err.status ? err.message : 'Could not reach the game server. Please check your connection.';
      draw();
    });
  }

  function act(what) {
    var mySeat = seat;
    call('act', withSeat({ do: what })).then(function (data) {
      if (seat === mySeat) take(data.state);
    }, function () {
      if (seat !== mySeat) return;
      offline = true;
      draw();
    });
  }

  /* ── Panel ─────────────────────────────────────────────────────────── */

  function result() {
    var mine = state.color;
    if (broken) return 'Something went wrong in this game.';
    if (state.resigned) return state.resigned === mine ? 'You resigned. Your friend wins.' : 'Your friend resigned. You win!';
    if (game.in_checkmate()) return game.turn() === mine ? 'Checkmate. Your friend wins.' : 'Checkmate. You win!';
    if (game.in_stalemate()) return 'A draw: stalemate.';
    if (game.in_threefold_repetition()) return 'A draw: the same position came up three times.';
    if (game.insufficient_material()) return 'A draw: not enough pieces left to win.';
    return 'A draw: 50 moves without a capture or a pawn move.';
  }

  function button(act, text, kind) {
    return '<button type="button" class="btn btn-' + (kind || 'primary') + ' m-1" data-friend="' + act + '">' + text + '</button>';
  }

  function roomHTML() {
    if (!state) return '<p>Getting back to your game…</p>' + button('leave', 'Leave', 'outline-secondary');
    if (!state.joined) {
      return '<p class="mb-1">Read this code to your friend:</p>' +
        '<p class="friend-code" id="friendCode">' + state.code + '</p>' +
        '<p>They open this page, choose <b>Join game</b> and type it in.<br>Waiting for them…</p>' +
        button('leave', 'Cancel', 'outline-secondary');
    }
    var you = '<p class="mb-1">You’re playing <b>' + (state.color === 'w' ? 'White' : 'Black') + '</b>.</p>';
    if (state.friendLeft) {
      return you + '<p class="friend-turn">' + (over() ? result() + ' ' : '') + 'Your friend left the game.</p>' + button('leave', 'Done');
    }
    if (over()) {
      return you + '<p class="friend-turn">' + result() + '</p>' +
        (state.rematch.friend ? '<p>Your friend wants a rematch.</p>' : '') +
        (state.rematch.you ? '<p>Waiting for your friend to agree to a rematch…</p>' : button('rematch', 'Rematch', 'success')) +
        button('leave', 'Leave', 'outline-secondary');
    }
    if (choice) {
      return you + '<p class="friend-turn">Turn your pawn into a:</p>' + Object.keys(PIECES).map(function (p) {
        return button('piece-' + p, PIECES[p]);
      }).join('');
    }
    var mine = game.turn() === state.color;
    return you + '<p class="friend-turn">' + (mine ? 'Your turn.' : 'Your friend’s turn.') +
      (game.in_check() ? (mine ? ' You’re in check!' : ' Check!') : '') + '</p>' +
      button('resign', 'Resign', 'outline-danger');
  }

  function draw() {
    var html = '<h2>Play a friend</h2>';
    if (screen === 'room') html += roomHTML();
    else if (screen === 'join') {
      html += '<form id="friendForm"><label for="friendInput">Your friend’s 5-digit code:</label>' +
        '<input id="friendInput" class="form-control friend-input" inputmode="numeric" autocomplete="off" maxlength="9">' +
        '<button class="btn btn-primary m-1" type="submit">Join game</button>' + button('back', 'Back', 'outline-secondary') + '</form>';
    } else {
      html += '<p>Create a game, then read its code to your friend over the phone.</p>' +
        button('create', 'Create game', 'success') + button('join', 'Join game');
    }
    if (screen === 'room' && offline) note = 'Connection lost. Trying again…';
    else if (screen === 'room' && state && state.joined && !state.friendHere && !state.friendLeft && !over()) {
      note = 'Your friend seems to be offline. The game waits for them.';
    } else if (screen === 'room') note = '';
    if (note) html += '<p class="friend-note" role="alert">' + $('<i>').text(note).html() + '</p>';
    // Redraw only what changed, so a button isn't replaced under a finger.
    if ($panel.data('html') !== html) {
      var typed = $('#friendInput').val();
      $panel.data('html', html).html(html);
      if (typed) $('#friendInput').val(typed);
    }
    $panel.find('button').prop('disabled', false);
    document.title = screen === 'room' && state && myTurn() ? '● Your turn – ' + TITLE : TITLE;
  }

  $panel.on('click', '[data-friend]', function () {
    var what = this.getAttribute('data-friend');
    var $btn = $(this);
    if (what === 'create') ask('new', {}, $btn);
    else if (what === 'join' || what === 'back') {
      screen = what === 'join' ? 'join' : 'start';
      note = '';
      draw();
      $('#friendInput').trigger('focus');
    } else if (what === 'resign') {
      if ($btn.data('sure')) {
        act('resign');
        return;
      }
      // A second click within 4 seconds resigns.
      $btn.data('sure', true).text('Really resign?');
      clearTimeout(sureTimer);
      sureTimer = setTimeout(function () { $btn.data('sure', false).text('Resign'); }, 4000);
    } else if (what === 'rematch') act('rematch');
    else if (what === 'leave') {
      call('act', withSeat({ do: 'leave' }), true).catch(function () { /* the room expires by itself */ });
      quit();
    } else if (what.indexOf('piece-') === 0 && choice && myTurn()) {
      var m = choice.from + choice.to + what.slice(6);
      choice = null;
      if (myMove(m)) board.position(game.fen());
    }
  });

  $panel.on('submit', '#friendForm', function (e) {
    e.preventDefault();
    var code = $('#friendInput').val().replace(/\D/g, '');
    if (code.length !== 5) {
      note = 'The code has 5 digits.';
      draw();
      return;
    }
    ask('join', { code: code }, $(this).find('[type=submit]'));
  });

  return {
    active: function () { return screen === 'room'; },
    canDrag: function (piece) { return myTurn() && Date.now() > settled && piece[0] === state.color; },
    drop: drop,
    start: function () {
      var saved = null;
      try { saved = JSON.parse(sessionStorage.getItem(SAVE)); } catch (e) { /* none */ }
      if (saved && saved.code && saved.token) sit({ token: saved.token, state: { code: saved.code } });
      else draw();
    },
  };
})();

friend.start();
