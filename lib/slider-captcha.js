/*
 * "Slide to complete the puzzle" check. The pictures are drawn here, so the page
 * only ever receives two images; where the gap is stays on the server.
 * Challenges and passes are held in memory: one try per challenge, one use per pass.
 */
'use strict';
const crypto = require('crypto');
const zlib = require('zlib');

const WIDTH = 320;
const HEIGHT = 180;
const SIZE = 56;
const TOLERANCE = 6;
const CHALLENGE_MS = 2 * 60 * 1000;
const PASS_MS = 5 * 60 * 1000;
const MAX_STORED = 5000;

/* ---------- small helpers ---------- */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const between = (a, b) => a + Math.random() * (b - a);

/* ---------- the six pictures: each returns a colour for every point ---------- */
function ridge(base, height) {
  const p = between(0, 6.3);
  const q = between(0, 6.3);
  const f = between(0.018, 0.035);
  return (x) => base - height * (0.6 * Math.abs(Math.sin(x * f + p)) + 0.4 * Math.abs(Math.sin(x * f * 2.7 + q)));
}

function sunset() {
  const sx = between(60, 260);
  const hills = [[ridge(130, 55), [120, 44, 78]], [ridge(155, 45), [78, 28, 66]], [ridge(180, 40), [34, 14, 40]]];
  return (x, y) => {
    for (let i = hills.length - 1; i >= 0; i -= 1) if (y > hills[i][0](x)) return mix(hills[i][1], [12, 8, 20], (y - 90) / 220);
    const sky = mix([52, 24, 92], [255, 150, 54], clamp(y / 140, 0, 1));
    const d = Math.hypot(x - sx, y - 78);
    if (d < 24) return [255, 224, 140];
    return mix(sky, [255, 196, 96], clamp(1 - (d - 24) / 70, 0, 1) * 0.7);
  };
}

function night() {
  const stars = Array.from({ length: 70 }, () => [between(0, WIDTH), between(0, 120), between(0.6, 1.8)]);
  const mx = between(50, 270);
  const my = between(30, 60);
  const far = ridge(150, 45);
  const near = ridge(180, 38);
  return (x, y) => {
    if (y > near(x)) return [8, 18, 30];
    if (y > far(x)) return mix([20, 52, 78], [10, 24, 42], (y - 100) / 80);
    if (Math.hypot(x - mx, y - my) < 20 && Math.hypot(x - mx - 9, y - my + 6) > 18) return [250, 240, 200];
    for (const s of stars) if (Math.abs(x - s[0]) < s[2] && Math.abs(y - s[1]) < s[2]) return [225, 235, 255];
    return mix([6, 12, 40], [34, 84, 138], y / HEIGHT);
  };
}

function waves() {
  const layers = Array.from({ length: 6 }, (_, i) => ({ top: 35 + i * 24, amp: between(7, 17), f: between(0.02, 0.05), p: between(0, 6.3) }));
  const colours = [[150, 232, 214], [92, 210, 200], [38, 178, 184], [18, 138, 166], [14, 100, 138], [10, 66, 104], [6, 40, 74]];
  return (x, y) => {
    let k = 0;
    for (let i = 0; i < layers.length; i += 1) {
      const l = layers[i];
      if (y > l.top + l.amp * Math.sin(x * l.f + l.p)) k = i + 1;
    }
    return mix(colours[k], [255, 255, 255], 0.1 * Math.max(0, Math.sin(x * 0.08 + y * 0.05)));
  };
}

function honeycomb() {
  const seed = between(0, 1000);
  const r = 22;
  const shade = (a, b) => {
    const v = Math.sin(a * 91.7 + b * 47.3 + seed) * 43758.5453;
    return v - Math.floor(v);
  };
  return (x, y) => {
    const q = ((Math.sqrt(3) / 3) * x - y / 3) / r;
    const s = ((2 / 3) * y) / r;
    let a = Math.round(q);
    let b = Math.round(s);
    const c = Math.round(-q - s);
    const da = Math.abs(a - q);
    const db = Math.abs(b - s);
    const dc = Math.abs(c + q + s);
    if (da > db && da > dc) a = -b - c;
    else if (db > dc) b = -a - c;
    const edge = Math.max(Math.abs(q - a), Math.abs(s - b), Math.abs(-q - s + a + b));
    const base = mix([40, 20, 74], [214, 98, 40], clamp(x / WIDTH + (shade(a, b) - 0.5) * 0.7, 0, 1));
    return edge > 0.88 ? [255, 190, 120] : mix(base, [255, 220, 170], shade(b, a) * 0.25);
  };
}

function coins() {
  const discs = Array.from({ length: 16 }, () => ({ x: between(0, WIDTH), y: between(0, HEIGHT), r: between(14, 38), gold: Math.random() > 0.4 }));
  return (x, y) => {
    let out = mix([30, 32, 40], [10, 11, 16], y / HEIGHT);
    for (const d of discs) {
      const dist = Math.hypot(x - d.x, y - d.y);
      if (dist > d.r) continue;
      const light = clamp(0.5 + (d.x - x + (d.y - y)) / (d.r * 2.4), 0, 1);
      const face = d.gold ? mix([150, 92, 10], [255, 214, 104], light) : mix([92, 98, 108], [232, 236, 242], light);
      out = dist > d.r - 3 || Math.abs(dist - d.r * 0.62) < 1.4 ? mix(face, [255, 255, 255], 0.35) : face;
    }
    return out;
  };
}

function chart() {
  let price = between(70, 120);
  const candles = Array.from({ length: 27 }, () => {
    const open = price;
    price = clamp(price + between(-30, 30), 35, 150);
    return { open, close: price, high: Math.min(open, price) - between(3, 16), low: Math.max(open, price) + between(3, 16) };
  });
  const p = between(0, 6.3);
  return (x, y) => {
    const i = Math.floor(x / 12);
    const c = candles[i];
    if (c) {
      const cx = x - i * 12;
      const colour = c.close < c.open ? [38, 190, 120] : [238, 76, 84];
      if (cx > 2 && cx < 10 && y > Math.min(c.open, c.close) && y < Math.max(c.open, c.close) + 2) return colour;
      if (cx > 5 && cx < 7 && y > c.high && y < c.low) return colour;
    }
    if (Math.abs(y - (110 + 32 * Math.sin(x * 0.03 + p) + 10 * Math.sin(x * 0.11))) < 1.6) return [247, 166, 0];
    if (x % 40 < 1 || y % 30 < 1) return [48, 54, 68];
    return mix([22, 28, 44], [10, 12, 20], y / HEIGHT);
  };
}

const SCENES = [sunset, night, waves, honeycomb, coins, chart];

/* ---------- puzzle piece shapes, in a SIZE x SIZE box ---------- */
function polygon(points) {
  return (u, v) => {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const [xi, yi] = points[i];
      const [xj, yj] = points[j];
      if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
}
const around = (n, radius, turn) => Array.from({ length: n }, (_, i) => {
  const a = turn + (i * 2 * Math.PI) / n;
  const r = Array.isArray(radius) ? radius[i % radius.length] : radius;
  return [SIZE / 2 + r * Math.cos(a), SIZE / 2 + r * Math.sin(a)];
});
const SHAPES = [
  // jigsaw: a square with a knob above and to the right, and a notch on the left
  (u, v) => (((u >= 4 && u <= 42 && v >= 14 && v <= 52) || Math.hypot(u - 23, v - 12) <= 9 || Math.hypot(u - 44, v - 33) <= 9) && Math.hypot(u - 6, v - 33) > 8),
  polygon(around(6, 27, 0)),
  (u, v) => Math.hypot(u - SIZE / 2, v - SIZE / 2) <= 25,
  polygon(around(10, [28, 15], -Math.PI / 2)),
  polygon([[28, 2], [54, 28], [28, 54], [2, 28]]),
  polygon([[28, 2], [52, 10], [50, 34], [28, 54], [6, 34], [4, 10]])
];

// How much of each pixel the shape covers, 0..1.
function coverage(shape) {
  const out = new Float32Array(SIZE * SIZE);
  for (let v = 0; v < SIZE; v += 1) {
    for (let u = 0; u < SIZE; u += 1) {
      let hits = 0;
      for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) if (shape(u + (a + 0.5) / 3, v + (b + 0.5) / 3)) hits += 1;
      out[v * SIZE + u] = hits / 9;
    }
  }
  return out;
}
function isEdge(cover, u, v) {
  if (cover[v * SIZE + u] < 0.5) return false;
  for (const [du, dv] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
    const a = u + du;
    const b = v + dv;
    if (a < 0 || b < 0 || a >= SIZE || b >= SIZE || cover[b * SIZE + a] < 0.5) return true;
  }
  return false;
}

/* ---------- PNG ---------- */
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let c = 0xffffffff;
  for (let i = 0; i < body.length; i += 1) c = CRC[(c ^ body[i]) & 255] ^ (c >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}
function png(pixels, width, height, channels) {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 2; // each row stored as the difference from the one above
    for (let x = 0; x < stride; x += 1) {
      raw[y * (stride + 1) + 1 + x] = (pixels[y * stride + x] - (y ? pixels[(y - 1) * stride + x] : 0)) & 255;
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = channels === 4 ? 6 : 2;
  const file = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
  return `data:image/png;base64,${file.toString('base64')}`;
}

/* ---------- one puzzle ---------- */
function draw(sceneIndex, shapeIndex) {
  const colour = SCENES[sceneIndex]();
  const cover = coverage(SHAPES[shapeIndex]);
  const picture = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const c = colour(x, y);
      const grain = (Math.random() - 0.5) * 5;
      for (let k = 0; k < 3; k += 1) picture[(y * WIDTH + x) * 3 + k] = clamp(Math.round(c[k] + grain), 0, 255);
    }
  }

  const x = crypto.randomInt(SIZE + 26, WIDTH - SIZE - 6);
  const y = crypto.randomInt(8, HEIGHT - SIZE - 8);

  const piece = Buffer.alloc(SIZE * HEIGHT * 4);
  for (let v = 0; v < SIZE; v += 1) {
    for (let u = 0; u < SIZE; u += 1) {
      const a = cover[v * SIZE + u];
      if (!a) continue;
      const from = ((y + v) * WIDTH + x + u) * 3;
      const to = ((y + v) * SIZE + u) * 4;
      const edge = isEdge(cover, u, v);
      for (let k = 0; k < 3; k += 1) piece[to + k] = edge ? 255 : Math.min(255, picture[from + k] + 18);
      piece[to + 3] = Math.round(a * 255);
    }
  }

  const bg = Buffer.from(picture);
  const gap = (gx, gy, depth) => {
    for (let v = 0; v < SIZE; v += 1) {
      for (let u = 0; u < SIZE; u += 1) {
        const a = cover[v * SIZE + u];
        if (!a) continue;
        const at = ((gy + v) * WIDTH + gx + u) * 3;
        const edge = isEdge(cover, u, v);
        for (let k = 0; k < 3; k += 1) bg[at + k] = Math.round(bg[at + k] + ((edge ? 235 : 0) - bg[at + k]) * a * (edge ? 0.75 : depth));
      }
    }
  };
  gap(x, y, 0.62);
  // a second gap at another height, so the position cannot be read from darkness alone
  const decoyY = y > (HEIGHT - SIZE) / 2 ? y - SIZE - 6 : y + SIZE + 6;
  if (decoyY >= 2 && decoyY <= HEIGHT - SIZE - 2) {
    let dx = crypto.randomInt(SIZE + 26, WIDTH - SIZE - 6);
    if (Math.abs(dx - x) < 40) dx = x > WIDTH / 2 ? x - 70 : x + 70;
    gap(clamp(dx, SIZE + 8, WIDTH - SIZE - 6), decoyY, 0.5);
  }

  return { x, background: png(bg, WIDTH, HEIGHT, 3), piece: png(piece, SIZE, HEIGHT, 4) };
}

/* ---------- challenges and passes ---------- */
function createSliderCaptcha(options = {}) {
  const now = options.now || Date.now;
  const challenges = new Map();
  const passes = new Map();
  const recentTimes = [];
  let lastScene = -1;

  function prune(map) {
    const t = now();
    for (const [key, value] of map) if (value.expires <= t) map.delete(key);
    while (map.size >= MAX_STORED) map.delete(map.keys().next().value);
  }

  function create() {
    prune(challenges);
    let scene = crypto.randomInt(SCENES.length);
    if (scene === lastScene) scene = (scene + 1) % SCENES.length;
    lastScene = scene;
    const puzzle = draw(scene, crypto.randomInt(SHAPES.length));
    const id = crypto.randomBytes(18).toString('hex');
    challenges.set(id, { x: puzzle.x, at: now(), expires: now() + CHALLENGE_MS });
    return { id, width: WIDTH, height: HEIGHT, pieceWidth: SIZE, background: puzzle.background, piece: puzzle.piece };
  }

  // trail: [[milliseconds since the drag began, position], ...]
  function verify(id, x, trail) {
    const challenge = challenges.get(String(id || ''));
    if (!challenge) return { ok: false, expired: true };
    challenges.delete(String(id)); // one try only
    if (challenge.expires <= now()) return { ok: false, expired: true };
    if (now() - challenge.at < 400) return { ok: false };
    if (!Array.isArray(trail) || trail.length < 5 || trail.length > 600) return { ok: false };
    const took = Number(trail[trail.length - 1][0]) - Number(trail[0][0]);
    if (!(took >= 150 && took <= CHALLENGE_MS)) return { ok: false };
    if (!(Math.abs(Number(x) - challenge.x) <= TOLERANCE)) return { ok: false };

    prune(passes);
    const token = crypto.randomBytes(24).toString('hex');
    passes.set(token, { expires: now() + PASS_MS });
    const result = { ok: true, token, seconds: Math.round(took / 100) / 10 };
    // A comparison is shown only when there are enough real solves to compare with.
    if (recentTimes.length >= 30) result.fasterThan = Math.round((recentTimes.filter((t) => t > took).length / recentTimes.length) * 100);
    recentTimes.push(took);
    if (recentTimes.length > 500) recentTimes.shift();
    return result;
  }

  function consume(token) {
    const pass = passes.get(String(token || ''));
    if (!pass) return false;
    passes.delete(String(token));
    return pass.expires > now();
  }

  return { create, verify, consume, peek: (id) => challenges.get(id) };
}

// GET /api/captcha/slider and POST /api/captcha/slider/verify
function registerSliderCaptcha(app, options = {}) {
  const captcha = createSliderCaptcha(options);
  const hits = new Map();
  function limited(req) {
    const key = req.ip || 'unknown';
    const t = Date.now();
    if (hits.size > MAX_STORED) hits.clear();
    const entry = hits.get(key);
    if (!entry || entry.until <= t) {
      hits.set(key, { n: 1, until: t + 60000 });
      return false;
    }
    entry.n += 1;
    return entry.n > 60;
  }

  app.get('/api/captcha/slider', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (limited(req)) return res.status(429).json({ message: 'Too many tries. Please wait a minute.' });
    return res.json(captcha.create());
  });
  app.post('/api/captcha/slider/verify', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (limited(req)) return res.status(429).json({ message: 'Too many tries. Please wait a minute.' });
    const body = req.body || {};
    return res.json(captcha.verify(body.id, body.x, body.trail));
  });

  // With CAPTCHA_ENFORCE=1 these routes refuse requests without a solved puzzle. Leave it off
  // until every client (website and apps) shows the puzzle.
  app.post(['/api/p2p/login', '/api/signup/send-code'], (req, res, next) => {
    if (process.env.CAPTCHA_ENFORCE !== '1') return next();
    if (captcha.consume(req.body && req.body.captchaToken)) return next();
    return res.status(400).json({ message: 'Please complete the puzzle check and try again.', code: 'CAPTCHA_REQUIRED' });
  });
  return captcha;
}

module.exports = { createSliderCaptcha, registerSliderCaptcha };
