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
  var theme = 'light';
  try { if (localStorage.getItem(KEY) === 'dark') theme = 'dark'; } catch (_) {}
  root.setAttribute('data-theme', theme);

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
  function flip(c, role, pair) {
    var l = lightness(c), alpha = c[3];
    if (typeof alpha === 'number' && alpha === 0) return null;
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
  function convert(value, role, pair) {
    return value.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)|[\s\S]+?(?=url\(|$)/gi, function (part) {
      if (/^url\(/i.test(part)) return part;
      return part.replace(COLOR, function (token) {
        var c = parse(token);
        if (!c || !neutral(c)) return token;
        var next = flip(c, role, pair);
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
  function recolor(text) {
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
      var next = triplet !== null ? triplet : convert(d[1], role, pair);
      if (next !== d[1]) { d[1] = next; changed = true; }
    });
    return changed ? list.map(function (d) { return d[0] + ': ' + d[1]; }).join('; ') : null;
  }

  /* ---------- stylesheets ---------- */
  var done = new WeakSet();
  function rules(list) {
    for (var i = 0; i < list.length; i++) {
      var rule = list[i];
      if (done.has(rule)) continue;
      done.add(rule);
      if (rule.selectorText && /data-theme|#heroTickerGrid|#cvx-loggedin-dash/.test(rule.selectorText)) continue;
      if (rule.style && rule.style.cssText) {
        var next = recolor(rule.style.cssText);
        if (next !== null) rule.style.cssText = next;
      }
      if (rule.cssRules) rules(rule.cssRules);
      if (rule.styleSheet) sheet(rule.styleSheet);
    }
  }
  function sheet(s) {
    var node = s.ownerNode;
    if (node && node.hasAttribute && node.hasAttribute('data-theme-aware')) return;
    if (s.href && s.href.indexOf('/cdn/assets/') >= 0) return; // carries its own light colours
    var list;
    try { list = s.cssRules; } catch (_) { return; } // another site's file (fonts)
    if (list) rules(list);
  }
  function sheets() { Array.prototype.forEach.call(document.styleSheets, sheet); }

  /* ---------- colours written on elements ---------- */
  var written = new WeakMap(); // the style text we last left on an element
  function element(el) {
    if (!el.getAttribute) return;
    if (el.getAttribute('theme') === 'dark') el.setAttribute('theme', 'light');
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
    Array.prototype.forEach.call(node.querySelectorAll('[theme="dark"],[style],svg,svg *'), element);
  }

  /* ---------- artwork drawn for a black page ---------- */
  var extra = document.createElement('style');
  extra.setAttribute('data-theme-aware', '');
  extra.textContent =
    'html{color-scheme:light}' +
    'html.cvx-lt-wait body{visibility:hidden!important}' +
    '.mobile-app-nav img,img[src*="/header-icons/"],' + PICTURES + '{filter:invert(1) hue-rotate(180deg)}' +
    // large artwork with orange in it needs brightening after the flip
    'img[src*="hero-mockup"],img[src*="/tradfi/header-"],[class~="bg-[#070708]"]{filter:invert(1) hue-rotate(180deg) brightness(1.4)}' +
    // banners hard-coded black on pages whose lettering already follows the light palette
    'body .w-full.bg-black{background-color:#fff!important}' +
    '[class*="circle_at_center,#1b2430"]{background-image:none!important}' +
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
  }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'fill', 'stroke', 'theme'] });
  document.addEventListener('load', function (e) { if (e.target.nodeName === 'LINK') sheets(); }, true);
  document.addEventListener('DOMContentLoaded', show);
  window.addEventListener('load', function () { show(); sheets(); });
  setTimeout(show, 2500);
  // rules added by script after load (CSS-in-JS) are picked up for a while
  var rounds = 0, timer = setInterval(function () { sheets(); if (++rounds > 20) clearInterval(timer); }, 500);
})();
