/* P2P and Block ad lists. <body data-page="p2p|block"> picks the mode. */
(function () {
  'use strict';
  // Links such as /p2p#orders or /p2p#profile open a tab of the full P2P app.
  // The server never sees the #part, so it is forwarded from here.
  function toFullApp() {
    if (location.pathname !== '/p2p' || location.hash.length < 2) return false;
    // orders have their own page; the full app's old orders screen is not used
    location.replace(location.hash === '#orders' ? '/p2p-order-history' : '/p2p-classic' + location.search + location.hash);
    return true;
  }
  if (toFullApp()) return;
  window.addEventListener('hashchange', toFullApp);
  var B = window.BX, esc = B.esc, num = B.num;
  var isBlock = document.body.dataset.page === 'block';
  var BLOCK_MIN_INR = 50000; // an ad counts as a block ad when its minimum order is at least this
  var PER_PAGE = 10;
  var params = new URLSearchParams(location.search);
  var state = { side: params.get('side') === 'sell' ? 'sell' : 'buy', amount: 0, payment: '', onlineOnly: false, sort: 'price', page: 1 };
  var cache = {}, user = null, loadSeq = 0;
  var $ = function (id) { return document.getElementById(id); };

  function completion(o) { return Number(o.orders) > 0 ? Math.max(97, Number(o.completionRate || 0)) : -1; }
  function visible() {
    var list = (cache[state.side] || []).filter(function (o) {
      if (isBlock && Number(o.minLimit) < BLOCK_MIN_INR) return false;
      if (state.amount && (state.amount < o.minLimit || state.amount > o.maxLimit || state.amount / o.price > o.available)) return false;
      if (state.payment && (o.payments || []).indexOf(state.payment) < 0) return false;
      if (state.onlineOnly && o.onlineStatus !== 'online') return false;
      return true;
    });
    // Buyers want the lowest price first, sellers the highest.
    var dir = state.side === 'buy' ? 1 : -1;
    list.sort(function (a, b) {
      if (!a.unavailable !== !b.unavailable) return a.unavailable ? 1 : -1; // fillable ads first
      if (state.sort === 'orders') return Number(b.orders || 0) - Number(a.orders || 0);
      if (state.sort === 'rate') return completion(b) - completion(a);
      return dir * (a.price - b.price);
    });
    return list;
  }

  function card(o, best) {
    var action = state.side === 'buy' ? 'Buy' : 'Sell';
    var own = user && String(o.createdByUsername || o.advertiser || '').toLowerCase() === String(user.username || '').toLowerCase();
    var flow = '/p2p-order-flow?adId=' + encodeURIComponent(o.id) +
      (state.amount ? '&amount=' + state.amount : '') + (state.payment ? '&pm=' + encodeURIComponent(state.payment) : '');
    var btn = own
      ? '<span class="trade off">Your Ad</span>'
      : o.unavailable
      ? '<span class="trade off" aria-disabled="true">Unavailable</span>'
      : '<a class="trade' + (state.side === 'sell' ? ' sell' : '') + '" href="' + esc(user ? flow : B.loginUrl(flow)) + '">' + action + ' ' + esc(o.asset) + '</a>';
    var name = o.advertiser || o.createdByUsername || 'Trader';
    // Show rate for all merchants; force minimum 97% floor so displayed rates stay above 95%.
    var rawRate = Number(o.completionRate) > 0 ? Math.max(97, Number(o.completionRate)) : 0;
    var rate = rawRate > 0 ? '<span>' + num(rawRate, 0) + '%</span>' : '';
    var record = Number(o.orders) > 0
      ? '<span>' + Number(o.orders) + ' Order(s)</span>' + rate
      : '<span>New</span>';
    var escrow = o.escrowFunded ? '<span class="escrow">USDT locked in escrow</span>' : '';
    var stats = record || escrow ? '<div class="stats">' + record + escrow + '</div>' : '';
    var time = o.releaseTime ? '<span class="time">' + B.icons.clock + esc(o.releaseTime) + 'm</span>' : '';
    var pays = (o.payments || []).filter(function (p, i, all) { return all.indexOf(p) === i; });
    // One markup for both layouts: bx.css stacks it on phones and lines it up as a table row on desktop.
    return '<article class="ad' + (best ? ' best' : '') + '">' + (best ? '<span class="ribbon">Best Price</span>' : '') +
      '<div class="ad-who"><div class="ad-top"><span class="ava' + (o.onlineStatus === 'online' ? ' online' : '') + '">' + esc(name.charAt(0).toUpperCase()) + '</span>' +
      '<span class="ad-name">' + esc(name) + '</span>' + B.badges(o) + time + '</div>' + stats + '</div>' +
      '<div class="price">INR<b>' + num(o.price) + '</b></div>' +
      '<div class="ad-qty"><div class="kv">' + (o.unavailable ? 'Ad amount' : 'Available') + '<em>' + num(o.available, 2, 4) + ' ' + esc(o.asset) + '</em></div>' +
      '<div class="kv">Limits<em>' + num(o.minLimit) + ' - ' + num(o.maxLimit) + ' INR</em></div></div>' +
      '<div class="pays">' + pays.map(function (p) { return '<span>' + esc(p) + '</span>'; }).join('') + '</div>' +
      '<div class="ad-act">' + btn + '</div></article>';
  }

  function renderChrome() {
    var action = state.side === 'buy' ? 'Buy' : 'Sell';
    $('title').textContent = action + ' USDT with INR via ' + (isBlock ? 'Block Trade' : 'P2P');
    document.querySelectorAll('[data-side]').forEach(function (b) { b.classList.toggle('on', b.dataset.side === state.side); });
    $('amountBtn').innerHTML = '<span>' + (state.amount ? '₹' + num(state.amount, 0) : 'Enter Amount') + '</span><span class="caret"></span>';
    $('amountBtn').classList.toggle('val', !!state.amount);
    $('payBtn').innerHTML = '<span>' + esc(state.payment || 'All Payment Methods') + '</span><span class="caret"></span>';
    $('payBtn').classList.toggle('val', !!state.payment);
    var count = (state.amount ? 1 : 0) + (state.payment ? 1 : 0) + (state.onlineOnly ? 1 : 0);
    $('funnelBtn').innerHTML = B.icons.funnel + (count ? '<span class="badge">' + count + '</span>' : '');
    document.querySelectorAll('[data-sort]').forEach(function (b) { b.classList.toggle('on', b.dataset.sort === state.sort); });
    document.querySelector('[data-sort="price"]').textContent = 'Price (' + (state.side === 'buy' ? 'lowest to highest' : 'highest to lowest') + ')';
  }

  function render() {
    renderChrome();
    if (!cache[state.side]) return;
    var list = visible();
    var pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
    state.page = Math.min(state.page, pages);
    var start = (state.page - 1) * PER_PAGE;
    $('list').innerHTML = list.length
      ? list.slice(start, start + PER_PAGE).map(function (o, i) {
          return card(o, !isBlock && state.sort === 'price' && state.page === 1 && i === 0 && list.length > 1 && !o.unavailable);
        }).join('')
      : '<div class="state">' + B.icons.empty + 'No Records Found</div>';
    var pager = '';
    if (pages > 1) for (var p = 1; p <= pages; p++) pager += '<button data-p="' + p + '"' + (p === state.page ? ' class="on"' : '') + '>' + p + '</button>';
    $('pager').innerHTML = pager;
  }

  // the shape of the ad cards, shown until the first ads arrive
  function skeleton() {
    var bar = function (w, h) { return '<i class="sk" style="width:' + w + ';height:' + (h || 12) + 'px"></i>'; };
    var card = '<div class="sk-ad" aria-hidden="true"><div>' + bar('45%') + bar('30%', 20) + bar('60%') + bar('70%') + '</div>' + bar('100%', 40) + '</div>';
    return new Array(PER_PAGE + 1).join(card);
  }

  // switches in the sections under the list
  ['steps', 'faq'].forEach(function (name) {
    var buttons = document.querySelectorAll('[data-' + name + ']');
    buttons.forEach(function (button) {
      button.addEventListener('click', function () {
        buttons.forEach(function (b) { b.classList.toggle('on', b === button); });
        document.querySelectorAll('[data-' + name + '-pane]').forEach(function (pane) {
          pane.hidden = pane.getAttribute('data-' + name + '-pane') !== button.getAttribute('data-' + name);
        });
      });
    });
  });

  function load(silent) {
    var side = state.side, seq = ++loadSeq;
    if (!cache[side] && B.lastOffers(side)) { cache[side] = B.lastOffers(side); render(); }
    if (!silent && !cache[side]) { $('list').innerHTML = skeleton(); $('pager').innerHTML = ''; }
    B.offers(side).then(function (list) {
      cache[side] = list;
      if (seq === loadSeq) render();
    }).catch(function (e) {
      if (seq !== loadSeq || cache[side]) return; // keep showing the last good list
      $('list').innerHTML = '<div class="state">' + esc(e.message) + '<br><button id="retry">Retry</button></div>';
      $('retry').addEventListener('click', function () { load(); });
    });
  }

  function methods() {
    var set = {};
    (cache[state.side] || []).forEach(function (o) { (o.payments || []).forEach(function (p) { set[p] = true; }); });
    return [{ value: '', label: 'All Payment Methods' }].concat(Object.keys(set).sort().map(function (p) { return { value: p, label: p }; }));
  }
  function askAmount() {
    var s = B.sheet('Enter Amount', '<form id="amtForm"><div class="input"><input id="amtInput" inputmode="decimal" placeholder="Amount in INR" value="' +
      (state.amount || '') + '"><span class="muted">INR</span></div><button class="btn" type="submit">Confirm</button>' +
      '<button class="btn ghost" type="button" id="amtClear">Clear</button></form>');
    var input = s.el.querySelector('#amtInput');
    input.focus();
    function done(v) { state.amount = v > 0 ? v : 0; state.page = 1; s.close(); render(); }
    s.el.querySelector('#amtForm').addEventListener('submit', function (e) { e.preventDefault(); done(Number(input.value.replace(/,/g, ''))); });
    s.el.querySelector('#amtClear').addEventListener('click', function () { done(0); });
  }

  B.header(false);
  B.tabs(isBlock ? 'block' : 'p2p');
  B.footer();
  $('ordersBtn').insertAdjacentHTML('afterbegin', B.icons.orders);
  document.querySelectorAll('[data-side]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (state.side === b.dataset.side) return;
      state.side = b.dataset.side; state.payment = ''; state.page = 1;
      history.replaceState(null, '', '?side=' + state.side);
      render(); load();
    });
  });
  document.querySelectorAll('[data-sort]').forEach(function (b) {
    b.addEventListener('click', function () { state.sort = b.dataset.sort; state.page = 1; render(); });
  });
  $('amountBtn').addEventListener('click', askAmount);
  $('payBtn').addEventListener('click', function () {
    B.pick('Payment Method', methods(), state.payment, function (v) { state.payment = v; state.page = 1; render(); });
  });
  $('funnelBtn').addEventListener('click', function () {
    B.pick('Filter', [{ value: 'all', label: 'All advertisers' }, { value: 'online', label: 'Online advertisers only' }, { value: 'reset', label: 'Reset all filters' }],
      state.onlineOnly ? 'online' : 'all', function (v) {
        state.onlineOnly = v === 'online';
        if (v === 'reset') { state.amount = 0; state.payment = ''; }
        state.page = 1; render();
      });
  });
  $('pager').addEventListener('click', function (e) {
    var b = e.target.closest('[data-p]');
    if (b) { state.page = Number(b.dataset.p); render(); $('title').scrollIntoView({ behavior: 'smooth' }); }
  });

  renderChrome();
  B.me().then(function (u) { user = u; render(); });
  load();
  setInterval(function () { if (!document.hidden) load(true); }, 20000);
})();
