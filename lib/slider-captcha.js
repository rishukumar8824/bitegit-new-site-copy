/*
 * "Slide to complete the puzzle" check, the same one the Android app shows. The six pictures
 * (lib/puzzle-scenes) are our own 3D renders and the cutting is done here, so the page only
 * ever receives two images; where the gap is stays on the server.
 * Challenges and passes are held in memory: one try per challenge, one use per pass.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');

const deflate = promisify(zlib.deflate);

// Sizes in the units of the card on screen (the app's dp).
const ART_W = 302;
const SIDE = 56; // side of the piece
const INSET = 11; // free edge left and right of where the piece travels
const ROOM = ART_W - SIDE - 2 * INSET;
const MARGIN = 14; // room around the piece for its shadow
const TOLERANCE = 6;

// The picture sent out, in pixels, and how many pixels one unit is.
const OUT_W = 480;
const OUT_H = 320;
const SCALE = OUT_W / ART_W;
const ART_H = OUT_H / SCALE;

const CHALLENGE_MS = 2 * 60 * 1000;
const PASS_MS = 5 * 60 * 1000;
const MAX_STORED = 5000;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const between = (a, b) => a + Math.random() * (b - a);

/* ---------- the pictures ---------- */
const SCENE_COUNT = 6;
const scenes = [];

// Reads an 8-bit, non-interlaced RGB or RGBA PNG into { width, height, rgb }.
function readPng(file) {
  const data = fs.readFileSync(file);
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 3;
  const parts = [];
  while (at < data.length) {
    const length = data.readUInt32BE(at);
    const type = data.toString('ascii', at + 4, at + 8);
    const body = data.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || (body[9] !== 2 && body[9] !== 6) || body[12] !== 0) throw new Error(`Unsupported picture: ${file}`);
      channels = body[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') parts.push(body);
    at += length + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y ? pixels[(y - 1) * stride + x] : 0;
      const corner = y && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const a = Math.abs(p - left);
        const b = Math.abs(p - up);
        const c = Math.abs(p - corner);
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + guess) & 255;
    }
  }
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i += 1) pixels.copy(rgb, i * 3, i * channels, i * channels + 3);
  return { width, height, rgb };
}

function scene(index) {
  if (!scenes[index]) scenes[index] = readPng(path.join(__dirname, 'puzzle-scenes', `scene${index + 1}.png`));
  return scenes[index];
}

// A fresh view of a picture each time (another crop, sometimes mirrored, a slightly different
// light), so a stored copy of the picture cannot simply be compared with what is sent.
function view(index) {
  const source = scene(index);
  const left = crypto.randomInt(source.width - OUT_W + 1);
  const top = crypto.randomInt(source.height - OUT_H + 1);
  const mirrored = crypto.randomInt(2) === 1;
  const light = between(0.93, 1.07);
  const tint = [light * between(0.96, 1.04), light * between(0.96, 1.04), light * between(0.96, 1.04)];
  const out = Buffer.alloc(OUT_W * OUT_H * 3);
  for (let y = 0; y < OUT_H; y += 1) {
    for (let x = 0; x < OUT_W; x += 1) {
      const from = ((top + y) * source.width + left + (mirrored ? OUT_W - 1 - x : x)) * 3;
      const to = (y * OUT_W + x) * 3;
      for (let k = 0; k < 3; k += 1) out[to + k] = Math.min(255, Math.round(source.rgb[from + k] * tint[k]));
    }
  }
  return out;
}

/* ---------- the six outlines, in a 0..1 box (as drawn in the app) ---------- */
// ['M', x, y], ['L', x, y] or ['C', ax, ay, bx, by, x, y]
const OUTLINES = [
  // hexagon
  [['M', 0.26, 0.04], ['L', 0.74, 0.04], ['L', 1, 0.5], ['L', 0.74, 0.96], ['L', 0.26, 0.96], ['L', 0, 0.5]],
  // triangle
  [['M', 0.08, 0.08], ['C', 0.1, 0.04, 0.9, 0.04, 0.92, 0.08], ['C', 0.96, 0.12, 0.57, 0.92, 0.5, 0.93], ['C', 0.43, 0.92, 0.04, 0.12, 0.08, 0.08]],
  // play
  [['M', 0.1, 0.08], ['C', 0.14, 0.02, 0.95, 0.43, 0.95, 0.5], ['C', 0.95, 0.57, 0.14, 0.98, 0.1, 0.92], ['C', 0.06, 0.88, 0.06, 0.12, 0.1, 0.08]],
  // jigsaw
  [['M', 0, 0.1], ['L', 0.82, 0.1], ['L', 0.82, 0.4], ['C', 1.06, 0.32, 1.06, 0.74, 0.82, 0.66], ['L', 0.82, 0.94],
    ['L', 0.52, 0.94], ['C', 0.6, 0.72, 0.24, 0.72, 0.32, 0.94], ['L', 0, 0.94]],
  // heart
  [['M', 0.5, 0.24], ['C', 0.62, -0.02, 1, 0.02, 1, 0.36], ['C', 1, 0.62, 0.7, 0.8, 0.5, 0.97],
    ['C', 0.3, 0.8, 0, 0.62, 0, 0.36], ['C', 0, 0.02, 0.38, -0.02, 0.5, 0.24]],
  // knob
  [['M', 0.05, 0.22], ['L', 0.37, 0.22], ['C', 0.24, -0.07, 0.76, -0.07, 0.63, 0.22], ['L', 0.95, 0.22], ['L', 0.95, 0.96], ['L', 0.05, 0.96]]
];

function flatten(outline) {
  const points = [];
  let last = [0, 0];
  for (const [kind, ...v] of outline) {
    if (kind === 'C') {
      const [ax, ay, bx, by, x, y] = v;
      for (let i = 1; i <= 20; i += 1) {
        const t = i / 20;
        const s = 1 - t;
        points.push([
          (s * s * s * last[0] + 3 * s * s * t * ax + 3 * s * t * t * bx + t * t * t * x),
          (s * s * s * last[1] + 3 * s * s * t * ay + 3 * s * t * t * by + t * t * t * y)
        ]);
      }
      last = [x, y];
    } else {
      points.push([v[0], v[1]]);
      last = [v[0], v[1]];
    }
  }
  return points.map(([x, y]) => [x * SIDE, y * SIDE]);
}

// Distance from the outline, in units: positive inside the shape, negative outside.
function distance(points, u, v) {
  let best = Infinity;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [x1, y1] = points[j];
    const [x2, y2] = points[i];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = dx * dx + dy * dy;
    const t = length ? clamp(((u - x1) * dx + (v - y1) * dy) / length, 0, 1) : 0;
    const ex = u - x1 - t * dx;
    const ey = v - y1 - t * dy;
    best = Math.min(best, ex * ex + ey * ey);
    if (y1 > v !== y2 > v && u < ((x2 - x1) * (v - y1)) / (y2 - y1) + x1) inside = !inside;
  }
  return (inside ? 1 : -1) * Math.sqrt(best);
}

// Each shape's distances are worked out once on a grid and read from it afterwards.
const FIELD_FROM = -18;
const FIELD_STEP = 0.5;
const FIELD_N = Math.ceil((SIDE - 2 * FIELD_FROM) / FIELD_STEP) + 1;
const fields = [];
function field(shape) {
  if (!fields[shape]) {
    const points = flatten(OUTLINES[shape]);
    const grid = new Float32Array(FIELD_N * FIELD_N);
    for (let j = 0; j < FIELD_N; j += 1) {
      for (let i = 0; i < FIELD_N; i += 1) grid[j * FIELD_N + i] = distance(points, FIELD_FROM + i * FIELD_STEP, FIELD_FROM + j * FIELD_STEP);
    }
    fields[shape] = (u, v) => {
      const x = clamp((u - FIELD_FROM) / FIELD_STEP, 0, FIELD_N - 1.001);
      const y = clamp((v - FIELD_FROM) / FIELD_STEP, 0, FIELD_N - 1.001);
      const i = Math.floor(x);
      const j = Math.floor(y);
      const a = x - i;
      const b = y - j;
      const at = j * FIELD_N + i;
      return (grid[at] * (1 - a) + grid[at + 1] * a) * (1 - b) + (grid[at + FIELD_N] * (1 - a) + grid[at + FIELD_N + 1] * a) * b;
    };
  }
  return fields[shape];
}

/* ---------- painting ---------- */
// how much of a pixel lies on the inner side of an edge `d` units away
const cover = (d) => clamp(d * SCALE + 0.5, 0, 1);
// a soft edge: 0..1 across about two sigmas either side
const soft = (d, sigma) => 1 / (1 + Math.exp((-1.7 * d) / sigma));
// a blurred line of the given width along the outline
const band = (d, width, sigma) => soft(d + width / 2, sigma) - soft(d - width / 2, sigma);
// three stops along a diagonal
const stops = (t, a, b, c) => (t < 0.5 ? a + (b - a) * t * 2 : b + (c - b) * (t - 0.5) * 2);

// The gap: sunk into the picture, shaded along its upper edge and catching light along the lower one.
function cutGap(picture, sd, left, top) {
  const x0 = Math.max(0, Math.floor((left - 2) * SCALE));
  const x1 = Math.min(OUT_W, Math.ceil((left + SIDE + 2) * SCALE));
  const y0 = Math.max(0, Math.floor((top - 2) * SCALE));
  const y1 = Math.min(OUT_H, Math.ceil((top + SIDE + 2) * SCALE));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const u = (x + 0.5) / SCALE - left;
      const v = (y + 0.5) / SCALE - top;
      const d = sd(u, v);
      const inside = cover(d);
      const rim = clamp((0.6 - Math.abs(d)) * SCALE + 0.5, 0, 1);
      if (!inside && !rim) continue;
      const shade = 0.9 * band(sd(u, v - 2.5), 7, 2.2) * inside;
      const gleam = rim * stops(clamp((u + v) / (SIDE * 1.4), 0, 1), 0.25, 0.35, 0.7);
      const at = (y * OUT_W + x) * 3;
      for (let k = 0; k < 3; k += 1) {
        let c = picture[at + k] * (1 - 0.55 * inside) * (1 - shade);
        c += (255 - c) * gleam;
        picture[at + k] = Math.round(c);
      }
    }
  }
}

// The piece: a slab of glass holding the part that was cut out, with its shadow.
function cutPiece(picture, sd, left, top) {
  const size = Math.round((SIDE + 2 * MARGIN) * SCALE);
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = (x + 0.5) / SCALE - MARGIN;
      const v = (y + 0.5) / SCALE - MARGIN;
      const d = sd(u, v);
      // colour held multiplied by its opacity while the layers are added
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0.7 * soft(sd(u - 2, v - 4), 2.6);
      const inside = cover(d);
      if (inside) {
        const px = clamp(Math.floor((left + u) * SCALE), 0, OUT_W - 1);
        const py = clamp(Math.floor((top + v) * SCALE), 0, OUT_H - 1);
        const from = (py * OUT_W + px) * 3;
        let colour = [picture[from], picture[from + 1], picture[from + 2]];
        const lay = (value, alpha) => { colour = colour.map((c) => c + (value - c) * alpha); };
        const t = clamp((u + v) / (SIDE * 2), 0, 1);
        lay(255, stops(t, 0.3, 0.04, 0.15)); // the glass
        lay(255, 0.85 * band(d, 5.5, 1.8)); // light along the inside
        lay(0, 0.45 * band(sd(u + 1.8, v + 2.2), 2.5, 1.4)); // shade along the lower side
        r = colour[0] * inside + r * (1 - inside);
        g = colour[1] * inside + g * (1 - inside);
        b = colour[2] * inside + b * (1 - inside);
        a = inside + a * (1 - inside);
      }
      const rim = clamp((0.75 - Math.abs(d)) * SCALE + 0.5, 0, 1) * stops(clamp((u + v) / (SIDE * 2), 0, 1), 1, 0.45, 0.95);
      if (rim) {
        r = 255 * rim + r * (1 - rim);
        g = 255 * rim + g * (1 - rim);
        b = 255 * rim + b * (1 - rim);
        a = rim + a * (1 - rim);
      }
      if (a < 0.004) continue;
      const at = (y * size + x) * 4;
      out[at] = clamp(Math.round(r / a), 0, 255);
      out[at + 1] = clamp(Math.round(g / a), 0, 255);
      out[at + 2] = clamp(Math.round(b / a), 0, 255);
      out[at + 3] = Math.round(a * 255);
    }
  }
  return { pixels: out, size };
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
// `mask` drops the lowest bits of every value, which makes a photograph much smaller to send.
async function png(pixels, width, height, channels, mask = 255) {
  const stride = width * channels;
  const half = (255 - mask) >> 1;
  const values = mask === 255 ? pixels : Buffer.from(pixels).map((v) => Math.min(255, v + half) & mask);
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 4; // each value stored as the difference from its nearest neighbour
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? values[y * stride + x - channels] : 0;
      const up = y ? values[(y - 1) * stride + x] : 0;
      const corner = y && x >= channels ? values[(y - 1) * stride + x - channels] : 0;
      const p = left + up - corner;
      const a = Math.abs(p - left);
      const b = Math.abs(p - up);
      const c = Math.abs(p - corner);
      raw[y * (stride + 1) + 1 + x] = (values[y * stride + x] - (a <= b && a <= c ? left : b <= c ? up : corner)) & 255;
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
    chunk('IDAT', await deflate(raw, { level: 5 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
  return `data:image/png;base64,${file.toString('base64')}`;
}

/* ---------- one puzzle ---------- */
async function draw(sceneIndex, shapeIndex) {
  const picture = view(sceneIndex);
  const sd = field(shapeIndex);
  // where the app puts the gap
  const x = INSET + ROOM * between(0.42, 0.94);
  const y = (ART_H - SIDE) * between(0.28, 0.78);
  const piece = cutPiece(picture, sd, x, y);
  cutGap(picture, sd, x, y);
  const [background, pieceImage] = await Promise.all([
    png(picture, OUT_W, OUT_H, 3, 252),
    png(piece.pixels, piece.size, piece.size, 4)
  ]);
  return { x, y, background, piece: pieceImage };
}

/* ---------- challenges and passes ---------- */
function createSliderCaptcha(options = {}) {
  const now = options.now || Date.now;
  const challenges = new Map();
  const passes = new Map();
  let lastScene = -1;

  function prune(map) {
    const t = now();
    for (const [key, value] of map) if (value.expires <= t) map.delete(key);
    while (map.size >= MAX_STORED) map.delete(map.keys().next().value);
  }

  async function create() {
    let index = crypto.randomInt(SCENE_COUNT);
    if (index === lastScene) index = (index + 1 + crypto.randomInt(SCENE_COUNT - 1)) % SCENE_COUNT;
    lastScene = index;
    const puzzle = await draw(index, crypto.randomInt(OUTLINES.length));
    prune(challenges);
    const id = crypto.randomBytes(18).toString('hex');
    challenges.set(id, { x: puzzle.x, at: now(), expires: now() + CHALLENGE_MS });
    return { id, side: SIDE, inset: INSET, margin: MARGIN, y: Math.round(puzzle.y * 100) / 100, background: puzzle.background, piece: puzzle.piece };
  }

  // x: how far the piece's left edge is from the picture's left edge, in units.
  // trail: [[milliseconds since the drag began, x], ...]
  function verify(id, x, trail) {
    const challenge = challenges.get(String(id || ''));
    if (!challenge) return { ok: false, expired: true };
    challenges.delete(String(id)); // one try only
    if (challenge.expires <= now()) return { ok: false, expired: true };
    if (now() - challenge.at < 400) return { ok: false };
    if (!Array.isArray(trail) || trail.length < 5 || trail.length > 600) return { ok: false };
    const took = Number(trail[trail.length - 1] && trail[trail.length - 1][0]) - Number(trail[0] && trail[0][0]);
    if (!(took >= 150 && took <= CHALLENGE_MS)) return { ok: false };
    if (typeof x !== 'number' || !(Math.abs(x - challenge.x) <= TOLERANCE)) return { ok: false };

    prune(passes);
    const token = crypto.randomBytes(24).toString('hex');
    passes.set(token, { expires: now() + PASS_MS });
    return { ok: true, token };
  }

  function consume(token) {
    if (typeof token !== 'string') return false;
    const pass = passes.get(token);
    if (!pass) return false;
    passes.delete(token);
    return pass.expires > now();
  }

  return { create, verify, consume, peek: (id) => challenges.get(id) };
}

// The website's own sign-in, sign-up code and password-reset code requests.
// The Android app signs in through /auth/*, which this does not cover.
const GUARDED_ROUTES = ['/api/p2p/login', '/api/signup/send-code', '/api/p2p/forgot-password'];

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

  app.get('/api/captcha/slider', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (limited(req)) return res.status(429).json({ message: 'Too many tries. Please wait a minute.' });
    try {
      return res.json(await captcha.create());
    } catch (error) {
      console.error('[captcha]', error.message);
      return res.status(500).json({ message: 'The puzzle could not load.' });
    }
  });
  app.post('/api/captcha/slider/verify', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (limited(req)) return res.status(429).json({ message: 'Too many tries. Please wait a minute.' });
    const body = req.body || {};
    return res.json(captcha.verify(body.id, body.x, body.trail));
  });

  // These routes refuse a request without a solved puzzle. CAPTCHA_ENFORCE=0 switches that off.
  app.post(GUARDED_ROUTES, (req, res, next) => {
    if (process.env.CAPTCHA_ENFORCE === '0') return next();
    if (captcha.consume(req.body && req.body.captchaToken)) return next();
    return res.status(400).json({ message: 'Please complete the puzzle check and try again.', code: 'CAPTCHA_REQUIRED' });
  });
  return captcha;
}

module.exports = { createSliderCaptcha, registerSliderCaptcha, GUARDED_ROUTES };
