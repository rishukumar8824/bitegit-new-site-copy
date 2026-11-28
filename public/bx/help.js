/* Help Center: answer search and the support request chat. */
(function () {
  'use strict';
  var B = window.BX;
  var $ = function (id) { return document.getElementById(id); };
  var POLL_MS = 20000; // the server allows 30 ticket requests per 5 minutes

  B.header();
  B.footer();

  /* ---------- search ---------- */
  var sections = Array.prototype.slice.call(document.querySelectorAll('.hc section'));
  $('search').addEventListener('input', function () {
    var words = this.value.toLowerCase().split(/\s+/).filter(Boolean), found = 0;
    sections.forEach(function (section) {
      var shown = 0;
      section.querySelectorAll('details').forEach(function (d) {
        var text = d.textContent.toLowerCase();
        var match = words.every(function (w) { return text.indexOf(w) >= 0; });
        d.classList.toggle('hidden', !match);
        if (match) shown++;
      });
      section.classList.toggle('hidden', !shown);
      found += shown;
    });
    $('cats').classList.toggle('hidden', words.length > 0);
    $('noResults').classList.toggle('hidden', found > 0);
  });

  /* ---------- support chat ---------- */
  var user = null, ticket = '', busy = false, timer = null, shown = '';

  // One saved request per account, so the next person on this device does not see it.
  function key() { return 'bx_support_ticket:' + (user ? user.username || user.email : 'guest'); }
  function remember(id) {
    ticket = id;
    try { if (id) localStorage.setItem(key(), id); else localStorage.removeItem(key()); } catch (_) {}
  }
  function recall() {
    try { return localStorage.getItem(key()) || ''; } catch (_) { return ''; }
  }
  function note(text) { $('chatNote').textContent = text || ''; }

  function chrome() {
    $('emailRow').classList.toggle('hidden', !!user || !!ticket);
    $('msgs').classList.toggle('hidden', !ticket);
    $('newChat').classList.toggle('hidden', !ticket);
  }

  function draw(messages) {
    var stamp = messages.map(function (m) { return m.id; }).join();
    if (stamp === shown) return;
    shown = stamp;
    var box = $('msgs');
    box.textContent = '';
    messages.forEach(function (m) {
      var mine = m.sender === 'user';
      var item = document.createElement('div');
      item.className = 'hc-msg' + (mine ? ' mine' : '');
      var body = document.createElement('div');
      body.textContent = m.text || (m.image ? 'Photo' : '');
      var meta = document.createElement('small');
      var at = new Date(m.createdAt);
      meta.textContent = (mine ? 'You' : m.senderName || 'Support') +
        (isNaN(at) ? '' : ' · ' + at.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
      item.appendChild(body);
      item.appendChild(meta);
      box.appendChild(item);
    });
    box.scrollTop = box.scrollHeight;
  }

  function refresh() {
    if (!ticket) return Promise.resolve();
    var asked = ticket;
    return B.api('/api/support/ticket/' + encodeURIComponent(asked) + '/messages').then(function (r) {
      if (asked !== ticket) return;
      if (r.ok) return draw(r.data.messages || []);
      if (r.status === 404) {
        remember(''); shown = ''; chrome();
        note('That request is no longer available. Send a new message.');
      }
    });
  }

  function poll() {
    clearInterval(timer);
    timer = setInterval(function () { if (!document.hidden) refresh(); }, POLL_MS);
  }

  function open() {
    $('chat').classList.remove('hidden');
    $('openChat').classList.add('hidden');
    $('openChat').setAttribute('aria-expanded', 'true');
    chrome();
    refresh();
    poll();
  }

  function send(e) {
    e.preventDefault();
    if (busy) return;
    var text = $('text').value.trim(), email = $('email').value.trim();
    if (!text) return note('Write your message first.');
    if (!ticket && !user && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return note('Enter a valid email address.');
    busy = true; $('send').disabled = true; note('');
    var existing = ticket;
    var request = existing
      ? B.api('/api/support/ticket/' + encodeURIComponent(existing) + '/user-reply', { message: text })
      : B.api('/api/support/chat', { message: text, topic: 'Help Center', email: user ? user.email : email, name: user ? user.username : email });
    request.then(function (r) {
      if (!r.ok || (!existing && !r.data.ticketId)) return note(r.data.message || 'Your message could not be sent. Try again.');
      if (!existing) remember(r.data.ticketId);
      $('text').value = '';
      chrome();
      return refresh();
    }).finally(function () { busy = false; $('send').disabled = false; });
  }

  $('chatForm').addEventListener('submit', send);
  $('newChat').addEventListener('click', function () {
    remember(''); shown = ''; $('msgs').textContent = ''; note(''); chrome(); $('text').focus();
  });
  // The saved request depends on who is signed in, so that is known first.
  var ready = B.me().then(function (u) { user = u; ticket = recall(); });
  $('openChat').addEventListener('click', function () {
    $('openChat').disabled = true;
    ready.then(function () { $('openChat').disabled = false; open(); });
  });
  // A request already in progress is shown straight away.
  ready.then(function () { if (ticket || location.hash === '#contact') open(); });
})();
