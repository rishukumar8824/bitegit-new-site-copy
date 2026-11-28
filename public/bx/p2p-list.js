/* P2P and Block ad lists. <body data-page="p2p|block"> picks the mode. */
(function () {
  'use strict';
  // Links such as /p2p#orders or /p2p#profile open a tab of the full P2P app.
  // The server never sees the #part, so it is forwarded from here.
  function toFullApp() {
    if (location.pathname !== '/p2p' || location.hash.length < 2) return false;
    location.replace('/p2p-classic' + location.search + location.hash);
    return true;
  }
  if (toFullApp()) return;
  window.addEventListener('hashchange', toFullApp);
  var B = window.BX, esc = B.esc, num = B.num;
  var isBlock = document.body.dataset.page === 'block';
  var BLOCK_MIN_INR = 50000; // an ad counts as a block ad when its minimum order is at least this
  var PER_PAGE = 10;
  var params = new URLSearchParams(location.search);
  var state = { side: params.get('side') === 'sell' ? 'sell' : 'buy', amount: 0, payment: '', onlineOnly: false, sort: 'price', page: 1, panel: null };
  var cache = {}, user = null, loadSeq = 0;
  var $ = function (id) { return document.getElementById(id); };

  function completion(o) { return Number(o.orders) > 0 ? Number(o.completionRate || 0) : -1; }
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
      : state.side === 'buy' && user
      ? '<button type="button" class="trade' + (isOpen(o) ? ' hide' : '') + '" data-open="' + esc(o.id) + '">' + (isOpen(o) ? 'Hide' : 'Buy ' + esc(o.asset)) + '</button>'
      : '<a class="trade' + (state.side === 'sell' ? ' sell' : '') + '" href="' + esc(user ? flow : B.loginUrl(flow)) + '">' + action + ' ' + esc(o.asset) + '</a>';
    var name = o.advertiser || o.createdByUsername || 'Trader';
    var stats = Number(o.orders) > 0
      ? '<span>' + Number(o.orders) + ' Order(s)</span><span>' + num(o.completionRate, 0) + '%</span>'
      : '<span>New · no completed orders yet</span>';
    var time = o.releaseTime ? '<span class="time">' + B.icons.clock + esc(o.releaseTime) + 'm</span>' : '';
    var pays = (o.payments || []).filter(function (p, i, all) { return all.indexOf(p) === i; });
    // One markup for both layouts: bx.css stacks it on phones and lines it up as a table row on desktop.
    return '<article class="ad' + (best ? ' best' : '') + '">' + (best ? '<span class="ribbon">Best Price</span>' : '') +
      '<div class="ad-who"><div class="ad-top"><span class="ava' + (o.onlineStatus === 'online' ? ' online' : '') + '">' + esc(name.charAt(0).toUpperCase()) + '</span>' +
      '<span class="ad-name">' + esc(name) + '</span>' + B.badges(o) + time + '</div><div class="stats">' + stats + '</div></div>' +
      '<div class="price">INR<b>' + num(o.price) + '</b></div>' +
      '<div class="ad-qty"><div class="kv">Available<em>' + num(o.available, 2, 4) + ' ' + esc(o.asset) + '</em></div>' +
      '<div class="kv">Limits<em>' + num(o.minLimit) + ' - ' + num(o.maxLimit) + ' INR</em></div></div>' +
      '<div class="pays">' + pays.map(function (p) { return '<span>' + esc(p) + '</span>'; }).join('') + '</div>' +
      '<div class="ad-act">' + btn + '</div></article>' + (isOpen(o) && !own ? panel(o) : '');
  }

  /* ---------- Buy panel under the chosen ad ---------- */
  function isOpen(o) { return state.side === 'buy' && !!state.panel && state.panel.id === o.id; }
  function panel(o) {
    var d = state.panel, pays = (o.payments || []).filter(function (p, i, all) { return all.indexOf(p) === i; });
    if (pays.indexOf(d.pm) < 0) d.pm = pays[0] || '';
    return '<section class="buy-panel">' +
      '<div class="bp-terms"><h3>Advertiser Terms</h3><p>' + esc(o.terms || o.remark || 'This advertiser has not added extra terms.') + '</p></div>' +
      '<form class="bp-form" novalidate><div class="bp-price">Price <b>' + num(o.price) + ' INR</b></div>' +
      '<label class="bp-field"><span>I will pay</span><input name="pay" inputmode="decimal" autocomplete="off" placeholder="' + num(o.minLimit, 0) + ' - ' + num(o.maxLimit, 0) + '" value="' + esc(d.pay) + '"><button type="button" data-all>All</button><em>INR</em></label>' +
      '<label class="bp-field"><span>I will receive</span><input name="receive" inputmode="decimal" autocomplete="off" placeholder="0" value="' + (Number(d.pay) > 0 ? (d.pay / o.price).toFixed(4) : '') + '"><em>' + esc(o.asset) + '</em></label>' +
      '<label class="bp-field"><span>Payment method</span><select name="pm">' + pays.map(function (p) { return '<option' + (p === d.pm ? ' selected' : '') + '>' + esc(p) + '</option>'; }).join('') + '</select></label>' +
      '<div class="bp-error" role="alert">' + esc(d.error) + '</div>' +
      '<button type="submit" class="trade bp-buy"' + (d.busy ? ' disabled' : '') + '>' + (d.busy ? 'Creating order…' : 'Buy') + '</button>' +
      '<div class="bp-safe">The seller\'s ' + esc(o.asset) + ' is held in escrow until it is released</div></form></section>';
  }
  function openAd() {
    var d = state.panel;
    return d && (cache[state.side] || []).filter(function (o) { return o.id === d.id; })[0];
  }
  function togglePanel(id) {
    if (state.panel && state.panel.busy) return;
    state.panel = state.panel && state.panel.id === id ? null
      : { id: id, pay: state.amount ? String(state.amount) : '', pm: state.payment, error: '', busy: false };
    render();
    var input = state.panel && $('list').querySelector('.bp-form input[name="pay"]');
    if (input) input.focus({ preventScroll: false });
  }
  function panelError(text) {
    state.panel.error = text;
    var el = $('list').querySelector('.bp-error');
    if (el) el.textContent = text;
  }
  function placeOrder(o) {
    var d = state.panel, amount = Number(String(d.pay).replace(/,/g, ''));
    if (d.busy) return;
    if (!(amount > 0)) return panelError('Enter the amount you will pay.');
    if (amount < o.minLimit || amount > o.maxLimit) return panelError('Amount must be between ₹' + num(o.minLimit, 0) + ' and ₹' + num(o.maxLimit, 0) + '.');
    if (amount / o.price > o.available) return panelError('The advertiser does not have that much ' + o.asset + ' available.');
    d.busy = true; d.error = ''; render();
    fetch('/api/p2p/orders', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adId: o.id, paymentMethod: d.pm, fiatAmount: amount }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (data) {
        if (r.status === 401) { location.href = B.loginUrl(location.pathname); return; }
        var order = data.order || data;
        if (!r.ok || !order.id) throw new Error(data.message || 'Order could not be created.');
        location.href = '/p2p-order-flow?orderId=' + encodeURIComponent(order.id);
      }); })
      .catch(function (e) {
        d.busy = false;
        d.error = e instanceof TypeError ? 'Network error. Check your Orders before trying again.' : e.message;
        render();
      });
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
          return card(o, !isBlock && state.sort === 'price' && state.page === 1 && i === 0 && list.length > 1);
        }).join('')
      : '<div class="state">' + B.icons.empty + 'No Records Found</div>';
    var pager = '';
    if (pages > 1) for (var p = 1; p <= pages; p++) pager += '<button data-p="' + p + '"' + (p === state.page ? ' class="on"' : '') + '>' + p + '</button>';
    $('pager').innerHTML = pager;
  }

  function load(silent) {
    var side = state.side, seq = ++loadSeq;
    if (!cache[side] && B.lastOffers(side)) { cache[side] = B.lastOffers(side); render(); }
    if (!silent && !cache[side]) { $('list').innerHTML = '<div class="state"><div class="spin"></div></div>'; $('pager').innerHTML = ''; }
    B.offers(side).then(function (list) {
      cache[side] = list;
      // an open Buy panel is not redrawn under the user's fingers
      if (seq === loadSeq && !(silent && state.panel)) render();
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

  $('list').addEventListener('click', function (e) {
    var open = e.target.closest('[data-open]');
    if (open) return togglePanel(open.dataset.open);
    var o = openAd();
    if (e.target.closest('[data-all]') && o) {
      state.panel.pay = String(Math.floor(Math.min(o.maxLimit, o.available * o.price) * 100) / 100);
      render();
    }
  });
  $('list').addEventListener('input', function (e) {
    var o = openAd(), form = e.target.closest('.bp-form');
    if (!o || !form) return;
    if (e.target.name === 'pm') { state.panel.pm = e.target.value; return; }
    var v = Number(String(e.target.value).replace(/,/g, ''));
    if (e.target.name === 'receive') form.elements.pay.value = v > 0 ? (v * o.price).toFixed(2) : '';
    else form.elements.receive.value = v > 0 ? (v / o.price).toFixed(4) : '';
    state.panel.pay = form.elements.pay.value;
    panelError('');
  });
  $('list').addEventListener('submit', function (e) {
    e.preventDefault();
    var o = openAd();
    if (o) placeOrder(o);
  });

  renderChrome();
  B.me().then(function (u) { user = u; render(); });
  load();
  setInterval(function () { if (!document.hidden) load(true); }, 20000);
})();
