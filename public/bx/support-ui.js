/* Shared pieces of the support pages: our own drawings, the top bar and the bottom sheet. */
(function () {
  'use strict';
  var B = window.BX;

  function line(body, size) {
    return '<svg width="' + (size || 22) + '" height="' + (size || 22) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }
  var ICON = {
    back: function () { return line('<path d="M15 5l-7 7 7 7"/>', 24); },
    next: function () { return line('<path d="M9 5l7 7-7 7"/>', 13); },
    down: function () { return line('<path d="M6 9l6 6 6-6"/>', 16); },
    close: function () { return line('<path d="M6 6l12 12M18 6 6 18"/>'); },
    power: function () { return line('<path d="M12 3v9M6.6 6.6a8 8 0 1 0 10.8 0"/>'); },
    again: function () { return line('<path d="M20 11a8 8 0 0 0-14.5-4M4 4v4h4M4 13a8 8 0 0 0 14.5 4M20 20v-4h-4"/>'); },
    search: function (n) { return line('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', n || 19); },
    headset: function () { return line('<path d="M4 14v-2a8 8 0 0 1 16 0v2M19 18a4 3 0 0 1-4 3h-2"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/>', 17); },
    shield: function () { return line('<path d="M12 3l8 3v6c0 4.5-3.3 7.6-8 9-4.7-1.4-8-4.500-8-9V6z"/><path d="m8.5 12 2.5 2.500 4.500-5"/>', 18); },
    person: function () { return line('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/>', 19); },
    swap: function () { return line('<path d="M4 8h14l-4-4M20 16H6l4 4"/>', 19); },
    alert: function () { return line('<circle cx="12" cy="12" r="9"/><path d="M12 7.500v5.500M12 16.500h.01"/>', 19); },
    talk: function () { return line('<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/>', 19); },
    sheet: function () { return line('<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/>', 18); },
    newChat: function () { return line('<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7.500v6M9 10.500h6"/>'); },
    menu: function () { return line('<path d="M4 6h16M4 12h16M4 18h16"/>'); },
    clock: function () { return line('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', 14); },
    clip: function () { return line('<path d="m20 11-8.500 8.500a5 5 0 0 1-7-7L13 4a3.300 3.300 0 0 1 4.700 4.700l-8.500 8.500a1.700 1.700 0 0 1-2.400-2.400L14.500 7"/>', 20); },
    up: function () { return line('<path d="M12 20V5M6 11l6-6 6 6"/>', 18); },
    send: function () { return line('<path d="M3 11.500 21 3l-8.500 18-2-7.500z"/><path d="m10.500 13.500 5-5"/>', 22); },
    pencil: function () { return line('<path d="M4 20h4L19 9a2.800 2.800 0 0 0-4-4L4 16zM13.500 6.500l4 4"/>', 17); },
    copy: function () { return line('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>', 18); },
    like: function () { return line('<path d="M7 11v9H4v-9zM7 11l4-7a2 2 0 0 1 3 2l-1 4h5.500a2 2 0 0 1 2 2.400l-1.300 6a2 2 0 0 1-2 1.600H7"/>', 18); },
    dislike: function () { return line('<path d="M7 13V4H4v9zM7 13l4 7a2 2 0 0 0 3-2l-1-4h5.500a2 2 0 0 0 2-2.400l-1.300-6a2 2 0 0 0-2-1.600H7"/>', 18); },
    star: function () { return line('<path d="m12 3.500 2.600 5.400 5.900.8-4.300 4.100 1 5.900-5.200-2.800-5.200 2.800 1-5.9-4.300-4.100 5.900-.8z"/>', 28); }
  };

  // our own little help robot with a headset
  function botFace(size) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 100 100" aria-hidden="true">' +
      '<defs><linearGradient id="spBot" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#F2F4F8"/><stop offset="1" stop-color="#B9C0CE"/></linearGradient></defs>' +
      '<path d="M10.600 34.600A40 37 0 0 1 89.400 34.600" fill="none" stroke="#F7A600" stroke-width="6" stroke-linecap="round"/>' +
      '<ellipse cx="50" cy="42" rx="34" ry="32" fill="url(#spBot)"/><rect x="27" y="30" width="46" height="24" rx="12" fill="#1B2030"/>' +
      '<rect x="37" y="36" width="6" height="12" rx="3" fill="#7FE3FF"/><rect x="57" y="36" width="6" height="12" rx="3" fill="#7FE3FF"/>' +
      '<rect x="4" y="34" width="16" height="24" rx="8" fill="#F7A600"/><rect x="80" y="34" width="16" height="24" rx="8" fill="#F7A600"/>' +
      '<path d="M86.600 68.200A24 18 0 0 1 64 80" fill="none" stroke="#F7A600" stroke-width="5" stroke-linecap="round"/><circle cx="54" cy="80" r="5.500" fill="#F7A600"/></svg>';
  }

  // Bitco AI's face: our own little yellow helper with two ears, two eyes and three feet
  function bitcoMark(size, className) {
    return '<svg' + (className ? ' class="' + className + '"' : '') + ' width="' + size + '" height="' + size + '" viewBox="0 0 100 100" aria-hidden="true">' +
      '<defs><linearGradient id="spGold" gradientUnits="userSpaceOnUse" x1="10" y1="10" x2="90" y2="90"><stop stop-color="#FFC65A"/><stop offset=".5" stop-color="#F7A02A"/><stop offset="1" stop-color="#E9851A"/></linearGradient></defs>' +
      '<path d="M14 40 26 13 42 27H58L74 13 86 40V78H14Z" fill="url(#spGold)" stroke="url(#spGold)" stroke-width="8" stroke-linejoin="round"/>' +
      '<g fill="url(#spGold)"><rect x="18" y="76" width="14" height="14" rx="5"/><rect x="43" y="76" width="14" height="14" rx="5"/><rect x="68" y="76" width="14" height="14" rx="5"/></g>' +
      '<g fill="#17120C"><rect x="33" y="42" width="10" height="23" rx="5"/><rect x="57" y="42" width="10" height="23" rx="5"/></g></svg>';
  }

  // a helper with a headset on a speech card
  function agentPicture() {
    return '<svg width="50" height="48" viewBox="0 0 100 96" aria-hidden="true">' +
      '<rect x="3" y="12" width="94" height="70" rx="10" fill="none" stroke="#3A3C41" stroke-width="2.400"/>' +
      '<path d="M62 81 80 95V81Z" fill="#FF9C2E"/><rect x="20" y="58" width="60" height="25" rx="12.500" fill="#FF9C2E"/>' +
      '<circle cx="50" cy="38" r="17" fill="#F3C7A4"/><path d="M32 32a18 15 0 0 1 36 0Z" fill="#24201E"/>' +
      '<path d="M29 36a21 22 0 0 1 42 0" fill="none" stroke="#FF9C2E" stroke-width="4" stroke-linecap="round"/>' +
      '<rect x="26" y="34" width="8" height="15" rx="4" fill="#FF9C2E"/><rect x="66" y="34" width="8" height="15" rx="4" fill="#FF9C2E"/>' +
      '<circle cx="44" cy="39" r="2" fill="#24201E"/><circle cx="56" cy="39" r="2" fill="#24201E"/></svg>';
  }

  // the four help drawings: dark lines with a yellow accent. 0 dispute, 1 identity, 2 funds, 3 messages
  function helpIcon(kind) {
    var gold = ' stroke="#F7A600"';
    var shapes = [
      '<rect x="7" y="3" width="13" height="15" rx="3"/><path d="M7 7H4v12l2 2h9v-3"/><path d="M10.500 8.500h6M10.500 12.500h4"' + gold + '/>',
      '<path d="M3 8V3h5M16 3h1M3 16v5h5M16 21h5v-5"/><circle cx="12" cy="10" r="3.200"/><path d="M7.300 17.100a5 4 0 0 1 9.400 0"/><path d="M21.100 2.900a2.750 2.750 0 1 1-2.730.01"' + gold + '/>',
      '<path d="M12 2.500 20 5.500V12L17 18l-5 3.500L7 18l-3-6V5.500Z"/><rect x="8.800" y="11" width="6.400" height="5.400" rx="1.200"' + gold + '/><path d="M9.800 10.600a2.200 2.800 0 0 1 4.400 0"' + gold + '/>',
      '<path d="M3 11V6l2-1.500h14L21 6v12l-2 1.500h-8"/><path d="M4 6l8 6.500L20 6"/><path d="M2.500 15.500h6M4 19.500h3"' + gold + '/>'
    ];
    return '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + shapes[kind] + '</svg>';
  }

  // Words with <b>marks</b>, added as text so nothing in them is read as a page element.
  function richText(element, text, count) {
    var left = count == null ? Infinity : count;
    String(text).split(/(<b>[\s\S]*?<\/b>)/).forEach(function (part) {
      if (!part || left <= 0) return;
      var bold = /^<b>[\s\S]*<\/b>$/.test(part);
      var words = (bold ? part.slice(3, -4) : part).slice(0, left);
      left -= words.length;
      if (bold) { var b = document.createElement('b'); b.textContent = words; element.appendChild(b); }
      else element.appendChild(document.createTextNode(words));
    });
  }
  function plainLength(text) { return String(text).replace(/<\/?b>/g, '').length; }

  function el(tag, className, html) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (html != null) node.innerHTML = html;
    return node;
  }

  // Back to the page the visitor came from on this site, otherwise to `fallback`.
  function goBack(fallback) {
    var from = '';
    try { var r = new URL(document.referrer); if (r.origin === location.origin) from = r.pathname + r.search; } catch (_) {}
    if (from && from !== location.pathname + location.search && history.length > 1) history.back();
    else location.assign(fallback);
  }

  // A sheet from the bottom (a centred box on wide screens) with the page dimmed behind it.
  function sheet(label, html, onClose) {
    var mask = el('div', 'sp-mask', '<div class="sp-sheet" role="dialog" aria-modal="true" aria-label="' + B.esc(label) + '">' + html + '</div>');
    var before = document.activeElement;
    function remove() {
      mask.remove();
      document.removeEventListener('keydown', onKey);
      if (before && before.focus) try { before.focus({ preventScroll: true }); } catch (_) {}
    }
    function close() { remove(); if (onClose) onClose(); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    mask.addEventListener('click', function (e) { if (e.target === mask || e.target.closest('[data-close]')) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(mask);
    var first = mask.querySelector('button, textarea, a');
    if (first) first.focus({ preventScroll: true });
    return { el: mask, remove: remove };
  }

  window.SPUI = { icon: ICON, botFace: botFace, bitcoMark: bitcoMark, agentPicture: agentPicture, helpIcon: helpIcon, richText: richText, plainLength: plainLength, el: el, goBack: goBack, sheet: sheet };
})();
