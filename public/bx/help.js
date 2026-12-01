/* Help Center (/help): search, topics, and one article at /help?a=<number>. */
(function () {
  'use strict';
  // the old page kept its support chat here
  if (location.hash === '#contact') return location.replace('/support/chat');
  var B = window.BX, U = window.SPUI, S = window.BXSupport;
  var $ = function (id) { return document.getElementById(id); };

  B.header();
  B.footer();
  $('back').innerHTML = U.icon.back();
  $('again').innerHTML = U.icon.again();
  $('glass').innerHTML = U.icon.search();

  var asked = new URLSearchParams(location.search).get('a');
  var article = asked !== null && S.faqs[Number(asked)];
  $('back').addEventListener('click', function () { U.goBack(article ? '/help' : '/support'); });
  $('again').addEventListener('click', function () {
    if (article) return location.assign('/help');
    $('search').value = ''; search(); window.scrollTo(0, 0);
  });

  // words in an answer that lead somewhere on the website
  var LINKS = {
    'How do I create a Bitcovex account?': [['Sign Up', '/signup']],
    "I can't log in. What should I check?": [['reset it', '/forgot-password']],
    'How do I verify my identity?': [['Identity Verification', '/kyc']],
    'When will my deposit appear?': [['Wallet history', '/wallet?page=history']],
    'Why is my withdrawal pending?': [['Wallet history', '/wallet?page=wdhistory']],
    'What if there is a problem with an order?': [['My Orders', '/p2p-order-history']],
    'How do I post my own ad?': [['P2P Advertiser Program', '/merchant']]
  };
  function link(question) { return '/help?a=' + S.faqs.indexOf(S.faqs.filter(function (f) { return f.question === question; })[0]); }
  function row(text, href, className, mark) {
    var a = U.el('a', className);
    a.href = href;
    var words = U.el('span');
    words.textContent = text;
    a.appendChild(words);
    if (mark) a.insertAdjacentHTML('beforeend', mark);
    return a;
  }
  function card(title, rows) {
    var box = U.el('div', 'sp-card');
    if (title) { var h = U.el('h3'); h.textContent = title; box.appendChild(h); }
    rows.forEach(function (r) { box.appendChild(r); });
    return box;
  }

  if (article) {
    document.title = article.question + ' | Bitcovex Help Center';
    $('home').classList.add('hidden');
    $('article').classList.remove('hidden');
    $('section').textContent = article.section;
    $('question').textContent = article.question;
    var text = article.answer, box = $('answer');
    (LINKS[article.question] || []).forEach(function (l) {
      var at = text.indexOf(l[0]);
      if (at < 0) return;
      box.appendChild(document.createTextNode(text.slice(0, at)));
      box.appendChild(row(l[0], l[1], 'sp-orange'));
      text = text.slice(at + l[0].length);
    });
    box.appendChild(document.createTextNode(text));
    return;
  }

  [
    [U.icon.shield, 'Change login password', '/forgot-password'],
    [U.icon.person, 'Identity Verification', '/kyc'],
    [U.icon.sheet, 'Deposit & withdrawal history', '/wallet?page=history'],
    [U.icon.talk, 'Support chat', '/support/chat'],
    [U.icon.shield, 'Account security settings', '/settings']
  ].forEach(function (a) {
    var item = row(a[1], a[2], 'sp-action', '<i>→</i>');
    item.insertAdjacentHTML('afterbegin', a[0]());
    $('account').appendChild(item);
  });

  [
    ['Getting Started', ['How do I create a Bitcovex account?', 'How do I verify my identity?', 'When will my deposit appear?', 'How do I stay safe in a P2P trade?']],
    ['Top Articles', ['Is my P2P trade protected?', 'Why is my withdrawal pending?', 'What if there is a problem with an order?', 'How do I post my own ad?']]
  ].forEach(function (list) {
    var h = U.el('h2', 'sp-label');
    h.textContent = list[0];
    $('lists').appendChild(h);
    $('lists').appendChild(card('', list[1].map(function (q) { return row(q, link(q), 'sp-big-row'); })));
  });

  S.faqs.map(function (f) { return f.section; }).filter(function (s, i, all) { return all.indexOf(s) === i; }).forEach(function (section) {
    $('topics').appendChild(card(section, S.faqs.filter(function (f) { return f.section === section; }).map(function (f) {
      return row(f.question, link(f.question), 'sp-topic', U.icon.next());
    })));
  });

  function search() {
    var words = $('search').value.toLowerCase().split(' ').filter(Boolean);
    $('found').classList.toggle('hidden', !words.length);
    $('browse').classList.toggle('hidden', !!words.length);
    if (!words.length) return;
    var found = S.faqs.filter(function (f) {
      var text = (f.question + ' ' + f.answer).toLowerCase();
      return words.every(function (w) { return text.indexOf(w) >= 0; });
    });
    $('foundList').textContent = '';
    if (!found.length) $('foundList').appendChild(row('No answer found. Ask our team instead.', '/support/chat', 'sp-none'));
    found.forEach(function (f) { $('foundList').appendChild(row(f.question, link(f.question), 'sp-big-row')); });
  }
  $('search').addEventListener('input', search);
  search();
})();
