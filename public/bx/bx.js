/* Shared shell for the /bx pages: theme, header, tabs, sheets and API helpers. */
(function () {
  'use strict';
  var THEME_KEY = 'bitcovex_theme_mode'; // same key the rest of the site uses

  function storedTheme() {
    try { return localStorage.getItem(THEME_KEY); } catch (_) { return null; }
  }
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
  }
  applyTheme(storedTheme() === 'dark' ? 'dark' : 'light');

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(value, min, max) {
    var n = Number(value);
    if (!isFinite(n)) return '--';
    return n.toLocaleString('en-IN', { minimumFractionDigits: min == null ? 2 : min, maximumFractionDigits: max == null ? 2 : max });
  }

  function api(path, body) {
    var opts = { credentials: 'include', cache: 'no-store', headers: {} };
    if (body !== undefined) {
      opts.method = 'POST';
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 20000);
    opts.signal = ctrl.signal;
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok, status: res.status, data: data };
      });
    }).catch(function () {
      return { ok: false, status: 0, data: { message: 'Network error. Check your connection and try again.' } };
    }).finally(function () { clearTimeout(timer); });
  }

  var mePromise = null;
  function me() {
    if (!mePromise) {
      mePromise = api('/api/p2p/me').then(function (r) {
        return r.ok && r.data.loggedIn ? r.data.user : null;
      });
    }
    return mePromise;
  }

  // Every live ad for a side (the API pages at 50).
  var warm = {}; // first page already on its way, keyed by side
  var KEEP_MS = 10 * 60 * 1000;
  function offersUrl(side, offset) { return '/api/p2p/offers?side=' + side + '&asset=USDT&limit=50&offset=' + offset; }
  function offers(side) {
    var all = [];
    function page(offset) {
      var request = !offset && warm[side] ? warm[side] : api(offersUrl(side, offset));
      if (!offset) delete warm[side];
      return request.then(function (r) {
        if (!r.ok || !Array.isArray(r.data.offers)) throw new Error(r.data.message || 'Could not load ads.');
        all = all.concat(r.data.offers);
        if (r.data.hasMore && offset < 450) return page(offset + 50);
        try { localStorage.setItem('bx_ads_' + side, JSON.stringify({ at: Date.now(), ads: all })); } catch (_) {}
        return all;
      });
    }
    return page(0);
  }
  // The ads seen last time, to show at once while fresh ones load. Null when too old.
  function lastOffers(side) {
    try {
      var saved = JSON.parse(localStorage.getItem('bx_ads_' + side));
      return saved && Date.now() - saved.at < KEEP_MS && Array.isArray(saved.ads) ? saved.ads : null;
    } catch (_) { return null; }
  }
  // This script runs in <head>: ask for the ads now instead of after the page is built.
  if (/(\/p2p|\/p2p\.html|\/block\.html|\/buy\.html)$/.test(location.pathname)) {
    var firstSide = new URLSearchParams(location.search).get('side') === 'sell' ? 'sell' : 'buy';
    warm[firstSide] = api(offersUrl(firstSide, 0));
  }

  // Only same-site paths are allowed as a post-login destination.
  function safeRedirect(raw, fallback) {
    var v = String(raw || '');
    return /^\/(?![\/\\])[^\\\s]*$/.test(v) ? v : (fallback || '/p2p');
  }
  function loginUrl(next) {
    return '/login?redirect=' + encodeURIComponent(next || (location.pathname + location.search));
  }

  var ICONS = {
    sun: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19"/></svg>',
    moon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    search: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    menu: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
    user: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/></svg>',
    clock: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/></svg>',
    orders: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2.5h6V4M9 10h6M9 14h6"/></svg>',
    funnel: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 4h18l-7 8v7l-4 2v-9z"/></svg>',
    help: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 14v-2a8 8 0 0 1 16 0v2M20 17a3 3 0 0 1-3 3h-3"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/></svg>',
    empty: '<svg width="90" height="90" viewBox="0 0 90 90" fill="none"><rect x="14" y="20" width="10" height="52" rx="3" fill="var(--accent)" opacity=".25"/><path d="M30 18l40 10-12 50-40-10z" fill="var(--soft)" stroke="var(--faint)" stroke-width="2"/><path d="M36 34l22 5M33 44l22 5M30 54l13 3" stroke="var(--faint)" stroke-width="2"/></svg>'
  };

  function openSheet(title, html, side) {
    var mask = document.createElement('div');
    mask.className = 'mask' + (side ? ' side' : '');
    mask.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" aria-label="' + esc(title) + '"><div class="sheet-head"><span>' + esc(title) +
      '</span><button class="icon-btn" data-close aria-label="Close">✕</button></div>' + html + '</div>';
    function close() { mask.remove(); document.removeEventListener('keydown', onKey); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    mask.addEventListener('click', function (e) { if (e.target === mask || e.target.closest('[data-close]')) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(mask);
    return { el: mask, close: close };
  }

  // options: [{value,label}] — resolves the choice through onPick
  function pick(title, options, current, onPick) {
    var s = openSheet(title, options.map(function (o, i) {
      return '<button class="opt' + (o.value === current ? ' on' : '') + '" data-i="' + i + '">' + esc(o.label) + '</button>';
    }).join(''));
    s.el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-i]');
      if (b) { s.close(); onPick(options[Number(b.dataset.i)].value); }
    });
  }

  /* ---------- slide-in menu ---------- */
  // Only destinations that exist on Bitcovex are listed.
  var MENU = [
    ['Buy Crypto', [['P2P Trading', '/p2p'], ['One-Click Buy', '/bx/buy.html'], ['Block Trade', '/bx/block.html'], ['Crypto Deposit', '/wallet?page=deposit']]],
    ['P2P Center', [['Advertiser Program', '/merchant'], ['Post Ad', '/p2p-classic#post'], ['My Ads', '/p2p-classic#ads'], ['P2P Profile & Payment Methods', '/p2p-classic#profile']]],
    ['Markets', '/markets'],
    ['Trade', [['Spot', '/trade/spot/BTCUSDT']]],
    ['Finance', [['Earn', '/finance'], ['Card', '/credit-card']]],
    ['More', [['Assets', '/wallet'], ['My Orders', '/p2p-order-history'], ['Identity Verification', '/kyc'],
      ['Referral Program', '/referral'], ['Affiliate Program', '/affiliate'], ['Help Center', '/help'], ['Support', '/support']]]
  ];
  var drawer = null;
  function closeDrawer() {
    if (!drawer) return;
    var d = drawer;
    drawer = null;
    d.classList.remove('open');
    document.documentElement.classList.remove('locked');
    document.removeEventListener('keydown', onEscape);
    setTimeout(function () { d.remove(); }, 320);
  }
  function onEscape(e) { if (e.key === 'Escape') closeDrawer(); }
  function openDrawer(user) {
    if (drawer) return;
    var rows = MENU.map(function (s) {
      if (typeof s[1] === 'string') return '<a class="dr-item" href="' + s[1] + '">' + s[0] + '</a>';
      return '<div class="dr-sec"><button type="button" class="dr-item" aria-expanded="false">' + s[0] + '<i class="dr-caret"></i></button>' +
        '<div class="dr-sub"><div>' + s[1].map(function (l) { return '<a href="' + l[1] + '">' + l[0] + '</a>'; }).join('') + '</div></div></div>';
    }).join('');
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var d = document.createElement('div');
    d.id = 'drawer';
    d.innerHTML = '<div class="dr-mask"></div><aside class="dr" role="dialog" aria-modal="true" aria-label="Menu">' +
      '<button type="button" class="dr-x" aria-label="Close menu"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 5l14 14M19 5 5 19"/></svg></button>' +
      '<div class="dr-auth">' + (user
        ? '<button type="button" class="line" data-logout>Log Out</button><a class="solid" href="/wallet">Assets</a>'
        : '<a class="line" href="' + esc(loginUrl()) + '">Log In</a><a class="solid" href="/signup">Sign Up</a>') + '</div>' +
      '<nav>' + rows + '</nav><hr>' +
      '<button type="button" class="dr-row" data-theme-switch role="switch" aria-checked="' + dark + '">' + ICONS.moon + '<span>Dark Theme</span><i class="dr-toggle"></i></button>' +
      '<a class="dr-app" href="/app-download"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14"/></svg>Download App</a></aside>';
    var head = document.getElementById('hd');
    d.style.top = (head ? Math.max(0, head.getBoundingClientRect().bottom) : 0) + 'px';
    d.addEventListener('click', function (e) {
      if (e.target.closest('.dr-mask, .dr-x')) return closeDrawer();
      var section = e.target.closest('.dr-sec > .dr-item');
      if (section) {
        section.setAttribute('aria-expanded', section.parentNode.classList.toggle('open'));
        return;
      }
      var row = e.target.closest('[data-theme-switch]');
      if (row) {
        var next = row.getAttribute('aria-checked') !== 'true' ? 'dark' : 'light';
        row.setAttribute('aria-checked', next === 'dark');
        applyTheme(next);
        try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
        return;
      }
      var out = e.target.closest('[data-logout]');
      if (out) {
        out.disabled = true;
        api('/api/p2p/logout', {}).then(function (r) {
          if (r.ok) location.reload(); else { out.disabled = false; out.textContent = 'Retry log out'; }
        });
      }
    });
    document.body.appendChild(d);
    void d.offsetWidth; // start closed so it slides in
    d.classList.add('open');
    drawer = d;
    document.documentElement.classList.add('locked');
    document.addEventListener('keydown', onEscape);
  }

  function header() {
    var el = document.getElementById('hd');
    if (!el) return;
    el.className = 'hd';
    var links = [['/p2p', 'Buy Crypto'], ['/markets', 'Markets'], ['/trade/spot/BTCUSDT', 'Trade'], ['/finance', 'Earn'], ['/wallet', 'Assets']];
    el.innerHTML = '<a class="logo" href="/"><img src="/bx/logo.png" alt="Bitcovex"></a>' +
      '<nav class="hd-nav">' + links.map(function (l) { return '<a href="' + l[0] + '">' + l[1] + '</a>'; }).join('') + '</nav>' +
      '<a class="icon-btn" href="/markets" aria-label="Search markets">' + ICONS.search + '</a>' +
      '<span id="hdAccount" class="hd-account"></span>' +
      '<button class="icon-btn" id="menuBtn" aria-label="Menu">' + ICONS.menu + '</button>';
    var icon = document.querySelector('link[rel=icon]');
    if (icon) icon.href = '/images/bitcovex-logo.png?v=20261128';
    el.querySelector('#menuBtn').addEventListener('click', function () {
      if (drawer) return closeDrawer();
      me().then(openDrawer);
    });
    me().then(function (user) {
      el.querySelector('#hdAccount').innerHTML = user
        ? '<a class="hd-deposit" href="/wallet?page=deposit" data-deposit>Deposit</a><a class="icon-btn" href="/wallet" aria-label="Assets">' + ICONS.user + '</a>'
        : '<a class="hd-login" href="' + esc(loginUrl()) + '">Log In</a><a class="pill-cta" href="/signup">Sign Up</a>';
    });
  }

  /* ---------- merchant badges (our own artwork) ---------- */
  var LEVELS = { 1: 'Bronze', 2: 'Silver', 3: 'Block', 4: 'PRO' };
  var GOLD = '<svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><path fill="#e8972e" d="M10 .8l2.2 1.9 2.9-.2.7 2.8 2.5 1.6-1.1 2.7 1.1 2.7-2.5 1.6-.7 2.8-2.9-.2L10 18.4l-2.2-1.9-2.9.2-.7-2.8-2.5-1.6 1.1-2.7-1.1-2.7 2.5-1.6.7-2.8 2.9.2z"/><path fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M6.3 9.8l2.6 2.6 4.8-5"/></svg>';
  var BLUE = '<svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><path fill="#3d9bf5" d="M5 3h10l4 5-9 10L1 8z"/><path fill="#9fd0ff" d="M5 3h10l-2 5H7z"/><path fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M6.8 9.6 10 12.8l3.2-3.2"/></svg>';
  // Bronze shows the golden tick; Silver, Block and PRO show the blue diamond.
  function badges(ad) {
    var held = [].concat(ad.merchantBadges && ad.merchantBadges.length ? ad.merchantBadges : ad.merchantBadge || [])
      .map(Number).filter(function (n) { return LEVELS[n]; });
    var mark = function (svg, levels) {
      var title = levels.map(function (n) { return LEVELS[n]; }).join(', ') + ' merchant';
      return '<span class="badge-mark" role="img" aria-label="' + title + '" title="' + title + '">' + svg + '</span>';
    };
    var blue = held.filter(function (n) { return n > 1; }).sort();
    return (blue.length ? mark(BLUE, blue) : '') + (held.indexOf(1) >= 0 ? mark(GOLD, [1]) : '');
  }

  function tabs(active) {
    var el = document.getElementById('tabs');
    if (!el) return;
    el.className = 'tabs';
    el.innerHTML = [['buy', 'One-Click Buy'], ['p2p', 'P2P'], ['block', 'Block'], ['deposit', 'Fiat Deposit']].map(function (t) {
      return '<a href="' + (t[0] === 'p2p' ? '/p2p' : '/bx/' + t[0] + '.html') + '"' + (t[0] === active ? ' class="on" aria-current="page"' : '') + '>' + t[1] + '</a>';
    }).join('');
  }

  function footer() {
    var el = document.getElementById('foot');
    if (!el) return;
    el.className = 'foot';
    el.innerHTML = '© ' + new Date().getFullYear() + ' Bitcovex<br><a href="/terms">Terms of Service</a>|<a href="/privacy">Privacy Policy</a>' +
      '<a class="fab" href="/support" aria-label="Support">' + ICONS.help + '</a>';
  }

  // every page with this shell can open the deposit panel
  var deposit = document.createElement('script');
  deposit.src = '/bx/deposit-sheet.js?v=20261128g';
  document.head.appendChild(deposit);

  window.BX = { esc: esc, num: num, api: api, me: me, offers: offers, lastOffers: lastOffers,safeRedirect: safeRedirect, loginUrl: loginUrl,
    sheet: openSheet, pick: pick, header: header, tabs: tabs, footer: footer, badges: badges, icons: ICONS };
})();
