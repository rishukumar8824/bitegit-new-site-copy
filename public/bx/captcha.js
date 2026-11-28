/*
 * "Slide to complete the puzzle". BX.captcha() opens it and resolves with a pass
 * once the piece is dropped in the right gap; it rejects if the user closes it.
 */
(function () {
  'use strict';
  var B = window.BX;
  var ARROW = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h15M13 6l6 6-6 6"/></svg>';
  var CLOSE = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9.5"/><path d="m9 9 6 6M15 9l-6 6"/></svg>';
  var AGAIN = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.5-4M4 4v4h4M4 13a8 8 0 0 0 14.5 4M20 20v-4h-4"/></svg>';
  var TICK = '<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m7.5 12.5 3 3 6-6.5"/></svg>';
  var open = null;

  function captcha() {
    if (open) return open;
    open = new Promise(function (resolve, reject) {
      var mask = document.createElement('div');
      mask.className = 'cap-mask';
      mask.innerHTML = '<div class="cap" role="dialog" aria-modal="true" aria-label="Security check">' +
        '<p class="cap-title">Slide to complete the puzzle</p>' +
        '<div class="cap-stage"><img class="cap-bg" alt="Puzzle picture"><img class="cap-piece" alt=""><div class="cap-wait"><div class="spin"></div></div></div>' +
        '<div class="cap-track"><i class="cap-fill"></i><button type="button" class="cap-handle" role="slider" aria-label="Move the puzzle piece" aria-valuemin="0" aria-valuenow="0">' + ARROW + '</button></div>' +
        '<p class="cap-msg" role="status"></p>' +
        '<div class="cap-tools"><button type="button" data-cap="close" aria-label="Close">' + CLOSE + '</button><button type="button" data-cap="again" aria-label="New puzzle">' + AGAIN + '</button></div>' +
        '<div class="cap-done">' + TICK + '<b>Verification Success</b><span></span></div></div>';
      document.body.appendChild(mask);

      var box = mask.querySelector('.cap');
      var bg = mask.querySelector('.cap-bg'), piece = mask.querySelector('.cap-piece');
      var track = mask.querySelector('.cap-track'), handle = mask.querySelector('.cap-handle'), fill = mask.querySelector('.cap-fill');
      var message = mask.querySelector('.cap-msg');
      var puzzle = null, at = 0, trail = [], began = 0, dragging = false, startX = 0, startAt = 0, busy = true, seq = 0, closed = false;

      function finish(token, error) {
        if (closed) return;
        closed = true; open = null;
        document.removeEventListener('keydown', onEscape);
        mask.remove();
        if (token) resolve(token); else reject(error || new Error('closed'));
      }
      function onEscape(e) { if (e.key === 'Escape') finish(); }

      function travel() { return track.clientWidth - handle.offsetWidth; }
      function limit() { return puzzle.width - puzzle.pieceWidth; }
      // at is the piece's position in picture pixels
      function place(next) {
        at = Math.max(0, Math.min(limit(), next));
        var move = travel() * (at / limit());
        handle.style.transform = 'translateX(' + move + 'px)';
        fill.style.width = move + handle.offsetWidth / 2 + 'px';
        piece.style.left = (at / puzzle.width) * 100 + '%';
        handle.setAttribute('aria-valuenow', Math.round(at));
      }
      function note() { trail.push([Math.round(performance.now() - began), Math.round(at * 10) / 10]); }
      function state(name) { box.setAttribute('data-state', name); }

      function load(text) {
        var mine = ++seq;
        busy = true; dragging = false; state('loading');
        message.textContent = text || '';
        B.api('/api/captcha/slider').then(function (r) {
          if (closed || mine !== seq) return;
          if (!r.ok || !r.data.background) {
            state('error');
            message.textContent = (r.data && r.data.message) || 'The puzzle could not load.';
            return;
          }
          puzzle = r.data;
          trail = [];
          piece.style.width = (puzzle.pieceWidth / puzzle.width) * 100 + '%';
          handle.setAttribute('aria-valuemax', limit());
          bg.onload = function () { if (mine !== seq) return; busy = false; state('ready'); place(0); };
          bg.src = puzzle.background;
          piece.src = puzzle.piece;
        });
      }

      function submit() {
        if (busy) return;
        busy = true; state('checking');
        B.api('/api/captcha/slider/verify', { id: puzzle.id, x: at, trail: trail.slice(-600) }).then(function (r) {
          if (closed) return;
          if (r.ok && r.data.ok) {
            var better = r.data.fasterThan;
            mask.querySelector('.cap-done span').textContent = r.data.seconds + 's' + (better != null ? ' · faster than ' + better + '% of recent users' : '');
            state('success');
            return setTimeout(function () { finish(r.data.token); }, 1100);
          }
          if (!r.ok) { state('error'); message.textContent = r.data.message || 'Could not check the puzzle.'; return; }
          state('fail');
          message.textContent = r.data.expired ? 'This puzzle expired.' : 'Not matched. Try the new puzzle.';
          setTimeout(function () { if (!closed) load(message.textContent); }, 900);
        });
      }

      handle.addEventListener('pointerdown', function (e) {
        if (busy) return;
        e.preventDefault();
        dragging = true; startX = e.clientX; startAt = at; began = performance.now(); trail = []; note();
        try { handle.setPointerCapture(e.pointerId); } catch (_) {}
        message.textContent = '';
        state('drag');
      });
      handle.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        place(startAt + ((e.clientX - startX) / travel()) * limit());
        note();
      });
      handle.addEventListener('pointerup', function () {
        if (!dragging) return;
        dragging = false; note(); submit();
      });
      handle.addEventListener('pointercancel', function () { if (dragging) { dragging = false; state('ready'); place(0); } });
      // keyboard: arrows move (Shift moves further), Enter checks
      handle.addEventListener('keydown', function (e) {
        if (busy) return;
        var step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (step) {
          e.preventDefault();
          if (!trail.length) { began = performance.now(); note(); }
          place(at + step * (e.shiftKey ? 12 : 2)); note();
        } else if (e.key === 'Enter' && trail.length) { e.preventDefault(); note(); submit(); }
      });

      mask.addEventListener('click', function (e) {
        var button = e.target.closest('[data-cap]');
        if (!button) return;
        if (button.dataset.cap === 'close') finish(); else load();
      });
      document.addEventListener('keydown', onEscape);
      load();
      handle.focus({ preventScroll: true });
    });
    return open;
  }

  B.captcha = captcha;
})();
