/*
 * "Select Payment Method" panel. Any element with data-deposit opens it:
 * a bottom sheet on phones, a side panel on desktop. Self-contained so the
 * home page and wallet can use it as well as the /bx pages.
 */
(function () {
  'use strict';
  if (window.CVXDeposit) return;

  var CSS =
    '#cvxDep{--dp-card:#121316;--dp-text:#eaecef;--dp-muted:#8b9096;--dp-border:#2c2e34;--dp-soft:#1f2126;position:fixed;inset:0;z-index:2000;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center;font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:left;line-height:1.4}' +
    'html[data-theme=light] #cvxDep{--dp-card:#fff;--dp-text:#000;--dp-muted:#7f838a;--dp-border:#e3e5e8;--dp-soft:#f3f5f7}' +
    '#cvxDep *{box-sizing:border-box;margin:0;padding:0}' +
    '#cvxDep .dp{background:var(--dp-card);color:var(--dp-text);width:100%;max-width:560px;max-height:85vh;overflow-y:auto;border-radius:16px 16px 0 0;padding:20px 16px calc(24px + env(safe-area-inset-bottom));animation:dpUp .25s ease}' +
    '#cvxDep .dp-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px}' +
    '#cvxDep h2{font-size:18px;font-weight:700;color:var(--dp-text)}' +
    '#cvxDep h3{font-size:14px;font-weight:600;color:var(--dp-muted);display:flex;align-items:center;justify-content:space-between;margin:20px 0 10px}' +
    '#cvxDep .dp-x{background:none;border:0;cursor:pointer;color:var(--dp-muted);font-size:18px;width:32px;height:32px}' +
    '#cvxDep .dp-cur{background:var(--dp-soft);color:var(--dp-text);border-radius:6px;padding:4px 10px;font-size:13px;display:inline-flex;align-items:center;gap:6px}' +
    '#cvxDep .dp-cur i{width:16px;height:16px;border-radius:50%;background:#6d7cf6;color:#fff;font-style:normal;font-size:10px;display:grid;place-items:center}' +
    '#cvxDep .dp-opt{display:flex;align-items:center;gap:14px;width:100%;border:1px solid var(--dp-border);border-radius:10px;padding:16px;margin-bottom:10px;text-decoration:none;color:var(--dp-text)}' +
    '#cvxDep a.dp-opt:hover,#cvxDep a.dp-opt:focus-visible{border-color:#ff9c2e;outline:0}' +
    '#cvxDep .dp-ico{width:40px;height:40px;flex:none;border-radius:50%;background:var(--dp-soft);color:#ff9c2e;display:grid;place-items:center}' +
    '#cvxDep .dp-txt{flex:1;min-width:0}' +
    '#cvxDep .dp-txt b{display:block;font-size:15px;font-weight:600}' +
    '#cvxDep .dp-txt small{display:block;font-size:12px;color:var(--dp-muted);margin-top:2px}' +
    '#cvxDep .dp-go{color:var(--dp-muted);font-size:20px}' +
    '#cvxDep .dp-opt.off .dp-ico,#cvxDep .dp-opt.off b{color:var(--dp-muted)}' +
    '#cvxDep .dp-tag{flex:none;font-size:11px;color:var(--dp-muted);background:var(--dp-soft);border-radius:4px;padding:3px 8px}' +
    '@keyframes dpUp{from{transform:translateY(40px);opacity:0}}' +
    '@keyframes dpSide{from{transform:translateX(60px);opacity:0}}' +
    '@media (min-width:900px){#cvxDep{align-items:stretch;justify-content:flex-end}#cvxDep .dp{max-width:420px;max-height:none;border-radius:0;padding:24px;animation-name:dpSide}}' +
    '@media (prefers-reduced-motion:reduce){#cvxDep .dp{animation:none}}';

  function icon(path) {
    return '<span class="dp-ico"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + path + '</svg></span>';
  }
  var ICONS = {
    crypto: icon('<path d="M12 3v11M7.5 10l4.5 4.5L16.5 10M5 20h14"/>'),
    p2p: icon('<circle cx="8" cy="8" r="3"/><circle cx="17" cy="16" r="3"/><path d="M14 5h5v5M10 19H5v-5"/>'),
    bank: icon('<path d="M3 9l9-5 9 5M5 10v7M10 10v7M14 10v7M19 10v7M3 20h18"/>'),
    card: icon('<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18"/>')
  };
  function option(href, ico, title, text, tag) {
    var body = ico + '<span class="dp-txt"><b>' + title + '</b><small>' + text + '</small></span>' +
      (tag ? '<span class="dp-tag">' + tag + '</span>' : '<span class="dp-go" aria-hidden="true">›</span>');
    return href
      ? '<a class="dp-opt' + (tag ? ' off' : '') + '" href="' + href + '">' + body + '</a>'
      : '<div class="dp-opt off" aria-disabled="true">' + body + '</div>';
  }

  var root = null, opener = null, previousOverflow = '';
  function close() {
    if (!root) return;
    root.remove();
    root = null;
    document.documentElement.style.overflow = previousOverflow;
    document.removeEventListener('keydown', onKey);
    if (opener && opener.focus) opener.focus();
  }
  function onKey(e) { if (e.key === 'Escape') close(); }

  // The wallet only opens deposits for a signed-in user, so others log in first.
  function checkSignIn(link) {
    fetch('/api/p2p/me', { credentials: 'include', cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.loggedIn) link.href = '/login?redirect=' + encodeURIComponent('/wallet?page=deposit');
    }).catch(function () { /* the wallet asks for a login itself */ });
  }

  function open() {
    if (root) return;
    opener = document.activeElement;
    if (!document.getElementById('cvxDepStyle')) {
      var style = document.createElement('style');
      style.id = 'cvxDepStyle';
      style.setAttribute('data-theme-aware', '');
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    root = document.createElement('div');
    root.id = 'cvxDep';
    root.setAttribute('data-theme-aware', '');
    root.innerHTML = '<div class="dp" role="dialog" aria-modal="true" aria-label="Select Payment Method">' +
      '<div class="dp-head"><h2>Select Payment Method</h2><button type="button" class="dp-x" aria-label="Close">✕</button></div>' +
      '<h3>Already have crypto</h3>' +
      option('/wallet?page=deposit', ICONS.crypto, 'Deposit Crypto', 'Already have crypto? Deposit directly') +
      '<h3>Don’t have crypto<span class="dp-cur"><i>₹</i>INR</span></h3>' +
      option('/p2p?source=navigation_deposit', ICONS.p2p, 'P2P Trading', 'Buy USDT from other users and pay in INR') +
      option('/bx/deposit.html', ICONS.bank, 'Deposit INR', 'Bank transfer or top-up', 'Not available yet') +
      option('', ICONS.card, 'Buy with Card', 'Debit or credit card', 'Not available yet') +
      '</div>';
    root.addEventListener('click', function (e) {
      if (e.target === root || e.target.closest('.dp-x')) return close();
      var link = e.target.closest('a.dp-opt');
      // already on the wallet: switch screens without reloading it
      if (link && link.getAttribute('href') === '/wallet?page=deposit' && location.pathname === '/wallet' && typeof window.showScreen === 'function') {
        e.preventDefault();
        close();
        window.showScreen('screenDeposit');
      }
    });
    document.body.appendChild(root);
    previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    checkSignIn(root.querySelector('a.dp-opt'));
    root.querySelector('.dp-x').focus();
  }

  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (!e.target.closest || !e.target.closest('[data-deposit]')) return;
    e.preventDefault();
    e.stopPropagation();
    open();
  }, true);
  // coming back with the browser's Back button must not show the panel again
  window.addEventListener('pagehide', close);

  window.CVXDeposit = { open: open, close: close };
})();
