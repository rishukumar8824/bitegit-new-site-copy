/*
 * "Slide to complete the puzzle", the same card the Android app shows. bitcovexCaptcha() (or
 * BX.captcha()) opens it and resolves with a pass once the server accepts where the piece was
 * dropped; it rejects if the user closes it. Works on any page: it brings its own styles.
 */
(function () {
  'use strict';
  // card geometry, as in the app
  var CARD_W = 340, CARD_H = 386, ART_W = 302, THUMB_W = 81, SIDE = 56;
  var HANDLE_ROOM = ART_W - THUMB_W;
  var ARROW = '<svg width="20" height="16" viewBox="0 0 20 16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 8h17M11.6 2 18.5 8l-6.9 6"/></svg>';
  var CLOSE = '<svg width="27" height="27" viewBox="0 0 27 27" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="13.5" cy="13.5" r="10.5"/><path d="m9.3 9.3 8.4 8.4M17.7 9.3l-8.4 8.4"/></svg>';
  var AGAIN = '<svg width="27" height="27" viewBox="0 0 27 27" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3.6 9.9a10.5 10.5 0 0 1 19.8 0M23.4 17.1a10.5 10.5 0 0 1-19.8 0"/><path d="M20.3 9.4h6.4l-3.2 3.9zM.3 17.6h6.4l-3.2-3.9z" fill="currentColor" stroke="none"/></svg>';
  var MARK = '<svg width="15" height="17" viewBox="0 0 15 17" aria-hidden="true"><defs><linearGradient id="bcxShield" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#FFB347"/><stop offset="1" stop-color="#F7931A"/></linearGradient></defs><path fill="url(#bcxShield)" d="M7.5 0 15 2.9v5.6c0 4.4-3.6 7.1-7.5 8.5C3.6 15.6 0 12.9 0 8.5V2.9z"/><path d="m4.2 8.5 2.5 2.55L11.1 5.8" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var SUCCESS = '<svg class="bcx-tick" width="46" height="46" viewBox="0 0 46 46" aria-hidden="true"><circle class="halo" cx="23" cy="23" r="23"/><circle class="disc" cx="23" cy="23" r="15.6"/><path d="M15.6 23.5 20.7 28.5 30.8 17.9" pathLength="1"/></svg>';

  var CSS =
    '.bcx-cap{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;font-family:Roboto,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-tap-highlight-color:transparent}' +
    '.bcx-dim{position:absolute;inset:0;background:#000;opacity:0;transition:opacity .22s cubic-bezier(.4,0,.2,1)}' +
    '.bcx-cap.on .bcx-dim{opacity:.75}.bcx-cap.gone .bcx-dim{opacity:0;transition-duration:.32s}' +
    '.bcx-fit{position:relative;flex:none}' +
    '.bcx-card{position:absolute;left:0;top:0;width:340px;height:386px;background:#fff;border-radius:4px;overflow:hidden;transform-origin:50% 50%;opacity:0;transform:scale(calc(var(--fit) * .9));transition:opacity .22s,transform .22s cubic-bezier(.4,0,.2,1);color:#29303a;user-select:none;-webkit-user-select:none}' +
    '.bcx-cap.on .bcx-card{opacity:1;transform:scale(var(--fit))}.bcx-cap.gone .bcx-card{opacity:0;transform:scale(calc(var(--fit) * .25));transition:opacity .32s cubic-bezier(.7,0,1,1),transform .32s cubic-bezier(.4,0,.2,1)}' +
    '.bcx-card *{box-sizing:border-box}' +
    '.bcx-card button{font:inherit;border:0;padding:0;margin:0;background:none;min-width:0;min-height:0;cursor:pointer;box-shadow:none}' +
    '.bcx-strip{position:absolute;left:0;top:0;width:100%;height:6px;background:#ff9d2e;z-index:3}' +
    '.bcx-card[data-state=checking] .bcx-strip{background:linear-gradient(90deg,#ff9d9d,#b48ce0)}.bcx-card[data-state=wrong] .bcx-strip{background:#ff5a36}' +
    '.bcx-card[data-state=right] .bcx-strip,.bcx-card[data-state=done] .bcx-strip{background:#39c521}' +
    '.bcx-main{position:absolute;inset:0;transition:opacity .2s}.bcx-card[data-state=done] .bcx-main{opacity:0;pointer-events:none}' +
    '.bcx-slides{position:absolute;left:0;top:0;width:100%;height:334px;overflow:hidden}' +
    '.bcx-body{position:absolute;inset:0;transition:transform .42s cubic-bezier(.4,0,.2,1) .2s}' +
    '.bcx-body.next{transform:translateX(100%)}.bcx-body.old{transform:translateX(-100%);transition:transform .32s cubic-bezier(.4,0,.2,1)}' +
    '.bcx-card .bcx-title{position:absolute;left:0;top:23.5px;width:100%;margin:0;text-align:center;font-size:16px;line-height:19px;font-weight:400;color:#29303a}' +
    '.bcx-art{position:absolute;left:19px;top:60.5px;width:302px;height:201px;border-radius:4px;overflow:hidden;background:#171b24}' +
    '.bcx-art img{position:absolute;display:block;max-width:none;pointer-events:none;-webkit-user-drag:none}' +
    '.bcx-art .bcx-bg{left:0;top:0;width:302px;height:201.333px}.bcx-art .bcx-piece{width:84px;height:84px}' +
    '.bcx-brand{position:absolute;left:0;top:22px;width:100%;text-align:center;color:rgba(255,255,255,.95);font:700 17px/20px Inter,Roboto,-apple-system,sans-serif;letter-spacing:.04em;text-shadow:0 1.5px 6px rgba(0,0,0,.7)}' +
    '.bcx-brand span{color:#ffd21f}.bcx-brand.low{top:172px}' +
    '.bcx-note{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:0 20px;text-align:center;color:#c9ced8;font-size:13px;line-height:19px}' +
    '.bcx-spin{width:26px;height:26px;border-radius:50%;border:2.5px solid rgba(255,255,255,.2);border-top-color:#ff9d2e;animation:bcx-turn .8s linear infinite}@keyframes bcx-turn{to{transform:rotate(360deg)}}' +
    '.bcx-shine{position:absolute;top:0;left:0;width:150px;height:100%;opacity:0;pointer-events:none;background:linear-gradient(117deg,transparent 20%,rgba(255,255,255,.85) 50%,transparent 80%)}' +
    '.bcx-card[data-state=right] .bcx-body:not(.old) .bcx-shine{animation:bcx-shine .75s linear both}@keyframes bcx-shine{0%{opacity:1;transform:translateX(453px)}100%{opacity:1;transform:translateX(-151px)}}' +
    '.bcx-answer{position:absolute;left:0;bottom:0;width:100%;height:29px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:14px;transform:translateY(100%);visibility:hidden;transition:transform .22s cubic-bezier(.4,0,.2,1),visibility 0s .22s;background:#ff5a36}' +
    '.bcx-answer.up{transform:none;visibility:visible;transition:transform .22s cubic-bezier(.4,0,.2,1)}.bcx-answer.good{background:#39c521}' +
    '.bcx-track{position:absolute;left:19px;top:286px;width:302px;height:18px;border-radius:9px;background:#dee3eb}' +
    '.bcx-card .bcx-handle{position:absolute;left:19px;top:270px;width:81px;height:50px;border-radius:25px;display:flex;align-items:center;justify-content:center;background:linear-gradient(#ffa845,#ffa33a,#f6982d);box-shadow:0 1px 3px rgba(0,0,0,.28);cursor:grab;touch-action:none;outline:0}' +
    '.bcx-card .bcx-handle:focus-visible{box-shadow:0 0 0 3px rgba(255,157,46,.45)}.bcx-card .bcx-handle:active{cursor:grabbing}.bcx-card .bcx-handle[aria-disabled=true]{cursor:default}' +
    '.bcx-card .bcx-tool{position:absolute;top:340.5px;width:27px;height:27px;color:#808080;display:flex}' +
    '.bcx-mark{position:absolute;right:19px;top:345px;height:18px;display:flex;align-items:center;font:11.5px/18px Inter,Roboto,-apple-system,sans-serif;color:#8a929c}' +
    '.bcx-mark b{margin:0 3px 0 5px;font-weight:800;color:#4a525c}' +
    '.bcx-done{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;opacity:0;visibility:hidden}' +
    '.bcx-card[data-state=done] .bcx-done{opacity:1;visibility:visible;transition:opacity .24s .12s}' +
    '.bcx-done b{position:absolute;left:0;width:100%;top:196px;text-align:center;font-size:14px;font-weight:400;color:#39c521}' +
    '.bcx-tick{position:absolute;left:147px;top:142px}.bcx-tick .halo{fill:#39c521;opacity:.14}.bcx-tick .disc{fill:#39c521}' +
    '.bcx-tick path{fill:none;stroke:#fff;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:1;stroke-dashoffset:1}' +
    '.bcx-card[data-state=done] .bcx-tick circle{transform-origin:23px 23px;animation:bcx-pop .45s both}.bcx-card[data-state=done] .bcx-tick path{animation:bcx-draw .45s linear forwards}' +
    '@keyframes bcx-pop{from{transform:scale(.4)}}@keyframes bcx-draw{to{stroke-dashoffset:0}}' +
    '.bcx-say{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}';

  function addStyles() {
    if (document.getElementById('bcxCapStyles')) return;
    var style = document.createElement('style');
    style.id = 'bcxCapStyles';
    style.setAttribute('data-theme-aware', ''); // the card keeps its own colours in both site themes
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function call(path, body) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 20000);
    var options = { credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal };
    if (body) { options.method = 'POST'; options.headers = { 'Content-Type': 'application/json' }; options.body = JSON.stringify(body); }
    return fetch(path, options).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, data: data }; });
    }).catch(function () {
      return { ok: false, data: { message: 'Network error. Check your connection and try again.' } };
    }).finally(function () { clearTimeout(timer); });
  }

  function decoded(src) {
    return new Promise(function (resolve, reject) {
      var image = new Image();
      image.onload = function () { resolve(); };
      image.onerror = reject;
      image.src = src;
    });
  }

  // the next puzzle, with its pictures ready to be shown
  function fetchPuzzle() {
    return call('/api/captcha/slider').then(function (r) {
      if (!r.ok || !r.data.background) return { error: (r.data && r.data.message) || 'The puzzle could not load.' };
      return Promise.all([decoded(r.data.background), decoded(r.data.piece)]).then(
        function () { return r.data; },
        function () { return { error: 'The puzzle could not load.' }; });
    });
  }

  var open = null;

  function captcha() {
    if (open) return open;
    addStyles();
    open = new Promise(function (resolve, reject) {
      var before = document.activeElement;
      var root = document.createElement('div');
      root.className = 'bcx-cap';
      root.setAttribute('data-theme-aware', '');
      root.innerHTML = '<div class="bcx-dim"></div><div class="bcx-fit"><div class="bcx-card" role="dialog" aria-modal="true" aria-label="Security check" data-state="loading">' +
        '<div class="bcx-strip"></div><div class="bcx-main"><div class="bcx-slides"></div>' +
        '<button type="button" class="bcx-tool" data-cap="close" aria-label="Close" style="left:18.5px">' + CLOSE + '</button>' +
        '<button type="button" class="bcx-tool" data-cap="again" aria-label="New puzzle" style="left:53.5px">' + AGAIN + '</button>' +
        '<div class="bcx-mark">' + MARK + '<b>BITCOVEX</b><span>Verify</span></div></div>' +
        '<div class="bcx-done">' + SUCCESS + '<b>Verification Success</b></div>' +
        '<p class="bcx-say" role="status"></p></div></div>';
      var fit = root.querySelector('.bcx-fit'), card = root.querySelector('.bcx-card'), slides = root.querySelector('.bcx-slides'), say = root.querySelector('.bcx-say');
      var scale = 1, body = null, puzzle = null, dragged = 0, trail = [], began = 0, shownAt = 0, dragging = false, startX = 0, startAt = 0;
      var state = 'loading', round = 0, closed = false, timers = [];

      function setState(name) { state = name; card.setAttribute('data-state', name); }
      function later(ms, run) { timers.push(setTimeout(function () { if (!closed) run(); }, ms)); }
      function size() {
        scale = Math.min(1, (window.innerWidth - 16) / CARD_W, (window.innerHeight - 16) / CARD_H);
        fit.style.width = CARD_W * scale + 'px';
        fit.style.height = CARD_H * scale + 'px';
        card.style.setProperty('--fit', scale);
        // the card is placed so that, once scaled about its middle, it fills the box
        card.style.left = (CARD_W * scale - CARD_W) / 2 + 'px';
        card.style.top = (CARD_H * scale - CARD_H) / 2 + 'px';
      }

      function leave() {
        closed = true; open = null;
        timers.forEach(clearTimeout);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', size);
        document.documentElement.style.overflow = overflow;
        if (before && before.focus) try { before.focus({ preventScroll: true }); } catch (_) {}
      }
      function dismiss() {
        if (closed) return;
        leave(); root.remove(); reject(new Error('closed'));
      }
      function succeed(token) {
        root.classList.add('gone');
        later(320, function () { leave(); root.remove(); resolve(token); });
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return dismiss(); }
        if (e.key !== 'Tab') return;
        // the page behind stays out of reach while the card is up
        var items = [].slice.call(card.querySelectorAll('.bcx-body:not(.old) .bcx-handle, .bcx-tool'));
        if (!items.length) return;
        var at = items.indexOf(document.activeElement);
        e.preventDefault();
        items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
      }

      function makeBody() {
        var element = document.createElement('div');
        element.className = 'bcx-body';
        element.innerHTML = '<p class="bcx-title">Slide to complete the puzzle</p>' +
          '<div class="bcx-art"><div class="bcx-note"><i class="bcx-spin"></i></div></div>' +
          '<div class="bcx-track"></div>' +
          '<button type="button" class="bcx-handle" role="slider" aria-label="Move the puzzle piece" aria-valuemin="0" aria-valuemax="' + HANDLE_ROOM + '" aria-valuenow="0" aria-disabled="true">' + ARROW + '</button>';
        wire(element.querySelector('.bcx-handle'));
        return element;
      }

      // where the piece's left edge is on the picture
      function pieceLeft() { return puzzle.inset + (ART_W - SIDE - 2 * puzzle.inset) * (dragged / HANDLE_ROOM); }
      function place(next) {
        dragged = Math.max(0, Math.min(HANDLE_ROOM, next));
        var handle = body.querySelector('.bcx-handle');
        handle.style.transform = 'translateX(' + dragged + 'px)';
        handle.setAttribute('aria-valuenow', Math.round(dragged));
        body.querySelector('.bcx-piece').style.left = pieceLeft() - puzzle.margin + 'px';
      }
      function note() { trail.push([Math.round(performance.now() - began), Math.round(pieceLeft() * 100) / 100]); }

      function paint(element, data) {
        var art = element.querySelector('.bcx-art');
        if (data.error) {
          art.innerHTML = '<div class="bcx-note"></div>';
          art.firstChild.textContent = data.error;
          say.textContent = data.error;
          return setState('error');
        }
        puzzle = data; dragged = 0; trail = [];
        // the name sits along the top or the foot of the picture, clear of where the gap can be
        var low = Math.random() < 0.5 ? ' low' : '';
        art.innerHTML = '<img class="bcx-bg" alt="Puzzle picture" draggable="false"><div class="bcx-brand' + low + '">B<span>I</span>TCOVEX</div><img class="bcx-piece" alt="" draggable="false"><i class="bcx-shine"></i><div class="bcx-answer"></div>';
        art.querySelector('.bcx-bg').src = data.background;
        var piece = art.querySelector('.bcx-piece');
        piece.src = data.piece;
        piece.style.top = data.y - data.margin + 'px';
        place(0);
        element.querySelector('.bcx-handle').setAttribute('aria-disabled', 'false');
        shownAt = performance.now();
        setState('sliding');
      }

      // shows a puzzle: the first in place, later ones sliding in from the right
      function show(coming) {
        var mine = ++round;
        var old = body;
        dragging = false;
        if (old) {
          old.querySelector('.bcx-handle').setAttribute('aria-disabled', 'true');
          setState('loading');
        }
        coming = coming || fetchPuzzle();
        var next = makeBody();
        body = next;
        if (old) {
          next.classList.add('next');
          slides.appendChild(next);
          void next.offsetWidth;
          next.classList.remove('next');
          old.classList.add('old');
          later(640, function () { old.remove(); });
        } else slides.appendChild(next);
        puzzle = null;
        coming.then(function (data) { if (!closed && mine === round) paint(next, data); });
      }

      function answer(text, good) {
        var box = body.querySelector('.bcx-answer');
        box.textContent = text;
        box.classList.toggle('good', good);
        box.classList.add('up');
        say.textContent = text;
        return box;
      }

      function submit() {
        var mine = ++round, took = (performance.now() - shownAt) / 1000;
        setState('checking');
        body.querySelector('.bcx-handle').setAttribute('aria-disabled', 'true');
        var asked = performance.now();
        call('/api/captcha/slider/verify', { id: puzzle.id, x: pieceLeft(), trail: trail.slice(-600) }).then(function (r) {
          later(Math.max(0, 250 - (performance.now() - asked)), function () {
            if (mine !== round) return;
            if (r.ok && r.data.ok) {
              setState('right');
              answer(took.toFixed(1) + ' s. Puzzle solved', true);
              later(870, function () {
                setState('done');
                say.textContent = 'Verification Success';
                later(1100, function () { succeed(r.data.token); });
              });
              return;
            }
            setState('wrong');
            var box = answer(r.ok ? 'Please try again' : (r.data.message || 'Please try again'), false);
            var coming = fetchPuzzle();
            later(1000, function () {
              box.classList.remove('up');
              later(200, function () { if (mine === round) show(coming); });
            });
          });
        });
      }

      function wire(handle) {
        function usable() { return state === 'sliding' && body && handle.parentNode === body && puzzle; }
        handle.addEventListener('pointerdown', function (e) {
          if (!usable() || e.button > 0) return;
          e.preventDefault();
          dragging = true; startX = e.clientX; startAt = dragged; began = performance.now(); trail = []; note();
          try { handle.setPointerCapture(e.pointerId); } catch (_) {}
        });
        handle.addEventListener('pointermove', function (e) {
          if (!dragging || !usable()) return;
          place(startAt + (e.clientX - startX) / scale);
          note();
        });
        handle.addEventListener('pointerup', function (e) {
          if (!dragging || !usable()) return;
          dragging = false;
          place(startAt + (e.clientX - startX) / scale);
          note();
          if (dragged > 0) submit();
        });
        handle.addEventListener('pointercancel', function () {
          if (!dragging || !usable()) return;
          dragging = false; place(0);
        });
        // keyboard: arrows move (Shift moves further), Enter checks
        handle.addEventListener('keydown', function (e) {
          var step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (!usable()) { if (step || e.key === 'Enter') e.preventDefault(); return; }
          if (step) {
            e.preventDefault();
            if (!trail.length) { began = performance.now(); note(); }
            place(dragged + step * (e.shiftKey ? 12 : 2)); note();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (trail.length && dragged > 0) { note(); submit(); }
          }
        });
      }

      root.querySelector('.bcx-dim').addEventListener('click', dismiss);
      fit.addEventListener('click', function (e) {
        var button = e.target.closest('[data-cap]');
        if (!button) return;
        if (button.dataset.cap === 'close') return dismiss();
        if (state === 'sliding' || state === 'error') show();
      });
      var overflow = document.documentElement.style.overflow;
      document.documentElement.style.overflow = 'hidden';
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', size);
      size();
      document.body.appendChild(root);
      if (before && before.blur) before.blur();
      void root.offsetWidth;
      root.classList.add('on');
      show();
      body.querySelector('.bcx-handle').focus({ preventScroll: true });
    });
    return open;
  }

  window.bitcovexCaptcha = captcha;
  if (window.BX) window.BX.captcha = captcha;
})();
