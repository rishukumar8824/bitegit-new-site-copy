/*
 * Bright theme for the pages that were only designed dark.
 * Light is the default, as on P2P; "Dark Theme" in the menu keeps the original look.
 * In light mode the greys, blacks and whites in the page's own colours are flipped.
 * Brand colours (orange, green, red, blue) are left as they are.
 * Anything marked data-theme-aware handles both themes itself and is skipped.
 * Blocks that are a dark picture with text laid over it are flipped as a whole.
 * Pages with their own light palette (theme="dark" on the page) are switched to it
 * instead, and their stylesheets under /cdn/assets/ are not recoloured.
 */
(function () {
  'use strict';
  var KEY = 'bitcovex_theme_mode'; // shared with the P2P pages
  var root = document.documentElement;
  var theme = 'dark';
  try { var _stored = localStorage.getItem(KEY); if (_stored === 'light') theme = 'light'; } catch (_) {}
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-cvx-page', location.pathname.replace(/\/+$/, '').split('/').pop().replace(/\.html$/, ''));

  window.CVXTheme = {
    get: function () { return theme; },
    // the recolouring is done once per page load, so a change reloads the page
    set: function (next) {
      try { localStorage.setItem(KEY, next === 'dark' ? 'dark' : 'light'); } catch (_) {}
      location.reload();
    }
  };
  if (theme === 'dark') return;

  var PICTURES = '#heroTickerGrid,#cvx-loggedin-dash';
  var SKIP = '[data-theme-aware],' + PICTURES;

  /* ---------- colour conversion ---------- */
  var COLOR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![0-9a-z_-])|rgba?\([^()]*\)|(?<![-\w#.])(?:white|black)(?![-\w(])/gi;

  function parse(token) {
    var t = token.toLowerCase(), m;
    if (t === 'white') return [255, 255, 255, 1];
    if (t === 'black') return [0, 0, 0, 1];
    if (t[0] === '#') {
      var h = t.slice(1);
      if (h.length < 5) h = h.replace(/./g, '$&$&');
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1];
    }
    m = t.slice(t.indexOf('(') + 1, -1).split(/[\s,\/]+/).filter(Boolean);
    if (m.length < 3 || m.slice(0, 3).some(function (v) { return !/^[\d.]+%?$/.test(v); })) return null;
    var channel = function (v) { return v.slice(-1) === '%' ? parseFloat(v) * 2.55 : parseFloat(v); };
    var alpha = m[3] === undefined ? 1 : m[3].slice(-1) === '%' ? parseFloat(m[3]) / 100 : parseFloat(m[3]);
    return [channel(m[0]), channel(m[1]), channel(m[2]), isNaN(alpha) ? m[3] : alpha];
  }
  function lightness(c) { return (Math.max(c[0], c[1], c[2]) + Math.min(c[0], c[1], c[2])) / 510; }
  // greys, plus the very dark navy surfaces
  function neutral(c) {
    var chroma = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]), l = lightness(c);
    return chroma < 34 || (l < 0.22 && chroma < 70) || (l > 0.3 && l < 0.8 && chroma < 62);
  }
  function brand(c) { return c && !neutral(c) && c[3] !== 0; }

  // the same colour at another lightness
  function shade(c, to) {
    var l = lightness(c), d = (to - l) * 255;
    var tint = to > 0.8 || to < 0.2 ? 0.4 : 0.8; // keep only a hint of the original tint
    var mid = l * 255;
    return [0, 1, 2].map(function (i) { return Math.max(0, Math.min(255, Math.round(mid + (c[i] - mid) * tint + d))); });
  }
  // Parts that are already light are left alone. "pair" marks a light button with
  // dark lettering, which has to be flipped together or it disappears into the page.
  function flip(c, role, pair, fixed) {
    var l = lightness(c), alpha = c[3];
    if (typeof alpha === 'number' && alpha === 0) return null;
    // see-through black in a page with its own light colours was already meant for a bright page
    if (fixed && l < 0.5 && typeof alpha === 'number' && alpha < 0.9) return null;
    // see-through white becomes see-through black; dimming layers stay as they are
    if (typeof alpha === 'number' && alpha < 0.9) {
      if (l > 0.75) return [0, 0, 0].concat(alpha);
      if (role === 'bg' && l < 0.2 && alpha >= 0.4) return null;
    }
    var to;
    if (role === 'auto') role = l > 0.5 ? 'text' : 'bg'; // a variable whose name says nothing
    if (role === 'text') to = l > 0.5 ? 0.07 + (1 - l) * 0.9 : pair && l < 0.25 ? 1 - l : null;
    else if (role === 'border') to = l < 0.5 ? 0.9 - l * 0.3 : null;
    else to = l < 0.5 ? 1 - l * 0.5 : pair && l > 0.82 ? 0.09 + (1 - l) * 0.5 : null; // surfaces
    if (to === null) return null;
    return shade(c, to).concat(alpha);
  }
  function write(c) { return c[3] === 1 ? 'rgb(' + c.slice(0, 3).join(', ') + ')' : 'rgba(' + c.slice(0, 3).join(', ') + ', ' + c[3] + ')'; }

  function roleOf(prop) {
    if (prop.indexOf('--') === 0) {
      if (/text|font|title|label|icon|foreground/i.test(prop)) return 'text';
      if (/border|line|divider|stroke/i.test(prop)) return 'border';
      if (/bg|background|card|surface|panel|field/i.test(prop)) return 'bg';
      return 'auto';
    }
    if (/^(color|fill|stroke|caret-color|-webkit-text-fill-color|text-decoration-color)$/.test(prop)) return 'text';
    if (/^(border|outline|column-rule)/.test(prop)) return /radius|width|style/.test(prop) ? null : 'border';
    if (/^background(-color|-image)?$/.test(prop)) return 'bg';
    return null;
  }
  function convert(value, role, pair, fixed) {
    return value.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)|[\s\S]+?(?=url\(|$)/gi, function (part) {
      if (/^url\(/i.test(part)) return part;
      return part.replace(COLOR, function (token) {
        var c = parse(token);
        if (!c || !neutral(c)) return token;
        var next = flip(c, role, pair, fixed);
        return next ? write(next) : token;
      });
    });
  }
  // bare "r g b" values used by utility stylesheets: --bg_primary: 0 0 0
  function convertTriplet(value, role, pair) {
    var m = /^\s*(\d{1,3})([\s,]+)(\d{1,3})([\s,]+)(\d{1,3})\s*$/.exec(value);
    if (!m) return null;
    var c = [+m[1], +m[3], +m[5], 1];
    var next = neutral(c) && flip(c, role, pair);
    return next ? next.slice(0, 3).join(m[2]) : value;
  }

  function declarations(text) {
    var out = [], depth = 0, quote = '', from = 0;
    for (var i = 0; i <= text.length; i++) {
      var ch = text[i];
      if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (i === text.length || (ch === ';' && !depth && !quote)) {
        var d = text.slice(from, i), colon = d.indexOf(':');
        if (colon > 0) out.push([d.slice(0, colon).trim(), d.slice(colon + 1).trim()]);
        from = i + 1;
      }
    }
    return out;
  }

  // Rewrites one block of declarations. Returns null when nothing changes.
  function recolor(text, fixed) {
    var list = declarations(text), changed = false;
    // white text on a coloured button must stay white
    var onBrand = list.some(function (d) {
      return /^background(-color|-image)?$/.test(d[0]) && (d[1].match(COLOR) || []).some(function (t) { var c = parse(t); return brand(c) && c[3] > 0.5; });
    });
    var has = function (name, test) {
      return list.some(function (d) {
        return name.test(d[0]) && (d[1].match(COLOR) || []).some(function (t) { var c = parse(t); return c && neutral(c) && c[3] > 0.5 && test(lightness(c)); });
      });
    };
    var pair = has(/^background(-color)?$/, function (l) { return l > 0.82; }) && has(/^color$/, function (l) { return l < 0.25; });
    list.forEach(function (d) {
      var role = roleOf(d[0]);
      if (!role || (onBrand && role === 'text')) return;
      var triplet = d[0].indexOf('--') === 0 ? convertTriplet(d[1], role, pair) : null;
      var next = triplet !== null ? triplet : convert(d[1], role, pair, fixed);
      if (next !== d[1]) { d[1] = next; changed = true; }
    });
    return changed ? list.map(function (d) { return d[0] + ': ' + d[1]; }).join('; ') : null;
  }

  /* ---------- artwork that has its own bright version ---------- */
  // made by tools/make-light-art.py and tools/make-brand-art.py; keys are the end
  // of the dark picture's address
  var LIGHT_ART = {
    'affiliate/banner.webp': 'affiliate-banner',
    'affiliate/H5-3x.webp': 'affiliate-banner-m',
    'affiliate/BG.png': 'affiliate-bg',
    'affiliate/BG-h5.png': 'affiliate-bg-m',
    'affiliate/light.png': 'affiliate-card',
    'affiliate/light-h5.png': 'affiliate-card-m',
    'referral/referral-home.webp': 'referral-home',
    'app/app_bg.png': 'download-bg',
    'app/app_mobile_v2.png': 'download-phone-m',
    'home/app_bg_v2.webp': 'home-app-bg',
    'home/shield_mobile.jpg': 'home-shield',
    'brand/hero-banner-desktop.webp': 'home-hero',
    'home/app_bg_mobile_v3.webp': 'home-app-m',
    'how-to-buy/banner.webp': 'how-to-buy',
    'about-us/banner-pc.png': 'about-banner',
    'about-us/floor-pc.png': 'about-floor',
    'about-us/secure-bc-new.png': 'about-secure-bg',
    'about-us/special-bc-new.png': 'about-special-bg',
    'app/6423c485b2f84324b3824c3e1bd1c489.png': 'earn',
    'app/20be654c75644e5aa6101a0bfa338111.jpg': 'promo-20be654c',
    'app/2781183716154a3692654d33696d9b83.jpg': 'promo-27811837',
    'app/6bc870c149d54f1d93e043669f9523a9.jpg': 'promo-6bc870c1',
    'app/cf3616c3be9c4f16a9b7d13410a883d3.jpg': 'promo-cf3616c3',
    'app/f93036ad0f7b4b54a0062a7dade174cd.jpg': 'promo-f93036ad'
  };
  function picture(img) {
    var src = img.getAttribute('src');
    if (!src || !/\/cdn\/|\/images\/brand\//.test(src)) return;
    var parts = src.split('?')[0].split('/');
    var name = LIGHT_ART[parts.slice(-2).join('/')];
    if (name) img.setAttribute('src', '/images/light/' + name + '.webp?v=bx1');
  }

  /* ---------- stylesheets ---------- */
  var done = new WeakSet();
  // colours typed straight into a class name never follow the page's light palette
  var FIXED = /\\\[\\?(#|rgba|linear-gradient|radial-gradient)|\.(?:[\w\\:-]*(?:text|bg|from|via|to|border)-(?:white|black))(?![\w-])/;
  function rules(list, fixedOnly) {
    for (var i = 0; i < list.length; i++) {
      var rule = list[i];
      if (done.has(rule)) continue;
      done.add(rule);
      if (rule.selectorText && /data-theme|#heroTickerGrid|#cvx-loggedin-dash/.test(rule.selectorText)) continue;
      if (rule.style && rule.style.cssText && !(fixedOnly && !FIXED.test(rule.selectorText || ''))) {
        var next = recolor(rule.style.cssText, fixedOnly);
        if (next !== null) rule.style.cssText = next;
      }
      if (rule.cssRules) rules(rule.cssRules, fixedOnly);
      if (rule.styleSheet) sheet(rule.styleSheet);
    }
  }
  function sheet(s) {
    var node = s.ownerNode;
    if (node && node.hasAttribute && node.hasAttribute('data-theme-aware')) return;
    var list;
    try { list = s.cssRules; } catch (_) { return; } // another site's file (fonts)
    // these carry their own light colours, apart from the ones typed into class names
    if (list) rules(list, !!(s.href && s.href.indexOf('/cdn/assets/') >= 0));
  }
  function sheets() { Array.prototype.forEach.call(document.styleSheets, sheet); }

  /* ---------- colours written on elements ---------- */
  var written = new WeakMap(); // the style text we last left on an element
  function element(el) {
    if (!el.getAttribute) return;
    if (el.getAttribute('theme') === 'dark') el.setAttribute('theme', 'light');
    if (el.nodeName === 'IMG') picture(el);
    if (el.closest(SKIP)) return;
    var style = el.getAttribute('style');
    if (style && written.get(el) !== style) {
      // only declarations that differ from what we wrote are converted, never twice
      var before = {};
      declarations(written.get(el) || '').forEach(function (d) { before[d[0]] = d[1]; });
      var fresh = [], kept = [];
      declarations(style).forEach(function (d) { (before[d[0]] === d[1] ? kept : fresh).push(d); });
      var text = fresh.map(function (d) { return d[0] + ': ' + d[1]; }).join('; ');
      var background = kept.filter(function (d) { return /^background/.test(d[0]); }).map(function (d) { return d[0] + ': ' + d[1]; }).join('; ');
      var keptBrand = background && (background.match(COLOR) || []).some(function (t) { return brand(parse(t)); });
      var next = keptBrand ? null : recolor(text);
      if (next !== null) {
        var result = kept.concat(declarations(next)).map(function (d) { return d[0] + ': ' + d[1]; }).join('; ');
        el.setAttribute('style', result);
        written.set(el, el.getAttribute('style'));
      } else written.set(el, style);
    }
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') {
      ['fill', 'stroke', 'stop-color'].forEach(function (name) {
        var v = el.getAttribute(name);
        if (!v || el.hasAttribute('data-lt-' + name)) return;
        var c = parse(v.trim());
        if (c && neutral(c) && lightness(c) > 0.6) {
          el.setAttribute('data-lt-' + name, v);
          el.setAttribute(name, convert(v, 'text'));
        }
      });
    }
  }
  function tree(node) {
    if (node.nodeType !== 1) return;
    element(node);
    Array.prototype.forEach.call(node.querySelectorAll('[theme="dark"],[style],img,svg,svg *'), element);
  }

  /* ---------- artwork drawn for a black page ---------- */
  var extra = document.createElement('style');
  extra.setAttribute('data-theme-aware', '');
  extra.textContent =
    'html{color-scheme:light}' +
    'html.cvx-lt-wait body{visibility:hidden!important}' +
    '.mobile-app-nav img,img[src*="/header-icons/"],' + PICTURES + '{filter:invert(1) hue-rotate(180deg)}' +
    // large artwork with orange in it needs brightening after the flip
    // (the Earn banner's colours are converted by rules(); only its pictures are flipped)
    'img[src*="hero-mockup"],img[src*="/tradfi/header-"],[class~="bg-[#070708]"] img{filter:invert(1) hue-rotate(180deg) brightness(1.4)}' +
    // banners hard-coded black on pages whose lettering already follows the light palette
    'body .w-full.bg-black{background-color:#fff!important}' +
    '[class*="circle_at_center,#1b2430"]{background-image:none!important}' +
    // glass cards on the home page
    '[class*="bg-[#13151680]"]{background-color:rgba(244,245,247,.92)!important}' +
    '[class*="backdrop-blur"][class*="bg-black/50"]{background-color:rgba(244,245,247,.92)!important;border-color:rgba(0,0,0,.08)!important}' +
    '[class*="bg-[rgba(15,17,"]{background-color:#f4f5f7!important}' +
    // white lettering written for the black pages
    'html[data-cvx-page="about"] .text-always_white,[class*="bg-[#000000]"] .text-always_white,' +
    'html[data-cvx-page="affiliate"] h3.text-white,[class*="bg-[#1f2023]"][class*="text-white"],' +
    '[class~="bg-[#070708]"] .text-white{color:#111214!important}' +
    // the phone picture and ticker must not cover the desktop picture
    '@media (min-width:768px){#heroBannerMobileLink,#heroTickerGrid{visibility:hidden}}' +
    // a dark frame drawn over the promo cards
    'img[src*="card_shadow"]{display:none}' +
    'img[src$="percentage.svg"],img[src$="Referral-v2.svg"],img[src$="earnings.svg"],' +
    // dark films and white icons
    'video[src*="earth_video"],img[src*="app_download_icon"],img[src*="/ssr-web-index/app/icon_"]{filter:invert(1) hue-rotate(180deg)}' +
    // the black fade under the partner banner on phones, and its white share icon
    '[class*="rgba(0,0,0,0.4)_40.072%"]{background-image:linear-gradient(180deg,rgba(255,255,255,0),#fff)!important}' +
    'img[src$="/affiliate/Share.svg"],' +
    // Google Play marks that would vanish: white on the home buttons, black on the download page's
    'button[class*="md:w-[190px]"] img[src^="data:"],img[src$="/app/google-play1.svg"],' +
    // the trading screen shown on the TradFi page
    'img[src*="/tradfi/head-video-border"],img[src*="/tradfi/tradfi-poster"]{filter:invert(1) hue-rotate(180deg)}' +
    'span:has(>img[src*="/tradfi/tradfi-poster"])~video{filter:invert(1) hue-rotate(180deg)}' +
    // lettering on an orange button stays white
    '[class*="bg-[#f68f15]"][class*="text-white"]{color:#fff!important}' +
    // the coloured button inside a flipped block is flipped back
    '#cvx-loggedin-dash [data-deposit]{filter:invert(1) hue-rotate(180deg)}';
  (document.head || root).appendChild(extra);
  root.classList.add('cvx-lt-wait');
  var shown = false;
  function show() { if (!shown) { shown = true; sheets(); if (document.body) tree(document.body); root.classList.remove('cvx-lt-wait'); } }

  var queued = false;
  function later() {
    if (queued) return;
    queued = true;
    Promise.resolve().then(function () { queued = false; sheets(); });
  }
  new MutationObserver(function (changes) {
    changes.forEach(function (m) {
      if (m.type === 'attributes') return element(m.target);
      if (m.target.nodeName === 'STYLE') later();
      Array.prototype.forEach.call(m.addedNodes, function (n) {
        if (n.nodeName === 'LINK') n.addEventListener('load', sheets);
        if (n.nodeName === 'STYLE' || n.nodeName === 'LINK' || n.nodeType === 3) later();
        tree(n);
      });
    });
  }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'fill', 'stroke', 'theme', 'src'] });
  document.addEventListener('load', function (e) { if (e.target.nodeName === 'LINK') sheets(); }, true);
  document.addEventListener('DOMContentLoaded', show);
  window.addEventListener('load', function () { show(); sheets(); });
  setTimeout(show, 2500);
  // rules added by script after load (CSS-in-JS) are picked up for a while
  var rounds = 0, timer = setInterval(function () { sheets(); if (++rounds > 20) clearInterval(timer); }, 500);
})();
