/*
 * Support chat (/support/chat), the same one the Android app has: Bitco AI first, then a live
 * ticket that goes straight into the Bitcovex admin panel (/api/support/*). A team member is
 * shown as joined only after a real reply from the admin.
 */
(function () {
  'use strict';
  var B = window.BX, U = window.SPUI, S = window.BXSupport;
  var $ = function (id) { return document.getElementById(id); };
  // the app checks for replies every 15 seconds
  var POLL_MS = 15000;
  var OPENING_LINE = 'User requested live agent connection';
  var PHOTO = '📷 Photo';
  var IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+\/]+=*$/;

  var user = null, account = 'guest';
  var ticket = '', agent = '', topic = '', ahead = null;
  var seen = {}, joined = {};
  var loaded = false, opening = null, historyShown = false, askedWhichDeposit = false, typedAt = 0;
  var pendingImage = '', timer = null, session = 0;
  var taught = [];

  /* ---------- saved on this device ---------- */
  function read(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }
  function write(key, value) { try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch (_) {} }
  function readJson(key) { try { var v = JSON.parse(read(key)); return Array.isArray(v) ? v : []; } catch (_) { return []; } }
  // One saved chat per account, so the next person on this device does not see it.
  function ticketKey() { return 'bx_support_ticket:' + account; }
  function pastKey() { return 'bx_support_past:' + account; }
  function memoryKey() { return 'bx_support_memory:' + account; }

  // Pairs each useful reply from the team with what was asked before it, to repeat if asked again.
  function learn(messages) {
    var known = readJson(memoryKey()), asked = [], changed = false;
    messages.forEach(function (m) {
      var text = String(m.text || '').trim();
      if (m.sender === 'user') {
        if (text && !/^(User requested|The user ended|Chat rating)/.test(text)) asked.push(text);
        return;
      }
      if (!asked.length || !S.worthRemembering(text)) return;
      var question = asked.join(' ');
      asked = [];
      if (S.tellingWords(question).length < 2 || known.some(function (k) { return k.a === text && k.q === question; })) return;
      var at = Date.parse(m.createdAt) || Date.now();
      // a newer answer to the same question replaces the older one
      known = known.filter(function (k) { return !(S.sameQuestion(k.q, question) && k.at <= at); });
      known.push({ q: question, a: text, at: at });
      changed = true;
    });
    if (changed) write(memoryKey(), JSON.stringify(known.sort(function (a, b) { return a.at - b.at; }).slice(-40)));
  }

  /* ---------- server ---------- */
  function call(path, body) { return B.api('/api/support' + path, body); }
  function ticketPath(id, rest) { return '/ticket/' + encodeURIComponent(id) + rest; }
  function start(message, image) {
    var body = { message: message, topic: topic || 'General', name: user ? user.username : '', email: user ? user.email : '' };
    if (image) body.image = image;
    return call('/chat', body).then(function (r) {
      if (!r.ok || !r.data.ticketId) throw new Error(r.data.message || 'No ticket was created.');
      return r.data.ticketId;
    });
  }
  function reply(id, message, image) {
    var body = { message: message, name: user ? user.username : '' };
    if (image) body.image = image;
    return call(ticketPath(id, '/user-reply'), body).then(function (r) {
      if (!r.ok) throw new Error(r.data.message || 'Could not send.');
      return r.data.messageId || '';
    });
  }

  /* ---------- the page ---------- */
  function clock(time) { var d = new Date(time); return d.getHours() + ':' + ('0' + d.getMinutes()).slice(-2); }
  function dayStamp(time) {
    var d = new Date(time), two = function (n) { return ('0' + n).slice(-2); };
    return two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + d.toLocaleDateString('en-US', { weekday: 'long' }) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
  }
  function live() { return !!ticket; }
  function nearBottom() { var l = $('list'); return l.scrollHeight - l.scrollTop - l.clientHeight < 120; }
  function toBottom() { var l = $('list'); l.scrollTop = l.scrollHeight; }
  function add(node) {
    $('list').appendChild(node);
    frame();
    toBottom();
    return node;
  }
  function removeAll(selector) { [].forEach.call($('list').querySelectorAll(selector), function (n) { n.remove(); }); }

  function button(label, icon, handler) {
    var b = U.el('button', 'sp-icon', icon);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = label;
    b.addEventListener('click', handler);
    return b;
  }

  var framed = null;
  // the title, the buttons and which of the parts is on screen
  function frame() {
    var isLive = live(), empty = !$('list').children.length;
    $('title').textContent = agent && isLive ? 'Agent ' + agent : isLive ? 'Live chat' : 'Bitco AI';
    if (framed !== isLive) {
      framed = isLive;
      var tools = $('tools');
      tools.textContent = '';
      if (isLive) tools.appendChild(button('End chat', U.icon.power(), askToEnd));
      else {
        tools.appendChild(button('New chat', U.icon.newChat(), newChat));
        tools.appendChild(button('Chat history', U.icon.menu(), showHistory));
      }
    }
    $('historyRow').classList.toggle('hidden', !isLive);
    $('home').classList.toggle('hidden', !(loaded && !isLive && empty));
    $('list').classList.toggle('hidden', !isLive && empty);
    $('assistForm').classList.toggle('hidden', isLive);
    $('liveForm').classList.toggle('hidden', !isLive);
  }

  /* ---------- messages ---------- */
  function picture(src) {
    var img = U.el('img', 'sp-photo');
    img.alt = 'Photo';
    img.src = src;
    img.addEventListener('load', function () { if (nearBottom() || $('list').lastElementChild.contains(img)) toBottom(); });
    return img;
  }
  function dateStamp() {
    if ($('list').querySelector('.sp-date')) return;
    var node = U.el('div', 'sp-date');
    node.textContent = dayStamp(Date.now());
    add(node);
  }
  // what the visitor wrote: a soft bubble while asking Bitco AI, a timed one in the live chat
  function userBubble(text, image, time, assistant) {
    var row, bubble;
    if (assistant) {
      row = U.el('div', 'sp-asked');
      bubble = U.el('div');
      bubble.textContent = text;
      row.appendChild(bubble);
      return row;
    }
    row = U.el('div', 'sp-mine', '<div class="sp-mine-line"><time></time><div class="sp-bubble"></div></div><div class="sp-status" role="status"></div>');
    row.querySelector('time').textContent = clock(time);
    bubble = row.querySelector('.sp-bubble');
    var hasImage = IMAGE.test(image || '');
    if (hasImage) bubble.appendChild(picture(image));
    var words = U.el('span');
    if (text && text !== PHOTO) words.textContent = text;
    else if (!hasImage) words.textContent = 'Photo';
    if (words.textContent) bubble.appendChild(words);
    return row;
  }
  function addUser(text, image) {
    var assistant = !live() && !image;
    if (!live()) dateStamp();
    return add(userBubble(text, image, Date.now(), assistant));
  }
  function adminBubble(text, image, time) {
    var row = U.el('div', 'sp-theirs', '<span class="sp-agent-mark"><img src="/bx/logo.png" alt=""></span><div class="sp-bubble"></div><time></time>');
    row.querySelector('time').textContent = clock(time);
    var bubble = row.querySelector('.sp-bubble');
    if (IMAGE.test(image || '')) bubble.appendChild(picture(image));
    if (text && text !== PHOTO) { var words = U.el('span'); U.richText(words, text); bubble.appendChild(words); }
    return row;
  }
  function agentCard(name, time) {
    var node = U.el('div', 'sp-card-mid', U.agentPicture() + '<h3></h3><span class="sp-note"></span>');
    node.querySelector('h3').textContent = 'Agent ' + name;
    node.querySelector('.sp-note').textContent = name + ' joined the chat · ' + clock(time);
    return node;
  }
  function showWaiting() {
    removeAll('.sp-connecting, .sp-offer');
    add(U.el('div', 'sp-card-mid sp-connecting', U.agentPicture() + '<h3>Waiting for someone from our team</h3><p>Tell us what happened while you wait.</p><div class="sp-queue hidden"></div>'));
    showQueue();
  }
  // shown only when the server has counted the queue
  function showQueue() {
    var box = $('list').querySelector('.sp-queue');
    if (!box) return;
    box.classList.toggle('hidden', !(ahead > 0));
    if (ahead > 0) box.textContent = ahead + (ahead === 1 ? ' request is' : ' requests are') + ' ahead of yours';
  }

  /* ---------- Bitco AI ---------- */
  function offerButtons() {
    var node = U.el('div', 'sp-offer', '<button type="button" class="sp-offer-first">' + U.icon.pencil() + '<span>Open a request</span></button><button type="button">' + U.icon.headset() + '<span>Talk to our team</span></button>');
    node.addEventListener('click', function (e) { if (e.target.closest('button') && !live()) chooseSubject(); });
    return node;
  }

  // "Thinking..." until the answer is there, then it writes itself out behind a cursor.
  function say(produce, offerAgent) {
    var node = U.el('div', 'sp-answer-block',
      '<button type="button" class="sp-think" aria-expanded="false"><i class="sp-mark">' + U.bitcoMark(18, 'sp-face') + '<b></b><b></b><b></b></i><span>Thinking...</span>' + U.icon.down() + '</button>' +
      '<p class="sp-why hidden">Looked for your answer in Bitcovex help articles and your account.</p><div class="sp-words"></div>');
    var head = node.querySelector('.sp-think'), words = node.querySelector('.sp-words'), started = Date.now(), mine = session;
    head.addEventListener('click', function () {
      var open = node.querySelector('.sp-why').classList.toggle('hidden') === false;
      head.setAttribute('aria-expanded', open);
      head.classList.toggle('open', open);
    });
    words.setAttribute('aria-hidden', 'true');
    add(node);
    Promise.resolve(typeof produce === 'function' ? produce() : produce).then(function (text) {
      setTimeout(function () {
        var thought = Math.round((Date.now() - started) / 1000), shown = 0, length = U.plainLength(text);
        var writing = setInterval(function () {
          if (mine !== session || !node.isConnected) return clearInterval(writing);
          var follow = nearBottom();
          shown = Math.min(length, shown + 2);
          words.textContent = '';
          U.richText(words, text, shown);
          if (shown < length) words.appendChild(document.createTextNode(' ❙'));
          else {
            clearInterval(writing);
            words.removeAttribute('aria-hidden');
            head.querySelector('.sp-mark').remove();
            head.querySelector('span').textContent = 'Thought for ' + thought + 's';
            node.appendChild(marks(text));
            if (offerAgent && !live()) add(offerButtons());
          }
          if (follow) toBottom();
        }, 22);
      }, Math.max(0, 2400 - (Date.now() - started)));
    });
  }
  // copy, helpful, not helpful
  function marks(text) {
    var row = U.el('div', 'sp-marks'), votes = [];
    row.appendChild(button('Copy', U.icon.copy(), function () {
      if (navigator.clipboard) navigator.clipboard.writeText(text.replace(/<\/?b>/g, '')).catch(function () {});
    }));
    [['Helpful', U.icon.like()], ['Not helpful', U.icon.dislike()]].forEach(function (v) {
      var b = button(v[0], v[1], function () {
        var on = !b.classList.contains('on');
        votes.forEach(function (other) { other.classList.remove('on'); other.setAttribute('aria-pressed', 'false'); });
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on);
      });
      b.setAttribute('aria-pressed', 'false');
      votes.push(b);
      row.appendChild(b);
    });
    return row;
  }

  function requestAgent() {
    if (!live()) say('Choose one of the buttons below and our team will follow up on your issue.', true);
  }
  function depositAnswer() {
    return B.api('/api/deposits?limit=3').then(function (r) {
      if (r.status === 401) return 'Please log in to see your deposits.';
      var list = r.data.deposits;
      if (!r.ok || !Array.isArray(list)) return 'I could not read your deposits just now. Please try again.';
      if (!list.length) return 'I do not see any deposit request on your account yet.';
      return 'Your latest deposits:\n' + list.slice(0, 3).map(function (d) {
        var status = String(d.status || '').toLowerCase();
        var state = /^(approved|sent|completed|complete|success)$/.test(status) ? 'Completed' : /^(rejected|cancelled|canceled|failed)$/.test(status) ? 'Rejected' : 'Pending';
        return '• <b>' + d.amount + ' ' + (d.currency || d.coin || 'USDT') + '</b> ' + (d.network || '') + ' - ' + state + ' (' + String(d.createdAt || '').slice(0, 10) + ')';
      }).join('\n');
    });
  }
  function identityAnswer() {
    return B.api('/api/p2p/kyc/status').then(function (r) {
      if (r.status === 401) return 'Please log in to see your identity verification status.';
      var status = r.ok && r.data.kyc ? String(r.data.kyc.status || '').toUpperCase() : '';
      return {
        VERIFIED: 'Your identity is <b>verified</b>.',
        PENDING_REVIEW: 'Your identity documents are <b>under review</b>.',
        REJECTED: 'Your verification was <b>not accepted</b>. You can submit again from Identity Verification.',
        NOT_SUBMITTED: 'You have not submitted identity verification yet.'
      }[status] || 'I could not read your verification status just now. Please try again.';
    });
  }
  function answer(question) {
    var result = S.decide(question, { askedWhichDeposit: askedWhichDeposit, taught: taught, memory: readJson(memoryKey()) });
    askedWhichDeposit = !!result.askDeposit;
    if (result.kind === 'agent') return requestAgent();
    if (result.kind === 'deposits') return say(function () { return user ? depositAnswer() : 'Please log in to see your deposits.'; });
    if (result.kind === 'identity') return say(function () { return user ? identityAnswer() : 'Please log in to see your identity verification status.'; });
    if (result.kind === 'past') {
      var day = new Date(result.past.at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      return say('You asked about this before. On <b>' + day + '</b> our team replied:\n\n' + result.past.a + '\n\nIf things have changed since then, talk to our team again.', true);
    }
    say(result.text, result.offerAgent);
  }
  function ask(question) {
    addUser(question, '');
    answer(question);
  }

  /* ---------- the live ticket ---------- */
  // Adds the messages not shown yet; a team member counts as joined once they have really replied.
  function show(data, includeMine) {
    var messages = data.messages || [], replied = false, follow = nearBottom();
    learn(messages);
    messages.forEach(function (m) {
      if (seen[m.id]) return;
      seen[m.id] = true;
      var time = Date.parse(m.createdAt) || Date.now();
      if (m.sender === 'user') {
        // the automatic "connect me" line that opened the ticket is not the visitor's own words
        if (includeMine && m.text !== OPENING_LINE) add(userBubble(m.text, m.image, time, false));
        return;
      }
      var name = S.agentName(ticket + '|' + (m.senderName || 'Support Agent'));
      agent = name;
      removeAll('.sp-connecting');
      if (!joined[name]) { joined[name] = true; add(agentCard(name, time)); }
      add(adminBubble(m.text, m.image, time));
      replied = true;
    });
    ahead = data.queuePosition ? data.queuePosition - 1 : null;
    showQueue();
    if (replied) call(ticketPath(ticket, '/read'), {});
    if (replied && follow) toBottom();
    frame();
  }
  function keepTicket(id) {
    ticket = id;
    write(ticketKey(), id);
    schedule(POLL_MS);
    frame();
  }
  // the chat moves to history and the next message starts fresh
  function forgetTicket(id) {
    var past = readJson(pastKey()).filter(function (p) { return p !== id; });
    write(pastKey(), JSON.stringify(past.concat(id).slice(-3)));
    write(ticketKey(), null);
    ticket = ''; agent = ''; ahead = null; seen = {}; joined = {};
    clearTimeout(timer);
    removeAll('.sp-connecting');
    frame();
  }
  function schedule(wait) {
    clearTimeout(timer);
    if (ticket) timer = setTimeout(refresh, wait);
  }
  var reading = false;
  function refresh() {
    var id = ticket;
    if (!id || reading) return;
    if (document.hidden && loaded) return schedule(POLL_MS);
    reading = true;
    call(ticketPath(id, '/messages')).then(function (r) {
      reading = false;
      if (id !== ticket) return schedule(POLL_MS);
      if (r.status === 404) { forgetTicket(id); loaded = true; return frame(); }
      if (!r.ok) return schedule(r.status === 429 ? 60000 : POLL_MS);
      // the first read of a saved chat also brings back what the visitor wrote
      var first = !loaded;
      show(r.data, first);
      loaded = true;
      var status = String(r.data.status || '').toUpperCase();
      if (status === 'CLOSED' || status === 'RESOLVED') {
        forgetTicket(id);
        return say('This chat was closed by our team. How else can I help?');
      }
      if (first && !agent) showWaiting();
      schedule(POLL_MS);
      frame();
    });
  }

  // opens a ticket; until it is open nothing else opens a second one
  function openTicket(message, image) {
    opening = start(message, image).then(function (id) {
      opening = null;
      keepTicket(id);
      showWaiting();
      refresh();
    }, function (error) {
      opening = null;
      throw error;
    });
    return opening;
  }
  function connectAgent() {
    if (opening || live()) return;
    openTicket(OPENING_LINE, '').catch(function () {
      say('Could not connect just now. Please try again.', true);
    });
  }

  // sends one message to the team, opening a ticket if there is none yet
  function deliver(row, text, image) {
    var status = row.querySelector('.sp-status');
    status.textContent = 'Sending…';
    var open = ticket;
    if (!open && opening) {
      var later = function () { deliver(row, text, image); };
      return opening.then(later, later);
    }
    var request = open
      ? reply(open, text === PHOTO ? '' : text, image).then(function (id) { if (id) seen[id] = true; })
      : openTicket(text, image);
    return request.then(function () { status.textContent = 'Sent'; }, function (error) {
      status.textContent = '';
      var again = U.el('button', 'sp-retry', '<span></span> <b>Retry</b>');
      again.type = 'button';
      again.querySelector('span').textContent = error && /image/i.test(error.message) ? error.message : 'Failed to send.';
      again.addEventListener('click', function () { deliver(row, text, image); });
      status.appendChild(again);
    });
  }
  function sendToTeam(text, image) {
    var row = add(userBubble(text, image, Date.now(), false));
    deliver(row, text, image);
  }

  function submit(input) {
    var text = input.value.trim(), image = pendingImage;
    if (!loaded || (!text && !image)) return;
    input.value = '';
    clearPhoto();
    // before a ticket, words go to Bitco AI; a photo can only go to the team
    if (!live() && !image) ask(text);
    else { if (!live()) dateStamp(); sendToTeam(text || PHOTO, image); }
    ready();
  }

  /* ---------- history, new chat, subjects, ending ---------- */
  function newChat() {
    session += 1;
    $('list').textContent = '';
    historyShown = false; askedWhichDeposit = false;
    frame();
  }
  function showHistory() {
    if (historyShown) return;
    historyShown = true;
    var past = readJson(pastKey()).filter(Boolean);
    if (!past.length) return say('There are no earlier chats saved on this device.');
    var mine = session;
    Promise.all(past.map(function (id) { return call(ticketPath(id, '/messages')); })).then(function (answers) {
      if (mine !== session) return;
      var older = [];
      answers.forEach(function (r) {
        (r.ok && r.data.messages || []).forEach(function (m) {
          if (m.text === OPENING_LINE) return;
          var time = Date.parse(m.createdAt) || Date.now();
          older.push(m.sender === 'user' ? userBubble(m.text, m.image, time, false) : adminBubble(m.text, m.image, time));
        });
      });
      if (!older.length) { historyShown = false; return say('Earlier chats could not be loaded. Please try again.'); }
      var list = $('list'), top = list.firstChild;
      older.forEach(function (n) { list.insertBefore(n, top); });
      frame();
      list.scrollTop = 0;
    });
  }

  // a subject, then what about it
  function chooseSubject() {
    var s = U.sheet('What is it about?', '<h4>What is it about?</h4><div class="sp-options"></div>');
    var box = s.el.querySelector('.sp-options'), group = null;
    function draw(labels) {
      box.textContent = '';
      labels.forEach(function (label) {
        var b = U.el('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', function () {
          if (!group) {
            var next = S.subjects.filter(function (g) { return g[0] === label; })[0];
            if (next[1].length) { group = next; return draw(next[1]); }
          }
          s.remove();
          if (live() || opening || !loaded) return;
          topic = group ? group[0] + ' - ' + label : label;
          addUser(topic, '');
          connectAgent();
        });
        box.appendChild(b);
      });
      box.scrollTop = 0;
      var first = box.querySelector('button');
      if (first) first.focus({ preventScroll: true });
    }
    draw(S.subjects.map(function (g) { return g[0]; }));
  }

  function askToEnd() {
    var s = U.sheet('End chat', '<div class="sp-sheet-head"><h3>End this chat?</h3><button type="button" class="sp-icon" data-close aria-label="Close">' + U.icon.close() + '</button></div>' +
      '<p>You can read it later under Earlier chats.</p><button type="button" class="sp-button sp-big" data-end>End chat</button><button type="button" class="sp-outline sp-big" data-close>Keep chatting</button>');
    s.el.querySelector('[data-end]').addEventListener('click', function () {
      var id = ticket;
      s.remove();
      if (!id) return;
      // the team is told, the chat moves to history, and the next visit starts fresh
      reply(id, 'The user ended the chat.', '').catch(function () {});
      forgetTicket(id);
      rate(id);
    });
  }
  function leaveChat() { location.assign('/support'); }
  function rate(id) {
    var stars = 0;
    var s = U.sheet('Rate our service', '<div class="sp-sheet-head"><h3>Rate our help</h3><button type="button" class="sp-icon" data-close aria-label="Close">' + U.icon.close() + '</button></div>' +
      '<p>Your rating goes to our team with this chat.</p><div class="sp-stars" role="radiogroup" aria-label="Rating"></div>' +
      '<label class="sp-feedback"><textarea maxlength="99" placeholder="Tell us how it went (optional)" aria-label="Your comment"></textarea><span>0/99</span></label>' +
      '<button type="button" class="sp-button sp-big" data-submit disabled>Submit</button>', leaveChat);
    var row = s.el.querySelector('.sp-stars'), send = s.el.querySelector('[data-submit]'), words = s.el.querySelector('textarea');
    [1, 2, 3, 4, 5].forEach(function (n) {
      var b = U.el('button', '', U.icon.star());
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', 'false');
      b.setAttribute('aria-label', n + (n > 1 ? ' stars' : ' star'));
      b.addEventListener('click', function () {
        stars = n;
        send.disabled = false;
        [].forEach.call(row.children, function (c, i) { c.classList.toggle('on', i < n); c.setAttribute('aria-checked', i === n - 1); });
      });
      row.appendChild(b);
    });
    words.addEventListener('input', function () { s.el.querySelector('.sp-feedback span').textContent = words.value.length + '/99'; });
    send.addEventListener('click', function () {
      if (!stars) return;
      send.disabled = true;
      var note = words.value.trim();
      reply(id, 'Chat rating: ' + stars + '/5' + (note ? ' - ' + note : ''), '').catch(function () {}).then(leaveChat);
    });
  }

  /* ---------- photos ---------- */
  // Downscales and JPEG-compresses a picked photo to a small data URL.
  function compress(image) {
    var px = 600, quality = 0.75, tries = 0, canvas = document.createElement('canvas'), out;
    for (;;) {
      var ratio = Math.min(px / image.naturalWidth, px / image.naturalHeight, 1);
      canvas.width = Math.max(1, Math.floor(image.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.floor(image.naturalHeight * ratio));
      var g = canvas.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(image, 0, 0, canvas.width, canvas.height);
      out = canvas.toDataURL('image/jpeg', quality);
      tries += 1;
      if (out.length * 0.75 <= 60 * 1024 || tries >= 6 || quality <= 0.25) return out;
      if (px > 300) px = Math.floor(px * 0.75);
      quality = Math.max(0.25, quality - 0.1);
    }
  }
  function clearPhoto() {
    pendingImage = '';
    $('photo').value = '';
    $('pending').classList.add('hidden');
    $('pendingImage').removeAttribute('src');
    ready();
  }
  function pickPhoto(file) {
    if (!file) return;
    $('pending').classList.remove('hidden');
    $('pendingImage').removeAttribute('src');
    $('pendingText').textContent = 'Preparing photo…';
    var url = URL.createObjectURL(file), image = new Image();
    image.onload = function () {
      URL.revokeObjectURL(url);
      pendingImage = compress(image);
      $('pendingImage').src = pendingImage;
      $('pendingText').textContent = 'Photo ready';
      ready();
    };
    image.onerror = function () {
      URL.revokeObjectURL(url);
      $('pendingText').textContent = 'That file could not be read as a photo.';
      pendingImage = '';
      ready();
    };
    image.src = url;
  }

  // the send buttons light up when there is something to send
  function ready() {
    $('assistSend').classList.toggle('on', !!($('assistText').value.trim() || pendingImage));
  }

  /* ---------- wiring ---------- */
  B.header();
  [].forEach.call(document.querySelectorAll('[data-back]'), function (b) {
    b.innerHTML = U.icon.back();
    b.addEventListener('click', function () { U.goBack('/support'); });
  });
  $('introMark').innerHTML = U.bitcoMark(66);
  $('historyRow').innerHTML = U.icon.clock() + '<span>Earlier chats</span>';
  $('historyRow').addEventListener('click', showHistory);
  $('pendingRemove').innerHTML = U.icon.close();
  $('pendingRemove').addEventListener('click', clearPhoto);
  [].forEach.call(document.querySelectorAll('[data-attach]'), function (b) {
    b.innerHTML = U.icon.clip();
    b.addEventListener('click', function () { $('photo').click(); });
  });
  $('photo').addEventListener('change', function () { pickPhoto(this.files && this.files[0]); });
  $('assistSend').innerHTML = U.icon.up();
  $('liveSend').innerHTML = U.icon.send();
  $('assistForm').addEventListener('submit', function (e) { e.preventDefault(); submit($('assistText')); });
  $('assistText').addEventListener('input', ready);
  $('assistText').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit($('assistText')); }
  });
  $('liveForm').addEventListener('submit', function (e) { e.preventDefault(); submit($('liveText')); });
  $('liveText').addEventListener('input', function () {
    // lets the admin panel show that the visitor is typing
    if (ticket && Date.now() - typedAt > 4000) { typedAt = Date.now(); call(ticketPath(ticket, '/typing'), {}); }
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && ticket) { clearTimeout(timer); refresh(); } });

  // the start page: ways to get help, or example questions
  [
    ['Problem with a P2P order', 'See what to do and how to appeal', function () { ask('What if there is a problem with an order?'); }],
    ['Identity check', 'See where your verification stands', function () { ask('Check my Identity Verification status'); }],
    ['Money moved without you', 'Tell our team straight away', chooseSubject],
    ['Talk to our team', 'Open a request and read the replies', chooseSubject]
  ].forEach(function (t, i) {
    var b = U.el('button', 'sp-tile', U.helpIcon(i) + '<b></b><span></span>');
    b.type = 'button';
    b.querySelector('b').textContent = t[0];
    b.querySelector('span').textContent = t[1];
    b.addEventListener('click', function () { if (loaded) t[2](); });
    $('homeTiles').appendChild(b);
  });
  ['Check my deposit status', 'How long does a USDT deposit take to arrive?', 'Why is my withdrawal pending?', 'How do I stay safe in a P2P trade?'].forEach(function (q) {
    var b = U.el('button');
    b.type = 'button';
    b.textContent = q;
    b.addEventListener('click', function () { if (loaded) ask(q); });
    $('homeExamples').appendChild(b);
  });
  [['Examples', true], ['Support', false]].forEach(function (s) {
    var b = U.el('button', s[1] ? '' : 'on');
    b.type = 'button';
    b.textContent = s[0];
    b.setAttribute('aria-pressed', !s[1]);
    b.addEventListener('click', function () {
      [].forEach.call($('homeSwitch').children, function (c) { c.classList.toggle('on', c === b); c.setAttribute('aria-pressed', c === b); });
      $('homeExamples').classList.toggle('hidden', !s[1]);
      $('homeHelp').classList.toggle('hidden', s[1]);
    });
    $('homeSwitch').appendChild(b);
  });

  /* ---------- opening ---------- */
  // What another page asked this chat to do (a P2P appeal). Read once.
  function takeEntry() {
    var entry = null;
    try {
      entry = JSON.parse(sessionStorage.getItem('bx_support_entry'));
      sessionStorage.removeItem('bx_support_entry');
    } catch (_) {}
    return entry && entry.message && Date.now() - entry.at < 10 * 60 * 1000 ? entry : null;
  }

  function openChat(entry, firstQuestion) {
    $('intro').classList.add('hidden');
    $('talk').classList.remove('hidden');
    frame();
    var begin = function () {
      if (entry) {
        topic = entry.topic || 'P2P appeal';
        dateStamp();
        sendToTeam(entry.message, '');
      } else if (firstQuestion) {
        if (live()) sendToTeam(firstQuestion, ''); else ask(firstQuestion);
      }
    };
    // an open ticket is resumed with its history
    var saved = read(ticketKey());
    if (!saved) { loaded = true; frame(); return begin(); }
    ticket = saved;
    frame();
    refresh();
    var waiting = setInterval(function () { if (loaded) { clearInterval(waiting); setTimeout(begin, 300); } }, 150);
  }

  call('/answers').then(function (r) {
    if (r.ok && Array.isArray(r.data.answers)) { taught = r.data.answers; write('bx_support_taught', JSON.stringify(taught)); }
  });
  taught = readJson('bx_support_taught');

  B.me().then(function (u) {
    user = u;
    account = u ? u.username || u.email : 'guest';
    var entry = takeEntry();
    // the welcome page is for the first visit only; an appeal or an open chat goes straight in
    if (entry || read('bx_support_intro') || read(ticketKey())) return openChat(entry);
    $('intro').classList.remove('hidden');
    var done = function (question) { write('bx_support_intro', '1'); openChat(null, question); };
    ['Check my deposit status', 'Check my Identity Verification status', 'Help with P2P Trading'].forEach(function (q) {
      var b = U.el('button');
      b.type = 'button';
      b.textContent = q;
      b.addEventListener('click', function () { done(q); });
      $('introChips').appendChild(b);
    });
    $('introGo').addEventListener('click', function () { done($('introText').value.trim()); });
  });
})();
