/* P2P orders: Ongoing, Closed and In Appeal. */
(function () {
  'use strict';
  var B = window.BX, esc = B.esc, num = B.num;
  var $ = function (id) { return document.getElementById(id); };
  var PER_PAGE = 10, FETCH = 50, MAX = 500, REFRESH_MS = 20000;
  var OPEN = ['OPEN', 'CREATED', 'PENDING', 'PAID', 'PAYMENT_SENT'];
  var DONE = ['RELEASED', 'COMPLETED'];
  var query = new URLSearchParams(location.search);
  var tab = query.get('tab');
  if (['closed', 'appeal'].indexOf(tab) < 0) tab = 'ongoing';
  var result = ['done', 'canceled'].indexOf(query.get('result')) >= 0 ? query.get('result') : 'all';
  var state = { tab: tab, result: result, side: 'all', coin: 'all', from: '', to: '', appeal: 'ongoing', page: 1 };
  var orders = null; // null until the first answer
  var complete = false, failed = '';

  function status(o) { return String(o.status || '').toUpperCase(); }
  function group(o) {
    if (status(o) === 'DISPUTED') return 'appeal';
    return OPEN.indexOf(status(o)) >= 0 ? 'ongoing' : 'closed';
  }
  function wasAppealed(o) { return !!(o.disputedAt || o.disputeStatus); }
  // The side as this user sees it: the ad's own side is not necessarily theirs.
  function mySide(o) { return o.myRole === 'seller' ? 'sell' : o.myRole === 'buyer' ? 'buy' : String(o.side || '').toLowerCase(); }
  function counterparty(o) { return (mySide(o) === 'buy' ? o.sellerUsername : o.buyerUsername) || o.advertiser || 'Trader'; }
  function label(o) {
    var s = status(o), buying = mySide(o) === 'buy';
    if (s === 'CREATED' || s === 'PENDING') return buying ? 'Pay the seller' : 'Waiting for payment';
    if (s === 'PAID' || s === 'PAYMENT_SENT') return buying ? 'Waiting for release' : 'Confirm and release';
    if (s === 'DISPUTED') return 'In appeal';
    if (DONE.indexOf(s) >= 0) return 'Completed';
    if (s === 'EXPIRED') return 'Expired';
    if (s === 'RESOLVED') return 'Closed after appeal';
    return s === 'CANCELLED' ? 'Canceled' : s;
  }
  function tone(o) {
    if (DONE.indexOf(status(o)) >= 0) return 'ok';
    if (group(o) === 'closed') return 'off';
    return 'wait';
  }
  function when(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '--';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function link(o, extra) { return '/p2p-order-flow?orderId=' + encodeURIComponent(o.id) + '&source=orders' + (extra || ''); }

  function visible() {
    return (orders || []).filter(function (o) {
      if (state.tab === 'appeal') {
        return state.appeal === 'ongoing' ? group(o) === 'appeal' : group(o) !== 'appeal' && wasAppealed(o);
      }
      if (group(o) !== state.tab) return false;
      if (state.tab !== 'closed') return true;
      if (state.result !== 'all' && (DONE.indexOf(status(o)) >= 0) !== (state.result === 'done')) return false;
      if (state.coin !== 'all' && String(o.asset || 'USDT') !== state.coin) return false;
      var day = when(o.createdAt).slice(0, 10);
      if ((state.from && day < state.from) || (state.to && day > state.to)) return false;
      return state.side === 'all' || mySide(o) === state.side;
    });
  }

  function chips(key, options) {
    return '<div class="o-chips">' + options.map(function (o) {
      return '<button type="button" data-filter="' + key + '" data-value="' + o[0] + '">' + o[1] + '</button>';
    }).join('') + '</div>';
  }
  function select(key, label, options) {
    return '<select data-select="' + key + '" aria-label="' + label + '">' + options.map(function (o) {
      return '<option value="' + o[0] + '"' + (state[key] === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
    }).join('') + '</select>';
  }
  function date(key, label) {
    return '<input type="date" data-select="' + key + '" aria-label="' + label + '" title="' + label + '" value="' + esc(state[key]) + '">';
  }
  var drawn = null; // the tab the filter row was built for
  function renderFilters() {
    // built once per tab, so a date being typed is never replaced under the cursor
    if (drawn !== state.tab) {
      drawn = state.tab;
      var html = '';
      if (state.tab === 'closed') {
        html = chips('result', [['all', 'All'], ['done', 'Completed'], ['canceled', 'Canceled']]) +
          '<div class="o-selects">' + select('coin', 'Coin', [['all', 'All Coins'], ['USDT', 'USDT']]) +
          select('side', 'Buy or sell', [['all', 'Buy / Sell'], ['buy', 'Buy'], ['sell', 'Sell']]) +
          '<span class="o-dates">' + date('from', 'Start date') + '<i>→</i>' + date('to', 'End date') + '</span></div>';
      } else if (state.tab === 'appeal') {
        html = chips('appeal', [['ongoing', 'Ongoing Order Appeal'], ['closed', 'Closed Order Appeal']]);
      }
      $('filters').innerHTML = html;
    }
    document.querySelectorAll('[data-filter]').forEach(function (b) { b.classList.toggle('on', state[b.dataset.filter] === b.dataset.value); });
    $('exportBtn').classList.toggle('hidden', state.tab !== 'closed');
    $('exportBtn').disabled = !visible().length;
  }

  function row(o) {
    var side = mySide(o), asset = esc(o.asset || 'USDT'), name = counterparty(o);
    var ref = o.reference || o.id;
    return '<article class="o-row">' +
      '<div class="o-type"><b class="' + side + '">' + (side === 'sell' ? 'Sell' : 'Buy') + '</b> <b>' + asset + '</b><small>' + when(o.createdAt) + '</small></div>' +
      '<div class="o-no"><span class="o-k">Order No.</span><span class="o-ref">' + esc(ref) + '</span><button type="button" data-copy="' + esc(ref) + '" aria-label="Copy order number">⧉</button></div>' +
      '<div class="o-price"><span class="o-k">Price</span>' + num(o.price) + ' INR</div>' +
      '<div class="o-amt"><span class="o-k">Amount</span><span><b>' + num(o.amountInr) + ' INR</b><small>' + num(o.assetAmount, 2, 6) + ' ' + asset + '</small></span></div>' +
      '<div class="o-who"><span class="ava">' + esc(name.charAt(0).toUpperCase()) + '</span><span class="ad-name">' + esc(name) + '</span>' +
      (group(o) !== 'closed' ? '<a href="' + esc(link(o, '&openChat=1')) + '">Chat</a>' : '') + '</div>' +
      '<a class="o-status ' + tone(o) + '" href="' + esc(link(o)) + '">' + esc(label(o)) + ' ›</a></article>';
  }

  function count(id, n) {
    $(id).textContent = n;
    $(id).classList.toggle('hidden', !n);
  }
  function render() {
    document.querySelectorAll('[data-tab]').forEach(function (b) {
      var on = b.dataset.tab === state.tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on);
    });
    var all = orders || [];
    count('ongoingCount', all.filter(function (o) { return group(o) === 'ongoing'; }).length);
    count('appealCount', all.filter(function (o) { return group(o) === 'appeal'; }).length);
    renderFilters();
    var list = visible();
    var pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
    state.page = Math.min(state.page, pages);
    $('pager').innerHTML = pages > 1
      ? '<button type="button" data-page="' + (state.page - 1) + '"' + (state.page === 1 ? ' disabled' : '') + ' aria-label="Previous page">‹</button>' +
        '<span>' + state.page + ' / ' + pages + '</span>' +
        '<button type="button" data-page="' + (state.page + 1) + '"' + (state.page === pages ? ' disabled' : '') + ' aria-label="Next page">›</button>'
      : '';
    if (failed && !orders) {
      $('list').innerHTML = '<div class="state">' + esc(failed) + '<br><button type="button" data-retry>Try again</button></div>';
    } else if (!orders || (!list.length && !complete && !failed)) {
      $('list').innerHTML = new Array(5).join('<div class="sk-ad" aria-hidden="true"><div><i class="sk" style="width:40%;height:14px"></i><i class="sk" style="width:65%;height:12px"></i><i class="sk" style="width:55%;height:12px"></i></div><i class="sk" style="width:100%;height:28px"></i></div>');
    } else if (!list.length) {
      $('list').innerHTML = '<div class="state">' + B.icons.empty + 'No Records</div>';
    } else {
      $('list').innerHTML = list.slice((state.page - 1) * PER_PAGE, state.page * PER_PAGE).map(row).join('');
    }
  }

  /* ---------- the last list, kept per account so it can be shown at once ---------- */
  var CACHE = 'bx_orders:', KEEP = 100;
  // Only what a row shows is stored.
  var FIELDS = ['id', 'reference', 'status', 'side', 'myRole', 'asset', 'price', 'amountInr', 'assetAmount', 'createdAt',
    'sellerUsername', 'buyerUsername', 'advertiser', 'disputedAt', 'disputeStatus'];
  var cacheKey = '';
  function forgetSaved() {
    try {
      Object.keys(localStorage).forEach(function (k) { if (k.indexOf(CACHE) === 0) localStorage.removeItem(k); });
    } catch (_) {}
  }
  function save() {
    if (!cacheKey || !orders) return;
    var rows = orders.slice(0, KEEP).map(function (o) {
      var row = {};
      FIELDS.forEach(function (f) { row[f] = o[f]; });
      return row;
    });
    try { localStorage.setItem(cacheKey, JSON.stringify(rows)); } catch (_) {}
  }
  function showSaved() {
    B.me().then(function (user) {
      if (!user || !user.id) return;
      cacheKey = CACHE + user.id;
      if (orders) return save(); // the fresh list is already here
      var rows;
      try { rows = JSON.parse(localStorage.getItem(cacheKey)); } catch (_) {}
      if (!Array.isArray(rows) || !rows.length || out) return;
      orders = rows;
      render();
    });
  }

  function signedOut() {
    forgetSaved();
    $('filters').innerHTML = '';
    $('exportBtn').classList.add('hidden');
    $('pager').innerHTML = '';
    $('list').innerHTML = '<div class="state">' + B.icons.empty + 'Log in to see your P2P orders.<br><a class="pill-cta o-login" href="' + esc(B.loginUrl()) + '">Log In</a></div>';
  }

  var out = false;
  function fetchPage(offset) {
    return B.api('/api/p2p/orders/history?limit=' + FETCH + '&offset=' + offset).then(function (r) {
      if (r.status === 401) { out = true; signedOut(); throw new Error('signed-out'); }
      if (!r.ok || !Array.isArray(r.data.orders)) throw new Error(r.data.message || 'Could not load your orders.');
      return r.data;
    });
  }
  // Newer copies replace older ones; the list stays newest first.
  function merge(rows) {
    var byId = {};
    (orders || []).concat(rows).forEach(function (o) { byId[o.id] = o; });
    orders = Object.keys(byId).map(function (id) { return byId[id]; })
      .sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
  }
  var loading = false;
  function loadAll(offset) {
    loading = true;
    return fetchPage(offset).then(function (data) {
      merge(data.orders);
      var next = offset + FETCH;
      complete = !data.hasMore || next >= MAX;
      failed = '';
      render();
      save();
      if (!complete) return loadAll(next);
      loading = false;
    }).catch(function (e) {
      loading = false;
      if (out) return;
      failed = e.message;
      render();
    });
  }
  // Keep open orders current while the page is on screen.
  var refreshing = false;
  function refresh() {
    if (out || loading || refreshing || document.hidden || !orders) return;
    refreshing = true;
    var open = orders.filter(function (o) { return group(o) !== 'closed'; });
    // far enough down the list to cover the oldest order still open
    var depth = open.length ? orders.indexOf(open[open.length - 1]) + 1 : 1;
    var requests = [];
    for (var offset = 0; offset < depth; offset += FETCH) requests.push(fetchPage(offset));
    Promise.all(requests).then(function (answers) {
      var before = JSON.stringify(orders.map(function (o) { return [o.id, o.status]; }));
      answers.forEach(function (d) { merge(d.orders); });
      if (before !== JSON.stringify(orders.map(function (o) { return [o.id, o.status]; }))) { render(); save(); }
    }).catch(function () { /* the next round tries again */ }).then(function () { refreshing = false; });
  }

  function csvCell(value) {
    var text = String(value == null ? '' : value);
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text; // spreadsheets must not run it as a formula
    return '"' + text.replace(/"/g, '""') + '"';
  }
  function exportCsv() {
    var lines = [['Type', 'Asset', 'Date', 'Order No.', 'Price (INR)', 'Fiat Amount (INR)', 'Crypto Amount', 'Counterparty', 'Status']].concat(visible().map(function (o) {
      return [mySide(o) === 'sell' ? 'Sell' : 'Buy', o.asset, when(o.createdAt), o.reference || o.id, o.price, o.amountInr, o.assetAmount, counterparty(o), label(o)];
    }));
    var url = URL.createObjectURL(new Blob(['﻿' + lines.map(function (l) { return l.map(csvCell).join(','); }).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url;
    a.download = 'bitcovex-p2p-orders.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  document.querySelector('main').addEventListener('click', function (e) {
    var t = e.target.closest('button');
    if (!t || out) return;
    if (t.dataset.tab) {
      state.tab = t.dataset.tab;
      state.page = 1;
      history.replaceState(null, '', location.pathname + (state.tab === 'ongoing' ? '' : '?tab=' + state.tab));
    } else if (t.dataset.filter) {
      state[t.dataset.filter] = t.dataset.value;
      state.page = 1;
    } else if (t.dataset.page) {
      state.page = Number(t.dataset.page);
    } else if (t.id === 'exportBtn') {
      return exportCsv();
    } else if (t.hasAttribute('data-retry')) {
      failed = '';
      loadAll(0);
    } else if (t.dataset.copy) {
      if (navigator.clipboard) navigator.clipboard.writeText(t.dataset.copy).then(function () {
        t.textContent = '✓';
        setTimeout(function () { t.textContent = '⧉'; }, 1200);
      });
      return;
    } else return;
    render();
  });

  document.querySelector('main').addEventListener('change', function (e) {
    var key = e.target.dataset && e.target.dataset.select;
    if (!key || out) return;
    state[key] = e.target.value;
    state.page = 1;
    render();
  });

  B.header(); B.tabs('p2p'); B.footer();
  // Orders and More sit at the end of the top row on desktop
  $('tabs').insertAdjacentHTML('beforeend', '<span class="o-sub"><a href="/p2p-order-history" aria-current="page">' + B.icons.orders + 'Orders</a>' +
    '<button type="button" id="moreBtn">More<span class="caret"></span></button></span>');
  $('moreBtn').addEventListener('click', function () {
    B.pick('More', [{ value: '/p2p-classic#post', label: 'Post Ad' }, { value: '/p2p-classic#ads', label: 'My Ads' },
      { value: '/p2p-classic#profile', label: 'P2P Profile & Payment Methods' }], '', function (to) { location.href = to; });
  });
  render();
  showSaved();
  loadAll(0);
  setInterval(refresh, REFRESH_MS);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pageshow', function (e) { if (e.persisted) refresh(); });
})();
