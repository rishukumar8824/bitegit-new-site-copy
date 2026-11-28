/* Log in (email → password) and sign up (email → emailed code + password). */
(function () {
  'use strict';
  var B = window.BX;
  var $ = function (id) { return document.getElementById(id); };
  var page = document.body.dataset.page;
  // signing in from /login lands on the home page, as it always has
  var redirect = B.safeRedirect(new URLSearchParams(location.search).get('redirect'), location.pathname === '/login' || location.pathname === '/signup' ? '/' : '/p2p');
  var step = 1, busy = false;
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  B.header(true); B.footer();
  B.me().then(function (u) { if (u && !busy) location.replace(redirect); });
  document.querySelectorAll('[data-show]').forEach(function (b) {
    b.addEventListener('click', function () {
      var input = $(b.dataset.show), hidden = input.type === 'password';
      input.type = hidden ? 'text' : 'password';
      b.textContent = hidden ? 'Hide' : 'Show';
    });
  });

  function say(text, ok) { $('msg').textContent = text || ''; $('msg').classList.toggle('ok', !!ok); }
  function send(path, body, label) {
    busy = true; say('');
    $('goBtn').disabled = true; $('goBtn').textContent = 'Please wait…';
    return B.api(path, body).then(function (r) {
      busy = false; $('goBtn').disabled = false; $('goBtn').textContent = label;
      if (!r.ok) say(r.data.message || 'Something went wrong. Please try again.');
      return r;
    });
  }
  function email() { return $('email').value.trim().toLowerCase(); }
  // the slide puzzle comes first; closing it simply stays on the form
  function checked(next) {
    busy = true; say('');
    B.captcha().then(function (pass) { busy = false; next(pass); }, function () { busy = false; });
  }
  // other pages on the site read these after a sign-in
  function remember(data) {
    try {
      if (data.accessToken) localStorage.setItem('bitcovex_token', data.accessToken);
      if (data.refreshToken) localStorage.setItem('bitcovex_refresh_token', data.refreshToken);
      if (data.user) localStorage.setItem('cvx_user', JSON.stringify(data.user));
    } catch (_) {}
  }

  if (page === 'login') {
    $('email').addEventListener('input', function () {
      if (step === 2) { step = 1; $('pwWrap').classList.add('hidden'); $('forgot').classList.add('hidden'); $('password').value = ''; $('goBtn').textContent = 'Next'; say(''); }
    });
    $('loginForm').addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      if (!EMAIL.test(email())) return say('Enter a valid email address.');
      if (step === 1) {
        step = 2; say('');
        $('pwWrap').classList.remove('hidden'); $('forgot').classList.remove('hidden');
        $('goBtn').textContent = 'Log In'; $('password').focus();
        return;
      }
      if ($('password').value.trim().length < 6) return say('Password must be at least 6 characters.');
      var login = { email: email(), password: $('password').value };
      checked(function (pass) {
        login.captchaToken = pass;
        send('/api/p2p/login', login, 'Log In').then(function (r) {
          if (r.ok) { remember(r.data); location.replace(redirect); }
        });
      });
    });
    return;
  }

  // sign up
  var sentTo = '';
  function toStep(n) {
    step = n;
    $('step1').classList.toggle('hidden', n !== 1);
    $('step2').classList.toggle('hidden', n !== 2);
    $('goBtn').textContent = n === 1 ? 'Create Account' : 'Verify and Sign Up';
  }
  function requestCode(to) {
    checked(function (pass) {
      send('/api/signup/send-code', { contact: to, captchaToken: pass }, step === 1 ? 'Create Account' : 'Verify and Sign Up').then(function (r) {
        if (!r.ok) return;
        sentTo = to; $('sentTo').textContent = to; toStep(2); say('Code sent. Check your inbox and spam folder.', true);
        $('code').focus();
      });
    });
  }
  $('resend').addEventListener('click', function () { if (!busy) requestCode(sentTo); });
  $('back').addEventListener('click', function () { if (!busy) { toStep(1); say(''); $('code').value = ''; } });
  $('signupForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    if (step === 1) {
      if (!EMAIL.test(email())) return say('Enter a valid email address.');
      if (!$('agree').checked) return say('Please accept the Terms of Service and Privacy Policy.');
      return requestCode(email());
    }
    var code = $('code').value.trim(), password = $('password').value.trim();
    if (!/^\d{6}$/.test(code)) return say('Enter the 6-digit verification code.');
    if (password.length < 8) return say('Password must be at least 8 characters.');
    send('/api/p2p/register', { email: sentTo, password: password, otpCode: code }, 'Verify and Sign Up').then(function (r) {
      if (r.ok) { remember(r.data); location.replace(redirect); }
    });
  });
})();
