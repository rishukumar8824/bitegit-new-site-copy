/* P2P Advertiser Program: shows where the user stands and runs the application. */
(function () {
  'use strict';
  var B = window.BX, esc = B.esc;
  var $ = function (id) { return document.getElementById(id); };
  var MIN_DEPOSIT = 200, BADGE_DEPOSIT = 500;
  var user = null, state = null, available = null, sheet = null, photo = '', min = MIN_DEPOSIT;

  B.header(false);
  B.footer();

  function deposit() { return Number(state && state.depositLocked) || 0; }
  function status() { return (state && state.status) || ''; }
  function mark(id, done, text) {
    var li = $(id);
    li.classList.toggle('ok', !!done);
    li.querySelector('em').textContent = text;
  }
  function paint() {
    mark('reqLogin', user, user ? 'Done' : 'Log in to check');
    if (!user || !state) {
      ['reqDeposit', 'reqForm', 'reqApproval'].forEach(function (id) { mark(id, false, user ? 'Checking…' : '—'); });
    } else {
      min = state.activationDepositRequired || MIN_DEPOSIT;
      mark('reqDeposit', deposit() >= min, deposit() >= min ? deposit() + ' USDT locked' : deposit() + ' / ' + min + ' USDT');
      var sent = status() === 'pending' || status() === 'approved';
      mark('reqForm', sent, sent ? 'Sent' : status() === 'rejected' ? 'Send again' : 'Not sent');
      mark('reqApproval', status() === 'approved', status() === 'approved' ? 'Approved' : status() === 'pending' ? 'Under review' : status() === 'rejected' ? 'Not approved' : 'Waiting for application');
    }
    var approved = status() === 'approved', pending = status() === 'pending';
    $('notice').hidden = approved;
    $('noticeText').textContent = pending ? 'Your application is under review.' : 'No ad posting permission yet. Apply to start posting ads.';
    $('notice').querySelector('b').textContent = pending ? 'View status →' : 'Apply now →';
    document.querySelectorAll('.mr-cta').forEach(function (b) { b.textContent = approved ? 'My Advertiser Account' : pending ? 'View Application' : 'Apply Now'; });
  }

  function refresh() {
    return Promise.all([B.api('/api/merchant/application-status'), B.api('/api/p2p/wallet')]).then(function (r) {
      if (r[0].ok) state = r[0].data;
      var wallet = r[1].ok && r[1].data.wallet;
      available = wallet ? Number(wallet.availableBalance != null ? wallet.availableBalance : wallet.balance) : null;
      paint();
      return r[0];
    });
  }

  /* ---------- application sheet ---------- */
  function body(html) { sheet.el.querySelector('.mr-body').innerHTML = html; }
  function error(text) { var el = sheet && sheet.el.querySelector('.mr-error'); if (el) el.textContent = text || ''; }

  function showStep() {
    if (status() === 'approved') return approvedStep();
    if (status() === 'pending') {
      return body('<div class="mr-form"><p>Your application ' + (state.applicationId ? '<b>' + esc(state.applicationId) + '</b> ' : '') +
        'is under review. This takes 2-5 business days.</p><button type="button" class="btn" data-close>OK</button></div>');
    }
    if (deposit() < min) return depositStep();
    formStep();
  }

  function approvedStep() {
    var badge = state.badgeReviewDepositRequired || BADGE_DEPOSIT;
    body('<div class="mr-form"><p>You are an approved advertiser.</p>' +
      '<div class="mr-sum"><span>Security deposit locked</span><b>' + deposit() + ' USDT</b></div>' +
      '<p>' + (deposit() >= badge ? 'You are eligible for a badge review.' : 'Lock ' + badge + ' USDT or more in total to be eligible for a badge review.') + '</p>' +
      '<a class="btn" href="/p2p-classic#post">Post an Ad</a>' +
      (deposit() < badge ? '<button type="button" class="btn ghost" id="moreDep">Add security deposit</button>' : '') + '</div>');
    if ($('moreDep')) $('moreDep').addEventListener('click', function () { depositStep(badge - deposit()); });
  }

  function depositStep(wanted) {
    var need = Math.max(1, wanted || min - deposit());
    body('<form class="mr-form" id="depForm" novalidate><p>' + (wanted ? 'Add to your security deposit.' : 'Step 1 of 2: lock your security deposit.') + '</p>' +
      '<div class="mr-sum"><span>Locked now</span><b>' + deposit() + ' USDT</b></div>' +
      '<div class="mr-sum"><span>Available balance</span><b>' + (available == null ? '—' : available + ' USDT') + '</b></div>' +
      '<label>Amount to lock (USDT)<input id="depAmount" inputmode="decimal" value="' + need + '"></label>' +
      '<p>This amount moves from your available balance to your locked balance. Lock 500 USDT or more in total to be eligible for a badge.</p>' +
      '<p class="mr-error" role="alert"></p><button class="btn" id="depBtn">Continue</button>' +
      (available != null && available < need ? '<a class="link" href="/wallet?page=deposit">Deposit USDT</a>' : '') + '</form>');
    var armed = 0;
    $('depAmount').addEventListener('input', function () { armed = 0; $('depBtn').textContent = 'Continue'; error(''); });
    $('depForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var amount = Number($('depAmount').value);
      if (!(amount > 0)) return error('Enter the amount to lock.');
      if (deposit() + amount < min) return error('Lock at least ' + (min - deposit()) + ' USDT.');
      if (available != null && amount > available) return error('Your available balance is ' + available + ' USDT.');
      // money moves only on a second, explicit press
      if (armed !== amount) { armed = amount; $('depBtn').textContent = 'Confirm: lock ' + amount + ' USDT'; return; }
      $('depBtn').disabled = true; $('depBtn').textContent = 'Locking…';
      B.api('/api/p2p/security-deposit', { amount: amount }).then(function (r) {
        if (!r.ok || r.data.success === false) {
          $('depBtn').disabled = false; $('depBtn').textContent = 'Continue'; armed = 0;
          return error(r.data.message || 'The deposit could not be locked.');
        }
        refresh().then(showStep);
      });
    });
  }

  // large phone photos are scaled down before they are sent
  function readPhoto(file) {
    return new Promise(function (resolve, reject) {
      if (!/^image\//.test(file.type)) return reject(new Error('Choose a photo (JPG or PNG).'));
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var scale = Math.min(1, 1600 / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('This photo could not be read.')); };
      img.src = url;
    });
  }

  function formStep() {
    photo = '';
    body('<form class="mr-form" id="appForm" novalidate><p>Step 2 of 2: your application.' + (status() === 'rejected' ? ' The last one was not approved.' : '') + '</p>' +
      '<label>Photo of your ID<input type="file" id="appPhoto" accept="image/*"></label><img class="mr-preview" id="appPreview" alt="Your ID photo" hidden>' +
      '<label>Currency<select id="appCurrency"><option value="">Select a currency</option><option>INR</option><option>USD</option><option>AED</option><option>EUR</option><option>GBP</option></select></label>' +
      '<p>Add at least one social account.</p>' +
      '<label>Telegram<input id="appTelegram" autocomplete="off" placeholder="@username"></label>' +
      '<label>X (Twitter)<input id="appTwitter" autocomplete="off" placeholder="@username"></label>' +
      '<label>Instagram<input id="appInstagram" autocomplete="off" placeholder="@username"></label>' +
      '<p class="mr-error" role="alert"></p><button class="btn" id="appBtn">Submit Application</button></form>');
    $('appPhoto').addEventListener('change', function (e) {
      var file = e.target.files[0];
      photo = ''; $('appPreview').hidden = true; error('');
      if (file) readPhoto(file).then(function (data) { photo = data; $('appPreview').src = data; $('appPreview').hidden = false; }, function (err) { error(err.message); });
    });
    $('appForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var social = { telegram: $('appTelegram').value.trim(), twitter: $('appTwitter').value.trim(), instagram: $('appInstagram').value.trim() };
      if (!photo) return error('Add a photo of your ID.');
      if (!$('appCurrency').value) return error('Select a currency.');
      if (!social.telegram && !social.twitter && !social.instagram) return error('Add at least one social account.');
      $('appBtn').disabled = true; $('appBtn').textContent = 'Sending…';
      B.api('/api/merchant/apply', { photoBase64: photo, currency: $('appCurrency').value, socialAccounts: social }).then(function (r) {
        if (!r.ok || !r.data.success) {
          $('appBtn').disabled = false; $('appBtn').textContent = 'Submit Application';
          return error(r.data.message || 'The application could not be sent.');
        }
        refresh().then(showStep);
      });
    });
  }

  function apply() {
    if (!user) { location.href = B.loginUrl('/merchant?apply=1'); return; }
    sheet = B.sheet('Advertiser Application', '<div class="mr-body"><div class="spin"></div></div>');
    refresh().then(function (r) {
      if (!r.ok) return body('<div class="mr-form"><p class="mr-error">' + esc(r.data.message || 'Could not load your status.') + '</p><button type="button" class="btn" data-close>Close</button></div>');
      showStep();
    });
  }

  var ready = B.me().then(function (u) {
    user = u; paint();
    return u ? refresh() : null;
  });
  document.querySelectorAll('[data-apply]').forEach(function (el) {
    el.addEventListener('click', function (e) { e.preventDefault(); ready.then(apply); });
  });
  if (new URLSearchParams(location.search).get('apply') === '1') {
    history.replaceState(null, '', location.pathname);
    ready.then(function () { if (user) apply(); });
  }
  paint();
})();
