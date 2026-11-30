/* One-Click Buy / Sell: match the entered amount to the best live P2P ad. */
(function () {
  'use strict';
  var B = window.BX, esc = B.esc, num = B.num;
  var $ = function (id) { return document.getElementById(id); };
  var state = { side: 'buy', typed: 'pay', value: 0, payment: '' };
  var cache = {}, user = null, match = null;

  // buy:  pay INR, get USDT.   sell: pay USDT, get INR.
  function payIsInr() { return state.side === 'buy'; }

  function pool() {
    var dir = state.side === 'buy' ? 1 : -1;
    var mine = user ? String(user.username || '').toLowerCase() : '';
    return (cache[state.side] || []).filter(function (o) {
      return o.price > 0 && !o.unavailable && (!state.payment || (o.payments || []).indexOf(state.payment) >= 0) &&
        (!mine || String(o.createdByUsername || '').toLowerCase() !== mine);
    }).sort(function (a, b) { return dir * (a.price - b.price); });
  }
  function amounts(o) {
    var typedInr = (state.typed === 'pay') === payIsInr();
    var inr = typedInr ? state.value : state.value * o.price;
    return { inr: inr, usdt: typedInr ? state.value / o.price : state.value };
  }
  function fits(o) {
    var a = amounts(o);
    return a.inr >= o.minLimit - 0.005 && a.inr <= o.maxLimit + 0.005 && a.usdt <= o.available + 0.00005;
  }
  function round(n, d) { return String(Math.round(n * Math.pow(10, d)) / Math.pow(10, d)); }

  function render() {
    var buy = state.side === 'buy';
    var inr = '<span class="coin inr lg">₹</span>INR', usdt = '<span class="coin lg">₮</span>USDT';
    $('payLabel').textContent = buy ? 'Spend' : 'Sell';
    $('payCur').innerHTML = buy ? inr : usdt;
    $('getCur').innerHTML = buy ? usdt : inr;
    $('methodName').textContent = state.payment || 'All Payment Methods';
    document.querySelectorAll('[data-side]').forEach(function (b) { b.classList.toggle('on', b.dataset.side === state.side); });
    var go = $('goBtn'), rate = $('rate');
    rate.classList.remove('err');
    if (!cache[state.side]) return;
    var list = pool();
    match = state.value > 0 ? list.filter(fits)[0] || null : null;
    var shown = match || list[0];

    if (list.length) {
      var lo = Math.min.apply(null, list.map(function (o) { return payIsInr() ? o.minLimit : o.minLimit / o.price; }));
      var hi = Math.max.apply(null, list.map(function (o) {
        var cap = Math.min(o.maxLimit, o.available * o.price);
        return payIsInr() ? cap : cap / o.price;
      }));
      $('payInput').placeholder = num(lo, 0) + ' - ' + num(hi, 0);
    } else $('payInput').placeholder = '--';
    $('getInput').placeholder = buy ? 'Enter amount' : 'Amount in INR';

    // fill whichever field the user is not typing in
    var other = state.typed === 'pay' ? $('getInput') : $('payInput');
    if (state.value > 0 && match) {
      var a = amounts(match);
      var otherIsInr = state.typed === 'pay' ? !payIsInr() : payIsInr();
      other.value = otherIsInr ? round(a.inr, 2) : round(a.usdt, 4);
    } else other.value = '';

    if (!list.length) { rate.textContent = 'No ads available right now.'; }
    else if (state.value > 0 && !match) { rate.textContent = 'No ad matches this amount. Try another amount or payment method.'; rate.classList.add('err'); }
    else rate.textContent = '1 USDT ≈ ' + num(shown.price) + ' INR';

    var action = buy ? 'Buy' : 'Sell';
    if (!user) { go.textContent = 'Login'; go.disabled = false; }
    else { go.textContent = action + ' USDT'; go.disabled = !match; }
  }

  function load() {
    var side = state.side;
    if (!cache[side] && B.lastOffers(side)) { cache[side] = B.lastOffers(side); render(); }
    B.offers(side).then(function (list) { cache[side] = list; if (side === state.side) render(); })
      .catch(function (e) {
        if (side !== state.side || cache[side]) return;
        $('rate').textContent = e.message; $('rate').classList.add('err');
        $('goBtn').textContent = 'Retry'; $('goBtn').disabled = false;
      });
  }
  function reset() { state.value = 0; state.typed = 'pay'; $('payInput').value = ''; $('getInput').value = ''; }

  B.header(false); B.tabs('buy'); B.footer();
  ['pay', 'get'].forEach(function (which) {
    $(which + 'Input').addEventListener('input', function () {
      this.value = this.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
      state.typed = which; state.value = Number(this.value) || 0; render();
    });
  });
  document.querySelectorAll('[data-side]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (state.side === b.dataset.side) return;
      state.side = b.dataset.side; state.payment = ''; reset();
      $('rate').textContent = 'Loading live price…';
      if (!cache[state.side]) $('goBtn').disabled = true;
      render(); load();
    });
  });
  $('methodBtn').addEventListener('click', function () {
    var set = {};
    (cache[state.side] || []).forEach(function (o) { (o.payments || []).forEach(function (p) { set[p] = true; }); });
    var options = [{ value: '', label: 'All Payment Methods' }].concat(Object.keys(set).sort().map(function (p) { return { value: p, label: p }; }));
    B.pick('Payment Methods', options, state.payment, function (v) { state.payment = v; render(); });
  });
  $('expForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!cache[state.side]) { load(); return; }
    if (!user) { location.href = B.loginUrl('/bx/buy.html'); return; }
    if (!match) return;
    location.href = '/p2p-order-flow?adId=' + encodeURIComponent(match.id) + '&amount=' + round(amounts(match).inr, 2) +
      (state.payment ? '&pm=' + encodeURIComponent(state.payment) : '');
  });

  render();
  B.me().then(function (u) { user = u; render(); });
  load();
  setInterval(function () { if (!document.hidden) load(); }, 20000);
})();
