/*
 * Layout layer for /p2p-order-flow: one page per order state (pending payment,
 * pending release, canceled), the order chat beside it on wide screens, and the
 * two-sided amount panel on Buy. Orders, payments and chat stay in the page script;
 * this only wraps its functions, so it must load right after it.
 */
(function () {
  'use strict';
  var wide = window.matchMedia('(min-width: 900px)');
  var ORDER_SCREENS = ['screen-order-generated', 'screen-transfer', 'screen-canceled'];
  var $ = function (id) { return document.getElementById(id); };

  function status() { return String((currentOrder && currentOrder.status) || '').toUpperCase(); }
  function paid(s) { return s === 'PAID' || s === 'PAYMENT_SENT'; }
  function canceled(s) { return s === 'CANCELLED' || s === 'EXPIRED'; }
  function done(s) { return s === 'RELEASED' || s === 'COMPLETED'; }
  function hasOrder() { return Boolean(currentOrder && currentOrder.id); }
  function activeScreen() { var el = document.querySelector('.screen.active'); return el ? el.id : ''; }
  function say(el, text) { if (el && el.textContent !== text) el.textContent = text; }
  function warn(id, text) { var el = $(id); if (!el) return; say(el, text); el.hidden = !text; }
  function wrap(name, make) { var original = window[name]; if (typeof original === 'function') window[name] = make(original); }

  /* ---------- wording and buttons for each state ---------- */
  function canceledText(s) {
    if (s === 'EXPIRED') return 'The payment time ran out, so this order was canceled.';
    var by = currentOrder.cancelledByRole;
    var mine = by && by === (isSeller ? 'seller' : 'buyer');
    var who = mine ? 'You canceled this order.' : by === 'buyer' ? 'The buyer canceled this order.' : by === 'seller' ? 'The seller canceled this order.' : 'This order has been canceled.';
    var reason = String(currentOrder.cancelReason || '').trim();
    return reason ? who + ' Reason: ' + reason : who;
  }

  function decorate() {
    if (!hasOrder()) { document.body.removeAttribute('data-of-state'); return; }
    var s = status();
    var release = !isSeller && paid(s);
    document.body.setAttribute('data-of-state', release ? 'release' : s.toLowerCase());

    var heading = document.querySelector('#screen-order-generated .page-heading h1');
    var sub = document.querySelector('#screen-order-generated .page-heading .timer-row');
    var dispute = $('ogDisputeBtn');
    if (dispute) dispute.hidden = !release;
    if (release) {
      say(heading, 'Pending for release');
      say(sub, 'Waiting for the seller to confirm your payment and release the crypto.');
      say($('ogCancelBtn'), 'Cancel Order');
      warn('ogWarn', 'Please do not cancel the order unless you have received a refund of your payment.');
    } else if (isSeller && paid(s)) {
      warn('ogWarn', 'Check your own bank or UPI app. Release only after the money has arrived: a screenshot is not proof of payment.');
    } else if (s === 'DISPUTED') {
      warn('ogWarn', 'This order is under appeal. Support will review it. Keep all messages in the order chat.');
    } else if (isSeller && !canceled(s) && !done(s)) {
      warn('ogWarn', 'Do not release the crypto until the payment has arrived in your account.');
    } else {
      warn('ogWarn', '');
    }

    var end = document.querySelector('#screen-canceled .page-heading h1');
    var endSub = document.querySelector('#screen-canceled .page-heading div');
    var again = $('cnAgainCopy');
    if (canceled(s)) {
      say(end, 'Order canceled');
      say(endSub, canceledText(s));
      warn('cnWarn', isSeller
        ? 'This order is closed. Your crypto will not be released for it.'
        : 'Do not send any payment for this order. If you have already paid, open Order Dispute now.');
      say($('orderInquiryBtn'), 'Order Dispute?');
      say($('placeNewOrderBtn'), 'Find Another Merchant');
      if ($('placeNewOrderBtn')) $('placeNewOrderBtn').style.display = '';
    } else if (s === 'DISPUTED') {
      warn('cnWarn', 'This order is under appeal. Support will review it.');
    } else {
      warn('cnWarn', '');
    }
    if (again) {
      again.hidden = !canceled(s) || isSeller;
      again.parentNode.style.display = done(s) ? 'none' : '';
    }
    if (canceled(s) && isSeller) say($('placeNewOrderBtn'), 'Back to P2P');
    // the card shows the other side of the trade
    var other = isSeller ? currentOrder.buyerUsername : currentOrder.sellerUsername;
    if (other) ['ogSellerName', 'tfSellerName', 'cnSellerName'].forEach(function (id) {
      say($(id), other);
      var avatar = $(id.replace('Name', 'Avatar'));
      if (avatar && avatar.firstChild) say(avatar.firstChild, other.charAt(0).toUpperCase());
    });
  }

  /* ---------- chat ---------- */
  function intro() {
    var box = $('chatMessages');
    if (!box || !hasOrder()) return;
    var el = $('cvxChatIntro');
    if (!el) { el = document.createElement('div'); el.id = 'cvxChatIntro'; }
    if (box.firstChild !== el) box.insertBefore(el, box.firstChild);
    var o = currentOrder, s = status();
    var label = canceled(s) ? 'Canceled' : done(s) ? 'Completed' : s === 'DISPUTED' ? 'Under Appeal' : paid(s) ? 'Pending Release' : 'Pending Payment';
    var amount = Number(o.fiatAmount || o.amountInr || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    var html = '<div class="of-card">' + (isSeller
      ? '<em>Important:</em> release only after you see the money in your own account.'
      : 'Order submitted. <em>Important:</em> payment details can differ for every order. Use only the details shown for this order and do not reuse old ones.') +
      ' Keep the chat and payment inside this order.</div>' +
      '<div class="of-card"><b>' + label + '</b><br>Order No. ' + escHtml(o.reference || o.id) +
      '<br><b class="of-buy">' + (isSeller ? 'Sell' : 'Buy') + '</b> ' + escHtml(o.asset || 'USDT') +
      '<br>Quantity ' + Number(o.cryptoAmount || o.assetAmount || 0).toFixed(4) +
      '<br>Amount ' + amount + ' INR<br>Payment Method ' + escHtml(o.paymentMethod || '—') + '</div>';
    if (el.getAttribute('data-html') !== html) { el.setAttribute('data-html', html); el.innerHTML = html; }
  }

  var shownStatus = '';
  function dock(id) {
    var chat = $('screen-chat');
    if (!chat) return;
    var on = wide.matches && hasOrder() && ORDER_SCREENS.indexOf(id) >= 0;
    document.body.classList.toggle('of-docked', on);
    chat.classList.toggle('of-docked', on);
    if (!on) return;
    shownStatus = status();
    chat.style.display = 'flex';
    say($('chatTitle'), (isSeller ? currentOrder.buyerUsername : currentOrder.sellerUsername) || (isSeller ? 'Buyer' : 'Seller'));
    var input = document.querySelector('.chat-input-bar');
    if (input) input.style.display = canceled(status()) ? 'none' : '';
    loadChatMessages();
    intro();
  }

  wrap('appendChatMessage', function (original) { return function (msg) { intro(); return original.apply(this, arguments); }; });
  wrap('_renderChatMessagesList', function (original) { return function () { var r = original.apply(this, arguments); intro(); return r; }; });

  /* ---------- screens ---------- */
  // Waiting for payment and waiting for release each have one page.
  function pick(id) {
    if (!hasOrder() || isSeller) return id;
    if (id === 'screen-order-generated' && isBuyerPendingPaymentStatus(status())) return 'screen-transfer';
    if (id === 'screen-transfer' && (paid(status()) || status() === 'DISPUTED')) return 'screen-order-generated';
    return id;
  }
  wrap('showScreen', function (original) {
    return function (id) {
      if (id === 'screen-chat') {
        original.call(this, id);
        document.body.classList.remove('of-docked');
        var chat = $('screen-chat');
        if (chat) chat.classList.remove('of-docked');
        intro();
        return;
      }
      id = pick(id);
      original.call(this, id);
      decorate();
      dock(id);
    };
  });
  // On wide screens the chat is already on the page.
  wrap('openChat', function (original) {
    return function (previous) {
      if (!wide.matches || !hasOrder()) return original.apply(this, arguments);
      window.showScreen(ORDER_SCREENS.indexOf(previous) >= 0 ? previous : activeScreen() || 'screen-order-generated');
      var input = $('chatInput');
      if (input) input.focus();
    };
  });
  wrap('setupChatForRole', function (original) {
    return function () {
      var r = original.apply(this, arguments);
      intro();
      // a live status change moves the order page along with the chat
      if (document.body.classList.contains('of-docked') && status() !== shownStatus) {
        shownStatus = status();
        setTimeout(function () { applyOrderAndShow(currentOrder, false, ''); }, 0);
      }
      return r;
    };
  });
  ['renderOrderDetails', 'syncBuyerPaidUi', 'setStatusSummaryScreen'].forEach(function (name) {
    wrap(name, function (original) { return function () { var r = original.apply(this, arguments); decorate(); return r; }; });
  });

  wide.addEventListener('change', function () {
    var chat = $('screen-chat');
    if (chat && !wide.matches && chat.classList.contains('of-docked')) chat.style.display = 'none';
    var id = activeScreen();
    if (id) window.showScreen(id);
  });

  // The full-screen chat watches the order itself. On the order pages it is checked here.
  var known = {}; // order id -> the tag of the copy last received
  setInterval(function () {
    var chat = $('screen-chat');
    if (document.hidden || !hasOrder() || (chat && chat.style.display === 'flex' && !chat.classList.contains('of-docked'))) return;
    var s = status(), id = activeScreen();
    if (canceled(s) || done(s) || ORDER_SCREENS.indexOf(id) < 0) return;
    var orderId = currentOrder.id;
    fetch('/api/p2p/orders/' + encodeURIComponent(orderId) + '?known=' + encodeURIComponent(known[orderId] || ''), { credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && data.tag) known[orderId] = data.tag;
        var next = data && (data.order || data);
        if (!next || !next.status || !currentOrder || currentOrder.id !== orderId) return;
        // "paid" already shown here must not go back while the server catches up
        if (isBuyerPendingPaymentStatus(next.status) && !isBuyerPendingPaymentStatus(currentOrder.status)) return;
        if (String(next.status).toUpperCase() === status()) return;
        currentOrder = Object.assign({}, currentOrder, next);
        cacheCurrentOrder();
        applyOrderAndShow(currentOrder, false, '');
      }).catch(function () {});
  }, 5000);

  /* ---------- extra buttons ---------- */
  function on(id, handler, capture) { var el = $(id); if (el) el.addEventListener('click', handler, capture); }
  on('ogDisputeBtn', function () { openDisputeModal(); });
  on('tfHelpBtn', function () { window.openChat('screen-transfer'); });
  // leaving the full-screen chat lands on the page that matches the order's state
  on('chatBackBtn', function () {
    var id = activeScreen();
    if (id && pick(id) !== id) window.showScreen(id);
    else decorate();
  });
  // these run before the page's own handlers
  on('tfBackBtn', function (e) { e.stopImmediatePropagation(); goBack(); }, true);
  on('placeNewOrderBtn', function (e) {
    if (!canceled(status()) && !done(status())) return;
    e.stopImmediatePropagation();
    navTo('/p2p');
  }, true);

  /* ---------- the advertiser's own record, from their real orders ---------- */
  var records = {};
  function showRecord(id) {
    var r = records[id];
    if (!r || !currentAd || currentAd.id !== id) return;
    say($('stat-historical'), 'Buy ' + r.buyOrders + '   Sell ' + r.sellOrders);
    say($('stat-completed'), String(r.completedOrders));
  }
  wrap('renderBuyForm', function (original) {
    return function () {
      var result = original.apply(this, arguments);
      var id = currentAd && currentAd.id;
      if (!id) return result;
      if (records[id] !== undefined) { showRecord(id); return result; }
      records[id] = null;
      fetch('/api/p2p/ads/' + encodeURIComponent(id) + '/reputation', { credentials: 'include' })
        .then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
        .then(function (data) { records[id] = data; showRecord(id); })
        .catch(function () { delete records[id]; });
      return result;
    };
  });

  /* ---------- top bar and the Buy panel ---------- */
  var app = document.querySelector('.app');
  if (app) {
    var nav = document.createElement('nav');
    nav.className = 'of-nav';
    nav.innerHTML = '<img src="/bx/logo-icon.png" alt="Bitcovex"><a href="/bx/buy.html">One-Click Buy</a><a href="/p2p" class="on">P2P</a><a href="/bx/block.html">Block</a><a href="/p2p-order-history">Orders</a>';
    app.insertBefore(nav, app.firstChild);
  }

  var pay = $('buyAmount'), buyScreen = $('screen-buy');
  if (pay && buyScreen) {
    var payBox = pay.parentNode;
    payBox.classList.add('of-pay');
    var field = document.createElement('div');
    field.className = 'of-field';
    field.innerHTML = '<label class="of-field-label" for="buyAmount">I will pay</label>';
    payBox.insertBefore(field, pay);
    field.appendChild(pay);
    pay.placeholder = '0';
    say($('maxBtn'), 'All');
    var receiveBox = document.createElement('div');
    receiveBox.className = 'amount-input-box of-receive';
    receiveBox.innerHTML = '<div class="of-field"><label class="of-field-label" for="buyReceive">I will receive</label><input type="number" inputmode="decimal" id="buyReceive" placeholder="0"></div><div class="inr-max"><span class="inr-label">USDT</span></div>';
    payBox.parentNode.insertBefore(receiveBox, payBox.nextSibling);
    var protect = document.createElement('div');
    protect.className = 'of-protect';
    protect.textContent = "The seller's USDT is held in escrow until it is released";
    buyScreen.appendChild(protect);
    var receive = $('buyReceive');
    var price = function () { return Number(currentAd && currentAd.price) || 0; };
    wrap('calcEquiv', function (original) {
      return function () {
        var r = original.apply(this, arguments);
        if (document.activeElement !== receive) {
          var v = parseFloat(pay.value) || 0;
          receive.value = v && price() ? (v / price()).toFixed(4) : '';
        }
        return r;
      };
    });
    // the page bound its own copy of calcEquiv before the wrap
    pay.addEventListener('input', function () { window.calcEquiv(); });
    $('maxBtn').addEventListener('click', function () { setTimeout(function () { window.calcEquiv(); }, 0); });
    receive.addEventListener('input', function () {
      var v = parseFloat(receive.value) || 0;
      pay.value = v && price() ? (v * price()).toFixed(2) : '';
      window.calcEquiv();
    });
  }
})();
