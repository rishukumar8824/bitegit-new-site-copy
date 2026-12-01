/*
 * Bitcovex artwork, drawn from scratch as SVG. Rendered by tools/make-brand-art.py.
 * Every picture is a function of the theme ('dark' or 'light') returning { w, h, svg }.
 * All prices and quantities on the trading screens are made-up illustration values.
 */
'use strict';

const ORANGE = '#f68f15';
const UP = '#22c477';
const DOWN = '#f0465a';

/* The Bitcovex mark, traced from public/bx/logo.png (151 x 151). */
const MARK_TOP = 'M4 66.5L66 5Q75.5-3.5 85 5L144.8 64.6C134 60.5 123 57.8 111 57.8C97.5 57.8 87 61.5 77 67.5C66.5 74.5 54 79.5 39 79.5C24 79.5 12.5 75 6.5 70.5Q2.8 68.2 4 66.5Z';
const MARK_BOTTOM = 'M6 86C16 90 27 93 39.5 93C53 93 64 89.5 73 85C84 78 96 71.2 111.5 71.2C126 71.2 139 77 145.5 81.5Q148 83.2 146.3 85L85 146.3Q75.5 154.5 66 146.3Z';

function mark(cx, cy, size, fill, extra = '') {
  const s = size / 151;
  return `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${s})" fill="${fill}" ${extra}><path d="${MARK_TOP}"/><path d="${MARK_BOTTOM}"/></g>`;
}

function text(x, y, value, size, fill, weight = 400, extra = '') {
  return `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" ${extra}>${value}</text>`;
}

const rect = (x, y, w, h, r, fill, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`;

function linear(id, stops, x1 = 0, y1 = 0, x2 = 0, y2 = 1) {
  return `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops.map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a === undefined ? 1 : a}"/>`).join('')}</linearGradient>`;
}

const METAL = linear('silver', [[0, '#fbfcfd'], [0.35, '#b9bfc8'], [0.55, '#e9ecf0'], [0.78, '#868d98'], [1, '#c9ced5']], 0, 0, 1, 1) +
  linear('silverDark', [[0, '#aeb4bd'], [0.5, '#5d636d'], [1, '#8f96a0']], 0, 0, 1, 0) +
  linear('steel', [[0, '#3c4047'], [1, '#14161a']], 0, 0, 1, 1) +
  linear('amber', [[0, '#ffc063'], [0.5, '#f68f15'], [1, '#b85f05']], 0, 0, 1, 1);

/* A coin lying at an angle: edge, face, rim and the mark. */
function coin(cx, cy, r, { tilt = 0, squash = 0.92, depth = r * 0.16, edge = 'silverDark', face = 'silver', ink = '#3a3f47' } = {}) {
  const ry = r * squash;
  return `<g transform="translate(${cx} ${cy}) rotate(${tilt})">
    <ellipse cx="${depth}" cy="${depth * 0.5}" rx="${r}" ry="${ry}" fill="url(#${edge})"/>
    <ellipse rx="${r}" ry="${ry}" fill="url(#${face})"/>
    <ellipse rx="${r * 0.82}" ry="${ry * 0.82}" fill="none" stroke="#ffffff" stroke-opacity=".7" stroke-width="${r * 0.035}"/>
    <ellipse rx="${r * 0.77}" ry="${ry * 0.77}" fill="none" stroke="#000000" stroke-opacity=".18" stroke-width="${r * 0.025}"/>
    <g transform="scale(1 ${squash})">${mark(r * 0.012, r * 0.016, r * 0.95, '#ffffff', 'opacity=".75"')}${mark(0, 0, r * 0.95, ink)}</g>
  </g>`;
}

/* Seeded numbers so a picture comes out the same every run. */
function random(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

function candles(x, y, w, h, count, seed, drift = 0.15) {
  const rnd = random(seed);
  let price = 50;
  const list = [];
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = open + (rnd() - 0.5 + drift * Math.sin(i / 7)) * 9;
    list.push({ open, close, high: Math.max(open, close) + rnd() * 3.5, low: Math.min(open, close) - rnd() * 3.5, vol: 0.15 + rnd() * 0.85 });
    price = close;
  }
  const max = Math.max(...list.map((c) => c.high));
  const min = Math.min(...list.map((c) => c.low));
  const py = (v) => y + h - ((v - min) / (max - min)) * h;
  const step = w / count;
  const body = list.map((c, i) => {
    const cx = x + step * i + step / 2;
    const colour = c.close >= c.open ? UP : DOWN;
    return `<path d="M${cx} ${py(c.high)}V${py(c.low)}" stroke="${colour}" stroke-width="${Math.max(1, step * 0.12)}"/>` +
      rect(cx - step * 0.32, py(Math.max(c.open, c.close)), step * 0.64, Math.max(1.5, Math.abs(py(c.open) - py(c.close))), 1, colour);
  }).join('');
  const average = (n) => list.map((c, i) => {
    const part = list.slice(Math.max(0, i - n + 1), i + 1);
    return `${i ? 'L' : 'M'}${x + step * i + step / 2} ${py(part.reduce((a, b) => a + b.close, 0) / part.length)}`;
  }).join('');
  const lines = `<path d="${average(7)}" fill="none" stroke="#e8b33c" stroke-width="1.6"/><path d="${average(18)}" fill="none" stroke="#8b6cf0" stroke-width="1.6"/>`;
  const volume = (vy, vh) => list.map((c, i) => rect(x + step * i + step * 0.18, vy + vh - c.vol * vh, step * 0.64, c.vol * vh, 1, c.close >= c.open ? UP : DOWN, 'opacity=".55"')).join('');
  return { body: body + lines, volume, last: py(list[count - 1].close) };
}

/* ---------------------------------------------------------------- Earn card */
function earn(theme) {
  const dark = theme === 'dark';
  const w = 800, h = 480;
  let out = rect(0, 0, w, h, 0, dark ? '#000000' : '#f6f7f9');
  out += `<ellipse cx="585" cy="400" rx="190" ry="34" fill="${dark ? '#2a1a06' : '#e4e7ec'}"/>`;
  const stack = (x, base, n, face, edge) => Array.from({ length: n }, (_, i) =>
    `<g transform="translate(${x} ${base - i * 24})"><ellipse cy="16" rx="76" ry="24" fill="url(#${edge})"/><rect x="-76" width="152" height="16" fill="url(#${edge})"/><ellipse rx="76" ry="24" fill="url(#${face})"/><ellipse rx="58" ry="17" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="2.5"/></g>`).join('');
  out += stack(520, 380, 4, 'silver', 'silverDark') + stack(662, 380, 7, 'amber', 'amber');
  out += coin(540, 185, 88, { tilt: -14 });
  out += `<path d="M640 188C668 160 690 138 712 104" fill="none" stroke="${ORANGE}" stroke-width="12" stroke-linecap="round"/><path d="M686 100L720 90L717 126Z" fill="${ORANGE}" stroke="${ORANGE}" stroke-width="6" stroke-linejoin="round"/>`;
  out += mark(68, 112, 40, dark ? '#ffffff' : '#111214');
  out += `<text x="48" y="212" font-size="48" font-weight="700" fill="${dark ? '#ffffff' : '#111214'}"><tspan fill="${ORANGE}">Bitcovex</tspan> Earn</text>`;
  out += text(48, 278, 'Put your idle crypto', 32, dark ? '#8e9096' : '#5c6068');
  out += text(48, 324, 'to work.', 32, dark ? '#8e9096' : '#5c6068');
  return { w, h, svg: out };
}

/* ------------------------------------------------------- TradFi trading screen */
function tradfi() {
  const w = 1920, h = 1080;
  const line = '#24262b', muted = '#8a8f98', white = '#eef0f3', panel = '#121316';
  let out = rect(0, 0, w, h, 0, '#08090a');
  const box = (x, y, bw, bh) => rect(x, y, bw, bh, 10, panel);

  out += rect(0, 0, w, 64, 0, panel) + mark(44, 32, 30, white) + text(70, 42, 'Bitcovex', 27, white, 700);
  ['Buy Crypto', 'Markets', 'Trade', 'Futures', 'TradFi', 'Finance'].forEach((t, i) => {
    out += text(236 + i * 150, 40, t, 18, t === 'TradFi' ? ORANGE : white, 500);
  });
  out += rect(1640, 15, 124, 34, 8, ORANGE) + text(1702, 38, 'Deposit', 17, '#111214', 700, 'text-anchor="middle"');
  out += text(1800, 39, 'Assets', 17, white, 500);

  /* market header */
  out += box(8, 72, 1488, 80);
  out += `<circle cx="44" cy="112" r="19" fill="#d33a45"/>` + text(44, 119, 'T', 20, '#fff', 700, 'text-anchor="middle"');
  out += text(76, 108, 'TSLAUSDT', 24, white, 700) + text(76, 133, 'Stocks · Perpetual', 14, muted);
  out += text(272, 108, '367.87', 26, UP, 700) + text(272, 133, '+11.93 (+3.35%)', 14, UP);
  [['Mark Price', '367.86'], ['Index Price', '367.82'], ['Funding / Countdown', '0.0100% / 06:02:54'], ['24h High', '371.40'], ['24h Low', '352.10'], ['24h Volume (TSLA)', '189,214'], ['Open Interest (USDT)', '10,788,085']]
    .forEach(([k, v], i) => { const x = [440, 570, 700, 920, 1020, 1130, 1310][i]; out += text(x, 106, k, 13, muted) + text(x, 132, v, 16, white, 500); });

  /* chart */
  out += box(8, 160, 1148, 590);
  ['1m', '5m', '15m', '1H', '4H', '1D', '1W'].forEach((t, i) => {
    if (t === '1H') out += rect(24 + i * 56, 173, 40, 28, 6, '#26282e');
    out += text(44 + i * 56, 193, t, 15, t === '1H' ? white : muted, 500, 'text-anchor="middle"');
  });
  out += text(1130, 193, 'Indicators    Depth    Settings', 15, muted, 400, 'text-anchor="end"');
  out += `<path d="M8 214H1156M8 612H1156M1074 214V750" stroke="${line}"/>`;
  for (let i = 0; i < 6; i++) {
    const y = 250 + i * 66;
    out += `<path d="M8 ${y}H1074" stroke="${line}" stroke-opacity=".55"/>` + text(1090, y + 5, (390 - i * 12).toFixed(2), 14, muted);
  }
  const chart = candles(24, 252, 1040, 330, 74, 20261130);
  out += mark(530, 400, 54, '#ffffff', 'opacity=".07"') + text(566, 418, 'Bitcovex', 52, '#ffffff', 700, 'opacity=".07"');
  out += chart.body + chart.volume(636, 102);
  out += `<path d="M24 ${chart.last}H1074" stroke="${UP}" stroke-dasharray="4 5"/>` + rect(1076, chart.last - 13, 76, 26, 4, UP) + text(1114, chart.last + 5, '367.87', 14, '#06110b', 700, 'text-anchor="middle"');

  /* order book */
  out += box(1164, 160, 332, 590);
  out += text(1180, 192, 'Order Book', 17, white, 700) + text(1304, 192, 'Trades', 17, muted, 500);
  out += text(1180, 226, 'Price (USDT)', 13, muted) + text(1370, 226, 'Qty (TSLA)', 13, muted, 400, 'text-anchor="end"') + text(1480, 226, 'Total', 13, muted, 400, 'text-anchor="end"');
  const rnd = random(77);
  const side = (top, dir, colour) => {
    let total = 0;
    const rows = Array.from({ length: 11 }, (_, i) => { const q = 0.4 + rnd() * 17; total += q; return { price: 367.87 + dir * (i + 1) * 0.01, q, total }; });
    (dir > 0 ? rows.slice().reverse() : rows).forEach((r, i) => {
      const y = top + i * 21;
      out += rect(1488 - 300 * r.total / total, y - 15, 300 * r.total / total, 20, 0, colour, 'opacity=".13"') +
        text(1180, y, r.price.toFixed(2), 14, colour) + text(1370, y, r.q.toFixed(2), 14, white, 400, 'text-anchor="end"') + text(1480, y, r.total.toFixed(2), 14, white, 400, 'text-anchor="end"');
    });
  };
  side(254, 1, DOWN);
  out += text(1180, 500, '367.87 ↑', 25, UP, 700) + text(1480, 498, '367.86', 15, muted, 400, 'text-anchor="end"');
  side(534, -1, UP);

  /* order form */
  out += box(1504, 72, 408, 1000);
  out += rect(1520, 92, 182, 40, 8, '#1e2025') + text(1611, 118, 'Cross', 16, white, 500, 'text-anchor="middle"');
  out += rect(1714, 92, 182, 40, 8, '#1e2025') + text(1805, 118, '10x', 16, white, 500, 'text-anchor="middle"');
  ['Limit', 'Market', 'Trigger'].forEach((t, i) => { out += text(1520 + i * 96, 172, t, 16, i ? muted : white, i ? 400 : 700); });
  out += `<path d="M1520 184H1556" stroke="${ORANGE}" stroke-width="3"/>`;
  const field = (y, label, value, unit) => text(1520, y, label, 14, muted) + rect(1520, y + 12, 376, 50, 8, '#1b1d22') + text(1536, y + 44, value, 18, white, 500) + text(1880, y + 43, unit, 14, muted, 400, 'text-anchor="end"');
  out += field(224, 'Price', '367.87', 'USDT') + field(318, 'Quantity', '10.00', 'TSLA');
  out += `<path d="M1528 416H1888" stroke="#33363d" stroke-width="4" stroke-linecap="round"/><path d="M1528 416H1636" stroke="${ORANGE}" stroke-width="4"/><circle cx="1636" cy="416" r="8" fill="${ORANGE}"/>`;
  out += text(1520, 462, 'Available', 14, muted) + text(1896, 462, '4,986.69 USDT', 14, white, 400, 'text-anchor="end"');
  out += text(1520, 492, 'Order value', 14, muted) + text(1896, 492, '3,678.70 USDT', 14, white, 400, 'text-anchor="end"');
  out += rect(1520, 516, 182, 50, 8, UP) + text(1611, 548, 'Open Long', 17, '#06110b', 700, 'text-anchor="middle"');
  out += rect(1714, 516, 182, 50, 8, DOWN) + text(1805, 548, 'Open Short', 17, '#fff', 700, 'text-anchor="middle"');
  out += `<path d="M1504 604H1912" stroke="${line}"/>` + text(1520, 642, 'Account', 17, white, 700);
  [['Margin ratio', '7.36%'], ['Maintenance margin', '366.89 USDT'], ['Margin balance', '4,986.69 USDT'], ['Unrealized PnL', '+42.10 USDT'], ['Used margin', '367.87 USDT']]
    .forEach(([k, v], i) => { out += text(1520, 684 + i * 38, k, 14, muted) + text(1896, 684 + i * 38, v, 14, k.startsWith('Unreal') ? UP : white, 400, 'text-anchor="end"'); });
  out += rect(1520, 890, 182, 44, 8, '#1e2025') + text(1611, 918, 'Deposit', 15, white, 500, 'text-anchor="middle"');
  out += rect(1714, 890, 182, 44, 8, '#1e2025') + text(1805, 918, 'Transfer', 15, white, 500, 'text-anchor="middle"');

  /* positions */
  out += box(8, 758, 1488, 314);
  ['Positions (3)', 'Open Orders (0)', 'Order History', 'Trade History', 'Assets'].forEach((t, i) => { out += text(28 + i * 170, 796, t, 16, i ? muted : white, i ? 400 : 700); });
  out += `<path d="M28 810H128" stroke="${ORANGE}" stroke-width="3"/><path d="M8 818H1496" stroke="${line}"/>`;
  const cols = [28, 240, 380, 530, 680, 850, 1010, 1190, 1350];
  ['Symbol', 'Size', 'Entry Price', 'Mark Price', 'Liq. Price', 'Margin', 'Unrealized PnL', 'TP / SL', 'Close'].forEach((t, i) => { out += text(cols[i], 848, t, 13, muted); });
  [['TSLAUSDT', 'Long 10x', '10.00 TSLA', '364.10', '367.86', '331.42', '367.87 USDT', '+37.60 (+10.22%)', 1],
    ['XAUUSDT', 'Long 20x', '0.50 XAU', '4,481.20', '4,496.41', '4,268.00', '112.41 USDT', '+7.60 (+6.76%)', 1],
    ['NAS100USDT', 'Short 5x', '0.05 NAS100', '23,334.50', '23,352.30', '27,880.00', '233.52 USDT', '-0.89 (-0.38%)', 0]]
    .forEach(([s, kind, size, entry, now, liq, margin, pnl, up], r) => {
      const y = 896 + r * 62;
      out += text(cols[0], y, s, 15, white, 700) + text(cols[0], y + 20, kind, 12, up ? UP : DOWN);
      [size, entry, now, liq, margin].forEach((v, i) => { out += text(cols[i + 1], y + 8, v, 14, white); });
      out += text(cols[6], y + 8, pnl, 14, up ? UP : DOWN, 500) + text(cols[7], y + 8, '— / —  ＋', 14, muted);
      out += rect(cols[8], y - 12, 118, 32, 6, '#1e2025') + text(cols[8] + 59, y + 9, 'Market Close', 13, white, 500, 'text-anchor="middle"');
    });
  return { w, h, svg: out };
}

/* -------------------------------------------------------------------- Phones */
/* A 390 x 800 phone with a spot trading screen, drawn at 0,0. */
function phone() {
  const white = '#eef0f3', muted = '#858a93';
  let out = rect(-3, 150, 6, 74, 3, '#666c76') + rect(387, 190, 6, 104, 3, '#666c76');
  out += rect(0, 0, 390, 820, 58, 'url(#silverDark)') + rect(4, 4, 382, 812, 54, '#050506') + rect(14, 14, 362, 792, 46, '#0c0d0f');
  out += rect(134, 26, 122, 34, 17, '#000000');
  out += text(46, 50, '9:41', 15, white, 700);
  out += [0, 1, 2, 3].map((i) => rect(292 + i * 6, 48 - i * 3, 4, 4 + i * 3, 1, white)).join('') + rect(322, 38, 28, 13, 4, 'none', `stroke="${white}" stroke-opacity=".6"`) + rect(324, 40, 20, 9, 2, white);
  out += `<path d="M40 90l-8 8 8 8" fill="none" stroke="${white}" stroke-width="2.5"/>` + text(54, 105, 'BTC/USDT', 21, white, 700) + mark(348, 98, 20, white);
  out += text(32, 140, 'Price', 13, white, 700) + text(86, 140, 'Overview', 13, muted) + `<path d="M32 150H64" stroke="${ORANGE}" stroke-width="3"/>`;
  out += text(32, 194, '70,979.64', 32, UP, 700) + text(32, 218, '≈ $70,979.64  +1.24%', 12, muted);
  [['24h High', '71,672.30'], ['24h Low', '69,500.00'], ['24h Vol (BTC)', '6.8K'], ['24h Vol (USDT)', '493.7M']].forEach(([k, v], i) => {
    out += text(230, 172 + i * 18, k, 10, muted) + text(358, 172 + i * 18, v, 10, white, 500, 'text-anchor="end"');
  });
  ['Time', '15m', '1h', '4h', '1D', 'More', 'Depth'].forEach((t, i) => {
    const x = [32, 80, 126, 166, 206, 248, 312][i];
    if (t === '4h') out += rect(x - 8, 251, 30, 22, 5, '#23252b');
    out += text(x, 266, t, 11, t === '4h' ? white : muted, t === '4h' ? 700 : 400);
  });
  const chart = candles(28, 300, 290, 222, 36, 4242, 0.25);
  [0, 1, 2, 3, 4].forEach((i) => { out += `<path d="M24 ${296 + i * 58}H366" stroke="#1c1e23"/>` + text(362, 292 + i * 58, (72400 - i * 800).toLocaleString('en-US'), 8, muted, 400, 'text-anchor="end"'); });
  out += mark(143, 420, 24, '#ffffff', 'opacity=".12"') + text(160, 428, 'Bitcovex', 22, '#ffffff', 700, 'opacity=".12"');
  out += chart.body + chart.volume(540, 56);
  out += text(32, 624, 'MACD (12,26,9)', 10, muted);
  const rnd = random(99);
  for (let i = 0; i < 36; i++) {
    const v = Math.sin(i / 5) * 22 + (rnd() - 0.5) * 8;
    out += rect(30 + i * 8, v > 0 ? 662 - v : 662, 5, Math.abs(v), 1, v > 0 ? UP : DOWN);
  }
  ['MA', 'EMA', 'BOLL', 'SAR', 'VOL', 'MACD', 'KDJ', 'RSI'].forEach((t, i) => { out += text(32 + i * 42, 712, t, 10, t === 'MA' || t === 'MACD' ? white : muted, 500); });
  out += rect(32, 732, 158, 46, 12, UP) + text(111, 761, 'Buy', 16, '#06110b', 700, 'text-anchor="middle"');
  out += rect(200, 732, 158, 46, 12, DOWN) + text(279, 761, 'Sell', 16, '#fff', 700, 'text-anchor="middle"');
  out += rect(135, 790, 120, 5, 3, '#ffffff');
  return out;
}

const placed = (x, y, scale, tilt) => `<g transform="translate(${x} ${y}) rotate(${tilt} ${195 * scale} ${410 * scale}) scale(${scale})">${phone()}</g>`;

function fade(w, h, from) {
  return `<mask id="fade">${rect(0, 0, w, h, 0, 'url(#fadeShade)')}</mask>` + linear('fadeShade', [[0, '#fff'], [from, '#fff'], [1, '#000']]);
}

/* transparent cut-outs for the desktop pages */
function phoneHome() {
  const w = 770, h = 936;
  return { w, h, clear: true, svg: `${fade(w, h, 0.8)}<g mask="url(#fade)">${placed(160, 34, 1.12, 7)}</g>` };
}
function phoneDownload() {
  const w = 600, h = 1120;
  return { w, h, clear: true, svg: `${fade(w, h, 0.88)}<g mask="url(#fade)">${placed(26, 36, 1.34, 5)}</g>` };
}

function waves(w, h, dark) {
  let out = rect(0, 0, w, h, 0, dark ? '#000000' : '#ffffff');
  out += linear('band', dark ? [[0, '#000', 0], [0.4, '#2c2e33'], [1, '#000', 0]] : [[0, '#fff', 0], [0.4, '#e4e7eb'], [1, '#fff', 0]], 0, 0, 0, 1);
  for (let i = 0; i < 6; i++) {
    const y = h * 0.2 + i * h * 0.12;
    out += `<path d="M0 ${y}C${w * 0.25} ${y - 46} ${w * 0.45} ${y + 52} ${w * 0.7} ${y}S${w * 0.95} ${y - 30} ${w} ${y - 8}V${y + 58}C${w * 0.75} ${y + 18} ${w * 0.5} ${y + 110} ${w * 0.25} ${y + 50}S0 ${y + 54} 0 ${y + 54}Z" fill="url(#band)" opacity=".8"/>`;
  }
  return out;
}
function phoneHomeMobile(theme) {
  const w = 1125, h = 1020, dark = theme === 'dark';
  return { w, h, svg: `${waves(w, h, dark)}${fade(w, h, 0.84)}<g mask="url(#fade)">${placed(324, 30, 1.22, 6)}</g>` };
}
function phoneDownloadMobile(theme) {
  const w = 1125, h = 1050, dark = theme === 'dark';
  return { w, h, svg: `${waves(w, h, dark)}${fade(w, h, 0.84)}<g mask="url(#fade)">${placed(322, 26, 1.28, 4)}</g>` };
}

/* -------------------------------------------------------------------- Shield */
function shieldShape(cx, top, width, height) {
  const l = cx - width / 2, r = cx + width / 2;
  return `M${l} ${top + 18}Q${l} ${top} ${l + 18} ${top}H${r - 18}Q${r} ${top} ${r} ${top + 18}V${top + height * 0.58}C${r} ${top + height * 0.78} ${cx + width * 0.2} ${top + height * 0.93} ${cx} ${top + height}C${cx - width * 0.2} ${top + height * 0.93} ${l} ${top + height * 0.78} ${l} ${top + height * 0.58}Z`;
}
function shieldAt(cx, top, width) {
  const height = width * 1.24;
  const size = width * 0.56;
  return `<path d="${shieldShape(cx, top, width, height)}" fill="url(#silverDark)"/>
    <path d="${shieldShape(cx, top + width * 0.025, width * 0.95, height * 0.952)}" fill="url(#silver)"/>
    <path d="${shieldShape(cx, top + width * 0.085, width * 0.82, height * 0.84)}" fill="none" stroke="#ffffff" stroke-opacity=".8" stroke-width="${width * 0.012}"/>
    ${mark(cx + width * 0.01, top + height * 0.45 + width * 0.012, size, '#ffffff')}
    ${mark(cx, top + height * 0.45, size, 'url(#steel)')}`;
}
function shield(theme) {
  const w = 842, h = 697, dark = theme === 'dark';
  return { w, h, svg: `${rect(0, 0, w, h, 0, dark ? '#0e0f12' : '#ffffff')}<ellipse cx="421" cy="636" rx="190" ry="20" fill="${dark ? '#000000' : '#e3e6ea'}"/>${shieldAt(421, 70, 440)}` };
}
function shieldTall() {
  const w = 840, h = 1118;
  return { w, h, clear: true, svg: shieldAt(420, 190, 600) };
}
function shieldWide() {
  const w = 840, h = 318;
  return { w, h, clear: true, svg: `${fade(w, h, 0.5)}<g mask="url(#fade)">${shieldAt(420, 14, 330)}</g>` };
}

/* ------------------------------------------------------------------ Referral */
function referral(theme) {
  const w = 1000, h = 1000, dark = theme === 'dark';
  let out = rect(0, 0, w, h, 0, dark ? '#000000' : '#ffffff');
  out += `<ellipse cx="500" cy="820" rx="340" ry="62" fill="${dark ? '#17181c' : '#e8eaee'}"/>`;
  /* plate */
  out += `<path d="M180 700L500 560L820 700L500 850Z" fill="url(#silver)"/><path d="M180 700L500 850V886L180 736Z" fill="url(#silverDark)"/><path d="M820 700L500 850V886L820 736Z" fill="url(#steel)"/>`;
  /* box */
  out += `<path d="M270 500L500 610V790L270 680Z" fill="url(#silverDark)"/><path d="M730 500L500 610V790L730 680Z" fill="url(#steel)"/>`;
  out += `<path d="M270 480L500 380L730 480L500 590Z" fill="url(#amber)"/><path d="M270 480L500 590V614L270 504Z" fill="#c96d08"/><path d="M730 480L500 590V614L730 504Z" fill="#8f4b04"/>`;
  out += `<path d="M390 466L420 452L590 534L560 548Z" fill="#241403"/>`;
  out += `<g transform="matrix(1 .478 0 1 385 596)">${mark(0, 0, 104, '#f4f6f8')}</g><g transform="matrix(1 -.478 0 1 615 596)">${mark(0, 0, 104, '#c3c9d1')}</g>`;
  /* coin going in */
  out += `<clipPath id="slot"><path d="M0 0H1000V470L592 536L420 454L0 454Z"/></clipPath><g clip-path="url(#slot)">${coin(490, 350, 150, { tilt: 16, squash: 0.96 })}</g>`;
  /* second coin */
  out += coin(748, 742, 92, { tilt: -28, squash: 0.62 });
  /* share arrow */
  out += `<path d="M668 372C676 296 712 258 766 244L756 196L884 262L792 360L782 308C736 314 704 336 668 372Z" fill="url(#amber)" stroke="#ffc063" stroke-width="3" stroke-linejoin="round"/>`;
  return { w, h, svg: out };
}

/* -------------------------------------------------------- Phone home banner */
function heroMobile() {
  const w = 1179, h = 960;
  let out = rect(0, 0, w, h, 0, '#000000');
  out += linear('ring', [[0, '#f2f4f7'], [0.45, '#4b5058'], [0.7, '#cfd4da'], [1, '#17191d']], 0, 0, 1, 1);
  let rings = '';
  for (let i = 9; i >= 0; i--) {
    rings += `<ellipse cx="${590 - i * 9}" cy="${292 + i * 17}" rx="${190 + i * 62}" ry="${62 + i * 30}" fill="none" stroke="url(#ring)" stroke-width="${22 - i}" opacity="${1 - i * 0.075}" transform="rotate(-9 590 300)"/>`;
  }
  out += `${linear('sink', [[0, '#fff'], [0.62, '#fff'], [1, '#000']])}<mask id="sinkMask">${rect(0, 0, w, 600, 0, 'url(#sink)')}</mask><g mask="url(#sinkMask)">${rings}</g>`;
  out += coin(590, 240, 150, { tilt: -18, squash: 0.94, depth: 30 });
  out += text(590, 678, 'Welcome to Bitcovex', 62, '#ffffff', 700, 'text-anchor="middle"');
  out += rect(56, 744, 1067, 144, 72, ORANGE);
  const label = '#111214';
  out += `<g fill="${label}" transform="translate(454 786)">${rect(0, 18, 58, 14, 4, label)}${rect(5, 36, 21, 24, 4, label)}${rect(32, 36, 21, 24, 4, label)}<path d="M29 16C8 18 6-2 18 1C25 3 29 10 29 16C29 10 33 3 40 1C52-2 50 18 29 16Z"/></g>`;
  out += text(534, 836, 'Sign up', 54, label, 500);
  return { w, h, svg: out };
}

/* ----------------------------------------------------------- Affiliate promo */
function affiliate(theme) {
  const w = 864, h = 438, dark = theme === 'dark';
  const ink = dark ? '#ffffff' : '#121212', soft = dark ? '#8e9096' : '#686b73';
  let out = rect(0, 0, w, h, 0, dark ? '#000000' : '#f6f7f9');
  out += text(44, 100, 'Become a Bitcovex', 46, ink, 700) + text(44, 154, 'Affiliate, Backed by', 46, ink, 700);
  out += `<text x="44" y="208" font-size="46" font-weight="700" fill="${ink}">a <tspan fill="${ORANGE}">10 Million USDT</tspan></text>`;
  out += text(44, 262, 'Bonus Fund!', 46, ink, 700);
  out += text(44, 328, 'Earn high commissions', 27, soft) + text(44, 364, 'every month!', 27, soft);
  out += `<ellipse cx="690" cy="240" rx="164" ry="56" fill="none" stroke="${dark ? '#34363c' : '#d9dce2'}" stroke-width="3" transform="rotate(-12 690 240)"/>`;
  out += `<ellipse cx="682" cy="344" rx="104" ry="34" fill="#a95a06"/><ellipse cx="682" cy="330" rx="104" ry="34" fill="url(#amber)"/>`;
  out += `<path d="M598 318C598 240 636 206 682 206S766 240 766 318C744 346 620 346 598 318Z" fill="url(#silver)"/>`;
  out += `<circle cx="682" cy="150" r="57" fill="url(#silver)"/><ellipse cx="664" cy="128" rx="20" ry="13" fill="#fff" opacity=".75"/>`;
  out += mark(682, 276, 66, '#4a505a');
  out += coin(556, 168, 34, { tilt: -24, squash: 0.8 });
  out += `<circle cx="780" cy="312" r="42" fill="${dark ? '#26282d' : '#e3e6ea'}" fill-opacity=".92" stroke="#8a8f98" stroke-opacity=".5"/><path d="M780 292V332M760 312H800" stroke="${dark ? '#fff' : '#121212'}" stroke-width="9" stroke-linecap="round"/>`;
  return { w, h, svg: out };
}

window.ART = { earn, tradfi, phoneHome, phoneDownload, phoneHomeMobile, phoneDownloadMobile, shield, shieldTall, shieldWide, referral, heroMobile, affiliate };

(function draw() {
  const q = new URLSearchParams(location.search);
  const make = window.ART[q.get('art')];
  if (!make) return;
  const art = make(q.get('theme') || 'dark');
  document.body.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${art.w}" height="${art.h}" viewBox="0 0 ${art.w} ${art.h}" font-family="BX, Helvetica, Arial, sans-serif"><defs>${METAL}</defs>${art.svg}</svg>`;
})();
