/* Support home (/support). Every row opens something that exists. */
(function () {
  'use strict';
  var B = window.BX, U = window.SPUI, S = window.BXSupport;
  var $ = function (id) { return document.getElementById(id); };
  var user = null;

  B.header();
  $('back').innerHTML = U.icon.back();
  $('close').innerHTML = U.icon.power();
  $('back').addEventListener('click', function () { U.goBack('/'); });
  $('bot').innerHTML = U.botFace(54);
  $('shield').innerHTML = U.icon.shield();
  $('ask').innerHTML = U.icon.headset() + '<span>Ask a question</span>';

  /* ---------- questions by subject ---------- */
  function inSection(name) { return S.faqs.filter(function (f) { return f.section === name; }).map(function (f) { return f.question; }); }
  var tabs = [
    ['Common questions', ['Is my P2P trade protected?', 'When will my deposit appear?', 'Why is my withdrawal pending?', 'How do I stay safe in a P2P trade?', "I can't log in. What should I check?"]],
    ['Account & Identity Verification', inSection('Account & Verification')],
    ['Security', inSection('Security')],
    ['P2P Trading', inSection('P2P Trading')],
    ['Deposit & Withdrawal', inSection('Deposits & Withdrawals')]
  ];
  function showTab(at) {
    [].forEach.call($('faqTabs').children, function (b, i) { b.setAttribute('aria-selected', i === at); b.tabIndex = i === at ? 0 : -1; });
    $('faqList').textContent = '';
    tabs[at][1].forEach(function (question) {
      var index = S.faqs.map(function (f) { return f.question; }).indexOf(question);
      if (index < 0) return;
      var a = U.el('a');
      a.href = '/help?a=' + index;
      a.textContent = question;
      $('faqList').appendChild(a);
    });
  }
  tabs.forEach(function (tab, i) {
    var b = U.el('button');
    b.type = 'button'; b.setAttribute('role', 'tab'); b.textContent = tab[0];
    b.addEventListener('click', function () { showTab(i); });
    b.addEventListener('keydown', function (e) {
      var step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      var next = (i + step + tabs.length) % tabs.length;
      showTab(next); $('faqTabs').children[next].focus();
    });
    $('faqTabs').appendChild(b);
  });
  showTab(0);

  /* ---------- do it yourself ---------- */
  [
    [U.icon.swap, 'P2P order problem', 'Open your order to file an appeal', '/p2p-order-history'],
    [U.icon.person, 'Identity check', 'Check or send your documents', '/kyc'],
    [U.icon.alert, 'Report stolen funds', 'Tell us about money you did not move', '/support/chat'],
    [U.icon.talk, 'Support chats', 'Chat with our team and read replies', '/support/chat']
  ].forEach(function (t) {
    var a = U.el('a', 'sp-tile', t[0]() + '<b></b><span></span>');
    a.href = t[3];
    a.querySelector('b').textContent = t[1];
    a.querySelector('span').textContent = t[2];
    $('tiles').appendChild(a);
  });

  /* ---------- asking ---------- */
  var ready = B.me().then(function (u) {
    user = u;
    if (user) {
      $('greeting').textContent = "Hello! I'm Bitco AI. What do you need help with?";
      $('secureLink').href = '/settings';
    } else $('loginLink').classList.remove('hidden');
  });
  $('ask').addEventListener('click', function () {
    ready.then(function () {
      if (user) return location.assign('/support/chat');
      U.sheet('Log in or continue',
        '<div class="sp-sheet-head"><h3>Log in so we can help you faster</h3><button type="button" class="sp-icon" data-close aria-label="Close">' + U.icon.close() + '</button></div>' +
        '<a class="sp-button sp-big" href="/login?redirect=%2Fsupport%2Fchat">Log In</a><a class="sp-plain" href="/support/chat">Continue as guest</a>');
    });
  });
})();
