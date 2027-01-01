/*!
 * Addie Break Room Leaderboard — drop-in client library (MVP-1)
 * Hosted on GitHub Pages; one <script src> per score-keeping game.
 *
 * Public API:
 *   BreakroomLeaderboard.submit({ gameId, score, meta? })
 *     → Promise<{ posted, scoreId?, weekStartsAt?, playerStatus?, note?, reason? }>
 *   BreakroomLeaderboard.getUsername() → string ('' if not registered)
 *   BreakroomLeaderboard.clearIdentity() → void  (for testing / sign-out)
 *
 * MVP-2 will add renderTop10 and renderHubWidget.
 */
(function (global) {
  'use strict';

  /* ── Config ─────────────────────────────────────────────────── */
  var SUPABASE_URL = 'https://sxpyphlqnpjncxtckivm.supabase.co';
  var SUPABASE_ANON_KEY = 'sb_publishable_r25bJMDW37MwfozuHou5Jw_wf12bgGn';
  var LS_TOKEN_KEY = 'addiePlayerToken';
  var LS_USERNAME_KEY = 'addiePlayerUsername';

  /* ── Storage helpers ────────────────────────────────────────── */
  var memToken = null, memName = '';
  function getToken() {
    try { return localStorage.getItem(LS_TOKEN_KEY) || memToken; } catch (_) { return memToken; }
  }
  function setToken(token, username) {
    try {
      localStorage.setItem(LS_TOKEN_KEY, token);
      if (username) localStorage.setItem(LS_USERNAME_KEY, username);
    } catch (_) { /* iframes with disabled storage — ignore */ }
  }
  function clearToken() {
    memToken = null; memName = '';
    try {
      localStorage.removeItem(LS_TOKEN_KEY);
      localStorage.removeItem(LS_USERNAME_KEY);
    } catch (_) { /* ignore */ }
  }
  function getStoredUsername() {
    try { return localStorage.getItem(LS_USERNAME_KEY) || memName; } catch (_) { return memName; }
  }

  /* ── Fetch helper ───────────────────────────────────────────── */
  function callEdge(path, payload) {
    return fetch(SUPABASE_URL + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        'authorization': 'Bearer ' + SUPABASE_ANON_KEY
      },
      body: JSON.stringify(payload)
    }).then(function (r) {
      return r.json().then(function (b) { return { ok: r.ok, status: r.status, body: b }; });
    });
  }

  /* ── End-of-game card: score + name → post → rank + top five ──── */
  // How each game's number reads. Anything not listed shows as points.
  var SCORE_TEXT = {
    sudoku: function (n) { return fmtScore(n, { id: 'sudoku' }); },
    chartle: function (n) { return n + (n === 1 ? ' guess' : ' guesses'); },
    discharge_connections: function (n) { return n + (n === 1 ? ' mistake' : ' mistakes'); }
  };
  function scoreText(gameId, n) {
    return SCORE_TEXT[gameId] ? SCORE_TEXT[gameId](n) : Number(n).toLocaleString('en-US');
  }

  function injectCardStyles() {
    if (document.getElementById('addie-card-styles')) return;
    var st = document.createElement('style');
    st.id = 'addie-card-styles';
    st.textContent =
      '.adc-wrap{position:fixed;inset:0;z-index:2147483647;background:rgba(8,24,41,.7);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;overflow:auto;font-family:Poppins,system-ui,sans-serif}' +
      '.adc{background:#fff;border-radius:18px;padding:22px;max-width:380px;width:100%;margin:auto;box-sizing:border-box;box-shadow:0 18px 40px rgba(0,0,0,.25);color:#081829;text-align:left}' +
      '.adc *{box-sizing:border-box;font-family:inherit}' +
      '.adc-eye{font-size:12px;font-weight:700;color:#4f7a1c;margin:0 0 2px}' +
      '.adc-score{font-size:30px;font-weight:800;line-height:1.2;margin:0 0 12px}' +
      '.adc-as{font-size:14px;margin:0 0 14px;color:#475569}.adc-as b{color:#081829;overflow-wrap:anywhere}' +
      '.adc label{display:block;font-size:12px;font-weight:700;color:#475569;margin:0 0 4px}' +
      '.adc input{width:100%;padding:10px 12px;border:1.5px solid #94a3b8;border-radius:10px;font-size:16px;color:#081829;margin:0 0 10px;background:#fff}' +
      '.adc-err{margin:0 0 8px;font-size:13px;color:#b91c1c;min-height:18px;line-height:1.35}' +
      '.adc-btns{display:flex;gap:8px}' +
      '.adc button{min-height:44px;border-radius:10px;font-weight:700;font-size:14px;cursor:pointer;padding:8px 12px}' +
      '.adc-go{flex:2;border:0;background:#081829;color:#fff}.adc-no{flex:1;border:1.5px solid #cbd5e1;background:#fff;color:#475569}' +
      '.adc button:disabled{opacity:.6;cursor:default}' +
      '.adc .adc-link{display:block;min-height:36px;margin:6px auto 0;border:0;background:none;color:#185793;text-decoration:underline;font-weight:600;font-size:13px}' +
      '.adc-small{margin:10px 0 0;font-size:11px;color:#64748b;line-height:1.4}' +
      '.adc-rows{list-style:none;margin:0 0 14px;padding:0;border-top:1px solid #e2e8f0}' +
      '.adc-rows li{display:flex;gap:10px;padding:8px 6px;border-bottom:1px solid #e2e8f0;font-size:14px;margin:0}' +
      '.adc-rows li.you{background:#eef7e2;font-weight:700}.adc-rows span:nth-child(2){flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.adc:focus{outline:none}.adc :focus-visible{outline:3px solid #185793;outline-offset:2px}';
    document.head.appendChild(st);
  }

  // Shows the card. Resolves once the player posts and closes it, or skips.
  function showScoreCard(opts) {
    injectCardStyles();
    return new Promise(function (resolve) {
      var old = document.querySelector('[data-addie-modal]');
      if (old) old.remove();
      var result = { posted: false, reason: 'user_skipped' };
      var back = document.activeElement;
      var wrap = document.createElement('div');
      wrap.className = 'adc-wrap';
      wrap.setAttribute('data-addie-modal', '1');
      wrap.innerHTML = '<div class="adc" role="dialog" aria-modal="true" aria-label="Your score"></div>';
      var card = wrap.firstChild;
      function q(s) { return card.querySelector(s); }
      function close() {
        wrap.remove();
        if (back && back.focus) { try { back.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
        resolve(result);
      }
      // Keep typing in the card from driving the game behind it.
      ['keydown', 'keyup', 'keypress'].forEach(function (t) {
        wrap.addEventListener(t, function (e) {
          e.stopPropagation();
          if (t === 'keydown' && e.key === 'Escape') close();
        });
      });
      ['pointerdown', 'mousedown', 'touchstart', 'click'].forEach(function (t) {
        wrap.addEventListener(t, function (e) { e.stopPropagation(); });
      });

      var head = '<p class="adc-eye">Your score</p><p class="adc-score">' + escapeHtml(scoreText(opts.gameId, opts.score)) + '</p>';

      // The game's frame can be taller than the screen, so centre the card in
      // the part the player can see. Works when the page is on another site.
      function place() {
        if (!global.IntersectionObserver) return;
        var io = new IntersectionObserver(function (es) {
          io.disconnect();
          var v = es[0].intersectionRect, h = card.offsetHeight, max = Math.max(0, wrap.clientHeight - h - 32);
          var top = v.height ? v.top - 16 + Math.max(16, (v.height - h) / 2) : max / 2;
          wrap.style.alignItems = 'flex-start';
          card.style.marginTop = Math.max(0, Math.min(max, top)) + 'px';
          if (v.height < h) { try { card.scrollIntoView({ block: 'center' }); } catch (_) { /* ignore */ } }
        });
        io.observe(wrap);
      }
      // Focus the card, not a button: a key still held from the game must not
      // post by accident, and phones should not pop the keyboard open.
      card.tabIndex = -1;
      function settle(field) {
        var touch = global.matchMedia && global.matchMedia('(pointer: coarse)').matches;
        (field && !touch ? field : card).focus({ preventScroll: true });
        place();
        setTimeout(function () { if (wrap.isConnected) place(); }, 350); // again once fonts settle
      }

      function busy(on, text) {
        Array.prototype.forEach.call(card.querySelectorAll('button,input'), function (x) { x.disabled = on; });
        var go = q('.adc-go');
        if (go) go.textContent = text;
      }

      function post() {
        busy(true, 'Posting…');
        callEdge('/functions/v1/submit-score', {
          player_token: getToken(), game_id: opts.gameId, score: opts.score, meta: opts.meta || {}
        }).then(function (resp) {
          var body = resp.body || {};
          if (resp.ok && body.ok) {
            result = { posted: true, scoreId: body.score_id, weekStartsAt: body.week_starts_at, playerStatus: body.player_status, note: body.note || null };
            return fetchTopN(opts.gameId, 500).catch(function () { return null; }).then(function (rows) { showPosted(rows, body); });
          }
          result = { posted: false, reason: body.error || 'submit_failed' };
          if (body.error === 'unknown_player' || body.error === 'bad_player_token') {
            clearToken();
            showForm('We couldn’t find your saved name. Please enter it again.');
          } else {
            showReady('Your score didn’t save. Please try again.');
          }
        }).catch(function () {
          result = { posted: false, reason: 'network' };
          showReady('We couldn’t reach the leaderboard. Check your connection and try again.');
        });
      }

      // Returning player: name is known, one tap to post.
      function showReady(err) {
        card.innerHTML = head +
          '<p class="adc-as">Playing as <b>' + escapeHtml(getStoredUsername() || 'your saved name') + '</b></p>' +
          '<p class="adc-err" role="alert">' + escapeHtml(err || '') + '</p>' +
          '<div class="adc-btns"><button type="button" class="adc-no">Skip</button><button type="button" class="adc-go">' + (err ? 'Try again' : 'Post my score') + '</button></div>' +
          '<button type="button" class="adc-link">Use a different name</button>';
        q('.adc-no').onclick = close;
        q('.adc-go').onclick = post;
        q('.adc-link').onclick = function () { showForm(); };
        settle();
      }

      // New player, or changing names.
      function showForm(err) {
        card.innerHTML = head +
          '<label for="addie-uname">Your leaderboard name</label><input id="addie-uname" type="text" maxlength="24" autocomplete="off">' +
          '<label for="addie-email">Email (optional)</label><input id="addie-email" type="email" autocomplete="email">' +
          '<p class="adc-err" id="addie-err" role="alert">' + escapeHtml(err || '') + '</p>' +
          '<div class="adc-btns"><button type="button" class="adc-no" id="addie-cancel">Skip</button><button type="button" class="adc-go" id="addie-submit">Post my score</button></div>' +
          '<p class="adc-small">One name works for every Break Room game. It appears on the public weekly leaderboard, and PEP may feature top scorers in posts. Please don’t use patient names.</p>';
        q('#addie-cancel').onclick = close;
        q('#addie-submit').onclick = register;
        ['#addie-uname', '#addie-email'].forEach(function (s) {
          q(s).addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); register(); } });
        });
        settle(q('#addie-uname'));
      }

      function register() {
        var username = q('#addie-uname').value.trim(), email = q('#addie-email').value.trim(), errEl = q('#addie-err');
        if (q('#addie-submit').disabled) return;
        if (username.length < 2) { errEl.textContent = 'Please use at least 2 characters.'; return; }
        errEl.textContent = '';
        busy(true, 'Checking…');
        callEdge('/functions/v1/register-player', { username: username, email: email || null }).then(function (resp) {
          var body = resp.body || {};
          if (!resp.ok || !body.ok) {
            busy(false, 'Post my score');
            errEl.textContent = body.reason || 'Please try a different name.';
            return;
          }
          // Keep the name for this visit even where the browser blocks storage.
          memToken = body.player_token; memName = body.username;
          setToken(body.player_token, body.username);
          post();
        }).catch(function () {
          busy(false, 'Post my score');
          errEl.textContent = 'We couldn’t reach the leaderboard. Please try again.';
        });
      }

      function showPosted(rows, body) {
        var me = getStoredUsername().toLowerCase(), mine = null;
        (rows || []).forEach(function (r) { if (String(r.username).toLowerCase() === me) mine = r; });
        var top = (rows || []).slice(0, 5);
        if (mine && mine.rank > 5) top.push(mine);
        var msg = body.player_status !== 'approved'
          ? 'Your score is saved. New names sometimes need a quick review before they show on the board.'
          : mine ? 'You’re #' + mine.rank + ' this week' + (Number(mine.score) !== Number(opts.score) ? ' with your best, ' + scoreText(opts.gameId, mine.score) : '') + '.'
          : 'Your score is saved.';
        card.innerHTML = '<p class="adc-eye">Score posted</p><p class="adc-score">' + escapeHtml(scoreText(opts.gameId, opts.score)) + '</p>' +
          '<p class="adc-as" role="status"><b>' + escapeHtml(getStoredUsername()) + '</b><br>' + escapeHtml(msg) + '</p>' +
          (top.length ? '<ul class="adc-rows">' + top.map(function (r) {
            return '<li' + (r === mine ? ' class="you"' : '') + '><span>#' + Number(r.rank) + '</span><span>' + escapeHtml(r.username) + '</span><span>' + escapeHtml(scoreText(opts.gameId, r.score)) + '</span></li>';
          }).join('') + '</ul>' : '') +
          '<div class="adc-btns"><button type="button" class="adc-go">Done</button></div>';
        q('.adc-go').onclick = close;
        settle();
      }

      document.body.appendChild(wrap);
      if (getToken()) showReady(); else showForm();
    });
  }

  /* ── Public API ─────────────────────────────────────────────── */

  // Waits a moment so the game's own ending is seen first.
  async function submit(opts) {
    if (!opts || !opts.gameId || typeof opts.score !== 'number') {
      throw new Error('BreakroomLeaderboard.submit needs { gameId, score, meta? }');
    }
    await new Promise(function (r) { setTimeout(r, 1800); });
    return showScoreCard(opts);
  }

  function getUsername() {
    return getStoredUsername();
  }

  function clearIdentity() {
    clearToken();
  }

  /* ── Hub leaderboard widget ────────────────────────────────── */

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtScore(score, game) {
    // Sudoku scores are seconds — render as m:ss.
    if (game && game.id === 'sudoku') {
      var n = Math.max(0, Math.floor(score));
      var m = Math.floor(n / 60), s = n % 60;
      return m + ':' + (s < 10 ? '0' : '') + s;
    }
    return String(score);
  }

  function injectHubStyles() {
    if (document.getElementById('addie-lb-styles')) return;
    var st = document.createElement('style');
    st.id = 'addie-lb-styles';
    st.textContent = [
      '.addie-lb-card{background:#fff;border-radius:18px;padding:22px;',
        'box-shadow:0 8px 32px rgba(8,24,41,0.08);border:1px solid #e2e8f0;',
        'font-family:Poppins,system-ui,sans-serif;max-width:520px;margin:0 auto;}',
      '.addie-lb-header{text-align:center;margin-bottom:14px;}',
      '.addie-lb-eyebrow{font-size:.68rem;font-weight:700;color:#6fa030;',
        'letter-spacing:.1em;text-transform:uppercase;margin-bottom:2px;}',
      '.addie-lb-title{margin:0;font-size:1.2rem;font-weight:800;color:#081829;}',
      '.addie-lb-tabs{display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-bottom:14px;}',
      '.addie-lb-tab{padding:6px 14px;border-radius:100px;border:1.5px solid #e2e8f0;',
        'background:#fff;font-family:inherit;font-size:.78rem;font-weight:600;',
        'color:#475569;cursor:pointer;transition:all .15s;}',
      '.addie-lb-tab:hover:not(.active){border-color:#185793;color:#185793;}',
      '.addie-lb-tab.active{background:linear-gradient(135deg,#081829,#185793);',
        'border-color:#081829;color:#fff;}',
      '.addie-lb-list{margin:0 0 10px;}',
      '.addie-lb-row{display:grid;grid-template-columns:36px 1fr auto;gap:10px;',
        'padding:9px 12px;border-bottom:1px solid #f1f5f9;align-items:center;}',
      '.addie-lb-row:last-child{border-bottom:none;}',
      '.addie-lb-row.you{background:rgba(139,197,63,.08);border-radius:8px;}',
      '.addie-lb-rank{font-weight:800;color:#475569;font-size:.88rem;}',
      '.addie-lb-rank.gold{color:#6fa030;}',
      '.addie-lb-rank.silver{color:#94a3b8;}',
      '.addie-lb-rank.bronze{color:#b87333;}',
      '.addie-lb-uname{font-weight:600;color:#081829;font-size:.9rem;',
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.addie-lb-uname-you{font-size:.62rem;font-weight:700;color:#6fa030;',
        'margin-left:6px;letter-spacing:.05em;text-transform:uppercase;}',
      '.addie-lb-score{font-weight:800;color:#185793;font-size:.95rem;',
        'font-variant-numeric:tabular-nums;}',
      '.addie-lb-empty{text-align:center;padding:22px 16px;color:#94a3b8;font-size:.82rem;}',
      '.addie-lb-loading{text-align:center;padding:22px 16px;color:#94a3b8;font-size:.82rem;}',
      '.addie-lb-footer{text-align:center;font-size:.62rem;color:#94a3b8;margin-top:6px;}'
    ].join('');
    document.head.appendChild(st);
  }

  function fetchJson(path, options) {
    options = options || {};
    return fetch(SUPABASE_URL + path, Object.assign({
      headers: { apikey: SUPABASE_ANON_KEY, authorization: 'Bearer ' + SUPABASE_ANON_KEY }
    }, options)).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });
  }

  function fetchActiveGames() {
    return fetchJson(
      '/rest/v1/games?select=id,display_name,scoring_direction,hub_order&is_active=eq.true&order=hub_order.asc'
    );
  }

  function fetchTopN(gameId, limit) {
    return fetch(SUPABASE_URL + '/rest/v1/rpc/get_current_leaderboard', {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        authorization: 'Bearer ' + SUPABASE_ANON_KEY,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ p_game_id: gameId, p_limit: limit })
    }).then(function (r) { return r.ok ? r.json() : []; });
  }

  function rankClass(rank) {
    if (rank === 1) return 'addie-lb-rank gold';
    if (rank === 2) return 'addie-lb-rank silver';
    if (rank === 3) return 'addie-lb-rank bronze';
    return 'addie-lb-rank';
  }

  function renderCard(card, entries, activeIdx) {
    var active = entries[activeIdx];
    var myUsername = getStoredUsername();
    var out = [];

    out.push('<div class="addie-lb-header">');
    out.push('<div class="addie-lb-eyebrow">This week’s top players</div>');
    out.push('<h3 class="addie-lb-title">🏆 Break Room Leaderboard</h3>');
    out.push('</div>');

    out.push('<div class="addie-lb-tabs">');
    entries.forEach(function (e, i) {
      var cls = (i === activeIdx) ? 'addie-lb-tab active' : 'addie-lb-tab';
      out.push('<button type="button" class="' + cls + '" data-tab-idx="' + i + '">' +
        escapeHtml(e.game.display_name) + '</button>');
    });
    out.push('</div>');

    out.push('<div class="addie-lb-list">');
    if (!active.rows || active.rows.length === 0) {
      out.push('<div class="addie-lb-empty">No scores yet this week — be the first to play ' +
        escapeHtml(active.game.display_name) + '!</div>');
    } else {
      active.rows.forEach(function (r) {
        var isMe = myUsername && r.username && myUsername.toLowerCase() === r.username.toLowerCase();
        out.push('<div class="addie-lb-row' + (isMe ? ' you' : '') + '">');
        out.push('<span class="' + rankClass(r.rank) + '">#' + r.rank + '</span>');
        out.push('<span class="addie-lb-uname">' + escapeHtml(r.username) +
          (isMe ? '<span class="addie-lb-uname-you">you</span>' : '') + '</span>');
        out.push('<span class="addie-lb-score">' + escapeHtml(fmtScore(r.score, active.game)) + '</span>');
        out.push('</div>');
      });
    }
    out.push('</div>');

    out.push('<div class="addie-lb-footer">Resets Mondays at midnight UTC.</div>');

    card.innerHTML = out.join('');

    Array.prototype.forEach.call(card.querySelectorAll('.addie-lb-tab'), function (btn) {
      btn.addEventListener('click', function () {
        var idx = parseInt(btn.getAttribute('data-tab-idx'), 10);
        if (!isNaN(idx)) renderCard(card, entries, idx);
      });
    });
  }

  function renderHubWidget(elementId, opts) {
    opts = opts || {};
    var limit = opts.limit || 5;
    var rootEl = (typeof elementId === 'string')
      ? document.getElementById(elementId)
      : elementId;
    if (!rootEl) {
      console.warn('BreakroomLeaderboard.renderHubWidget: target not found:', elementId);
      return;
    }

    injectHubStyles();

    rootEl.innerHTML = '';
    var card = document.createElement('div');
    card.className = 'addie-lb-card';
    card.innerHTML = '<div class="addie-lb-loading">Loading leaderboards…</div>';
    rootEl.appendChild(card);

    fetchActiveGames().then(function (games) {
      if (!games || !games.length) {
        card.innerHTML = '<div class="addie-lb-empty">No games configured yet.</div>';
        return;
      }
      return Promise.all(games.map(function (g) {
        return fetchTopN(g.id, limit).then(function (rows) { return { game: g, rows: rows }; });
      })).then(function (entries) {
        // Open on the first game that has scores this week.
        var start = 0;
        entries.some(function (e, i) { if (e.rows && e.rows.length) { start = i; return true; } return false; });
        renderCard(card, entries, start);
      });
    }).catch(function (e) {
      console.warn('renderHubWidget error:', e);
      card.innerHTML = '<div class="addie-lb-empty">Couldn’t load leaderboards right now — try refreshing.</div>';
    });
  }

  /* ── Public API ─────────────────────────────────────────────── */

  global.BreakroomLeaderboard = {
    submit: submit,
    getUsername: getUsername,
    clearIdentity: clearIdentity,
    renderHubWidget: renderHubWidget,
    // Exposed for hand-testing only; not part of the supported API
    _showScoreCard: showScoreCard
  };
})(window);
