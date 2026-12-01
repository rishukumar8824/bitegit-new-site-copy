/*
 * Email boxes marked data-email-suggest: after "@" a list of common mail
 * providers drops down, and a round button clears the box.
 * Self-contained so pages outside /bx can use it too.
 */
(function () {
  'use strict';
  var DOMAINS = ['gmail.com', 'hotmail.com', 'outlook.com', 'yahoo.com', 'icloud.com'];

  var CSS =
    '.es-wrap{position:relative}' +
    '.es-wrap>input{padding-right:34px!important}' +
    '.es-x{position:absolute;right:12px;top:50%;transform:translateY(-50%);width:18px;height:18px;border-radius:50%;border:0;padding:0;cursor:pointer;background:var(--muted,#6b7a99);color:var(--card,#111318);display:grid;place-items:center}' +
    '.es-x[hidden],.es-list[hidden]{display:none}' +
    '.es-list{position:absolute;left:-1px;right:-1px;top:calc(100% + 8px);z-index:30;margin:0;padding:6px 0;list-style:none;border-radius:8px;background:var(--card,#1a1f2e);color:var(--text,#f4f8ff);border:1px solid var(--line,rgba(255,255,255,.1));box-shadow:0 8px 28px rgba(0,0,0,.18)}' +
    '.es-list li{padding:13px 16px;font-size:14px;font-weight:500;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}' +
    '.es-list li:hover,.es-list li[aria-selected=true]{background:var(--soft,rgba(255,255,255,.07))}';

  function matches(value) {
    var at = value.indexOf('@');
    if (at < 1 || value.indexOf('@', at + 1) >= 0) return [];
    var name = value.slice(0, at), typed = value.slice(at + 1).toLowerCase();
    if (DOMAINS.indexOf(typed) >= 0) return [];
    return DOMAINS.filter(function (d) { return d.indexOf(typed) === 0; }).map(function (d) { return name + '@' + d; });
  }

  function attach(input, index) {
    var wrap = input.parentNode;
    wrap.classList.add('es-wrap');
    var clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'es-x';
    clear.setAttribute('aria-label', 'Clear email');
    clear.innerHTML = '<svg width="8" height="8" viewBox="0 0 8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M1 1l6 6M7 1 1 7"/></svg>';
    var list = document.createElement('ul');
    list.className = 'es-list';
    list.id = 'es-list-' + index;
    list.setAttribute('role', 'listbox');
    wrap.appendChild(clear);
    wrap.appendChild(list);
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-autocomplete', 'list');

    var items = [], active = -1;
    function close() { items = []; active = -1; list.hidden = true; list.innerHTML = ''; }
    function mark() {
      Array.prototype.forEach.call(list.children, function (li, i) { li.setAttribute('aria-selected', i === active); });
    }
    function open() {
      items = matches(input.value.trim());
      active = -1;
      list.innerHTML = '';
      items.forEach(function (address) {
        var li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.textContent = address;
        list.appendChild(li);
      });
      list.hidden = !items.length;
      mark();
    }
    function choose(address) {
      input.value = address;
      // let the page react as if it had been typed
      input.dispatchEvent(new Event('input', { bubbles: true }));
      close();
      input.focus();
    }

    input.addEventListener('input', function () { clear.hidden = !input.value; open(); });
    input.addEventListener('focus', function () { if (list.hidden) open(); });
    input.addEventListener('blur', close);
    input.addEventListener('keydown', function (e) {
      if (list.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var step = e.key === 'ArrowDown' ? 1 : -1;
        active = active < 0 ? (step > 0 ? 0 : items.length - 1) : (active + step + items.length) % items.length;
        mark();
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        choose(items[active]);
      } else if (e.key === 'Enter' || e.key === 'Escape') {
        close();
      }
    });
    // keep focus in the box while a row or the clear button is pressed
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    list.addEventListener('click', function (e) {
      var i = Array.prototype.indexOf.call(list.children, e.target.closest('li'));
      if (i >= 0) choose(items[i]);
    });
    clear.addEventListener('mousedown', function (e) { e.preventDefault(); });
    clear.addEventListener('click', function () { choose(''); });
    clear.hidden = !input.value;
    close();
  }

  var style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  Array.prototype.forEach.call(document.querySelectorAll('input[data-email-suggest]'), attach);
})();
