'use strict';

/**
 * Who downloaded the Android app and who is using it, for the admin panel.
 *
 *   downloads  each time the APK is fetched from /downloads. Tied to an account only when the
 *              browser that asked was signed in; otherwise it is only counted.
 *   use        requests the app makes while signed in: version, phone model, Android version and
 *              when it was last used. No screens, taps, location or IP address are stored here.
 *
 * Records made before this existed (push registrations and sign-ins from the app) are read as they
 * are, so the list is not empty on the first day.
 *
 *   GET /api/admin/app-users            (admin)
 *   GET /api/admin/app-badges?ids=a,b   (admin)  marks for the users table
 */

const crypto = require('crypto');

const SEEN_EVERY_MS = 5 * 60 * 1000;
const SAME_DOWNLOAD_MS = 10 * 60 * 1000;
const APP_AGENT = /^okhttp\//i; // what the app's network library calls itself
const BOT_AGENT = /bot|crawl|spider|preview|facebookexternalhit|uptime|monitor/i;
const DAY = 24 * 60 * 60 * 1000;

const clean = (value, max = 60) => String(value == null ? '' : value).replace(/[^\x20-\x7e]/g, '').trim().slice(0, max);
const time = (value) => {
  const at = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(at) ? at : 0;
};
const latest = (...values) => Math.max(0, ...values.map(time));
const iso = (value) => (time(value) ? new Date(time(value)).toISOString() : null);

// A map that forgets entries once they are old, so it cannot grow without end.
function createRecent(windowMs) {
  const seen = new Map();
  return (key, now = Date.now()) => {
    if (seen.size > 5000) for (const [k, at] of seen) if (now - at >= windowMs) seen.delete(k);
    if (now - (seen.get(key) || 0) < windowMs) return true;
    seen.set(key, now);
    return false;
  };
}

function registerAppUsageTracking(app, { getCollections, appUser, webVisitor }) {
  const seenLately = createRecent(SEEN_EVERY_MS);
  const downloadedLately = createRecent(SAME_DOWNLOAD_MS);

  // Never holds a request up, and never fails one.
  const quietly = (work) => {
    Promise.resolve().then(work).catch((error) => console.error('[app-usage]', error.message));
  };

  app.use((req, _res, next) => {
    const agent = String(req.headers['user-agent'] || '');
    const fromApp = String(req.headers['x-client-platform'] || '').toLowerCase() === 'android-app' || APP_AGENT.test(agent);
    if (!fromApp || !req.headers.authorization) return next();
    quietly(async () => {
      const user = appUser(req); // only a valid, unexpired sign-in counts
      if (!user?.id) return;
      const device = clean(req.headers['x-device-model']);
      if (seenLately(`${user.id}|${device}`)) return;
      const now = new Date();
      const details = { email: clean(user.email, 120), lastSeenAt: now };
      const version = clean(req.headers['x-app-version'], 30);
      const os = clean(req.headers['x-android-version'], 20);
      if (version) details.appVersion = version;
      if (os) details.osVersion = os;
      await getCollections().appClients.updateOne(
        { userId: user.id, device },
        { $set: details, $setOnInsert: { userId: user.id, device, firstSeenAt: now } },
        { upsert: true }
      );
    });
    return next();
  });

  app.use('/downloads', (req, res, next) => {
    const range = String(req.headers.range || '');
    // a resumed download asks again for the rest of the file: that is not a new download
    if (req.method !== 'GET' || !/\.apk$/i.test(req.path) || (range && !/^bytes=0-/.test(range))) return next();
    const agent = String(req.headers['user-agent'] || '');
    if (BOT_AGENT.test(agent)) return next();
    const at = new Date();
    const file = clean(req.path.replace(/^\//, ''), 80);
    res.once('close', () => quietly(async () => {
      // only when the app file itself was sent: a missing file answers with a web page
      if (res.statusCode >= 300 || !/android\.package-archive|octet-stream/i.test(String(res.getHeader('content-type') || ''))) return;
      const user = await webVisitor(req).catch(() => null);
      // the address is only used here, hashed in memory, to count one phone once
      const who = user?.id || crypto.createHash('sha256').update(`${req.ip}|${agent}`).digest('hex');
      if (downloadedLately(`${who}|${file}`)) return;
      await getCollections().appDownloads.insertOne({
        at,
        file,
        userId: user?.id || '',
        email: clean(user?.email, 120),
        device: /android/i.test(agent) ? 'Android' : /iphone|ipad|ios/i.test(agent) ? 'iPhone/iPad' : 'Computer or other'
      });
    }));
    return next();
  });
}

// One row per account from every record that shows it downloaded or used the app.
async function collectAppRecords(collections, userIds = null) {
  const only = userIds ? { userId: { $in: userIds } } : {};
  const [clients, tokens, logins, downloads] = await Promise.all([
    collections.appClients.find(only, { projection: { _id: 0 } }).toArray(),
    collections.deviceTokens.find({ ...only, platform: 'android' }, { projection: { _id: 0, userId: 1, updatedAt: 1 } }).toArray(),
    collections.auditLogs.aggregate([
      { $match: { ...only, action: 'login_success', 'metadata.userAgent': APP_AGENT } },
      { $group: { _id: '$userId', count: { $sum: 1 }, last: { $max: '$createdAt' } } }
    ]).toArray(),
    collections.appDownloads.aggregate([
      { $match: userIds ? only : { userId: { $ne: '' } } },
      { $group: { _id: '$userId', count: { $sum: 1 }, first: { $min: '$at' }, last: { $max: '$at' } } }
    ]).toArray()
  ]);

  const rows = new Map();
  const row = (userId) => {
    const id = String(userId || '').trim();
    if (!id) return {};
    if (!rows.has(id)) rows.set(id, { userId: id });
    return rows.get(id);
  };
  for (const c of clients) {
    const r = row(c.userId);
    r.email = r.email || c.email;
    // the newest phone speaks for the account; a version is kept even if a later request had none
    if (time(c.lastSeenAt) >= time(r.reportedAt)) {
      r.reportedAt = c.lastSeenAt;
      r.device = c.device || r.device;
      r.appVersion = c.appVersion || r.appVersion;
      r.osVersion = c.osVersion || r.osVersion;
    } else {
      r.device = r.device || c.device;
      r.appVersion = r.appVersion || c.appVersion;
      r.osVersion = r.osVersion || c.osVersion;
    }
  }
  for (const t of tokens) {
    const r = row(t.userId);
    if (time(t.updatedAt) > time(r.pushAt)) r.pushAt = t.updatedAt;
  }
  for (const l of logins) Object.assign(row(l._id), { loginAt: l.last, logins: l.count });
  for (const d of downloads) Object.assign(row(d._id), { downloadedAt: d.last, downloads: d.count });
  rows.delete('');
  return rows;
}

function summarise(r) {
  const lastSeen = latest(r.reportedAt, r.pushAt, r.loginAt);
  const source = !lastSeen ? '' : lastSeen === time(r.reportedAt) ? 'app activity' : lastSeen === time(r.loginAt) ? 'app sign-in' : 'push registration';
  return {
    userId: r.userId,
    email: r.email || '',
    lastSeenAt: lastSeen ? new Date(lastSeen).toISOString() : null,
    lastSeenFrom: source,
    appVersion: r.appVersion || '',
    device: r.device || '',
    osVersion: r.osVersion || '',
    pushRegisteredAt: iso(r.pushAt),
    lastAppLoginAt: iso(r.loginAt),
    appLogins: r.logins || 0,
    downloadedAt: iso(r.downloadedAt),
    downloads: r.downloads || 0
  };
}

function registerAppUsageRoutes(app, { requiresAdminSession, getCollections }) {
  app.get('/api/admin/app-users', requiresAdminSession, async (_req, res) => {
    try {
      const collections = getCollections();
      const weekAgo = new Date(Date.now() - 7 * DAY);
      const [records, total, signedIn, week, recent, firstDownload, firstClient] = await Promise.all([
        collectAppRecords(collections),
        collections.appDownloads.countDocuments({}),
        collections.appDownloads.countDocuments({ userId: { $ne: '' } }),
        collections.appDownloads.countDocuments({ at: { $gte: weekAgo } }),
        collections.appDownloads.find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(50).toArray(),
        collections.appDownloads.find({}, { projection: { _id: 0, at: 1 } }).sort({ at: 1 }).limit(1).toArray(),
        collections.appClients.find({}, { projection: { _id: 0, firstSeenAt: 1 } }).sort({ firstSeenAt: 1 }).limit(1).toArray()
      ]);
      const users = Array.from(records.values()).map(summarise)
        .sort((a, b) => time(b.lastSeenAt || b.downloadedAt) - time(a.lastSeenAt || a.downloadedAt));
      const missing = users.filter((u) => !u.email).map((u) => u.userId);
      if (missing.length) {
        const found = await collections.p2pCredentials
          .find({ userId: { $in: missing } }, { projection: { _id: 0, userId: 1, email: 1 } }).toArray();
        const emails = new Map(found.map((c) => [c.userId, c.email]));
        for (const u of users) u.email = u.email || emails.get(u.userId) || '';
      }
      const used = users.filter((u) => u.lastSeenAt);
      const within = (days) => used.filter((u) => Date.now() - time(u.lastSeenAt) < days * DAY).length;
      return res.json({
        recordingSince: iso(Math.min(...[firstDownload[0]?.at, firstClient[0]?.firstSeenAt].map(time).filter(Boolean))),
        downloads: {
          total,
          signedIn,
          notSignedIn: total - signedIn,
          last7Days: week,
          accounts: users.filter((u) => u.downloadedAt).length,
          recent: recent.map((d) => ({ at: iso(d.at), file: d.file, device: d.device, userId: d.userId, email: d.email }))
        },
        accounts: { usingApp: used.length, active24h: within(1), active7d: within(7), active30d: within(30) },
        users
      });
    } catch (error) {
      console.error('[app-usage] list failed:', error.message);
      return res.status(500).json({ message: 'Failed to load app users.' });
    }
  });

  app.get('/api/admin/app-badges', requiresAdminSession, async (req, res) => {
    try {
      const ids = String(req.query.ids || '').split(',').map((id) => id.trim()).filter(Boolean).slice(0, 200);
      const badges = {};
      if (ids.length) {
        for (const r of (await collectAppRecords(getCollections(), ids)).values()) {
          const s = summarise(r);
          badges[s.userId] = { lastSeenAt: s.lastSeenAt, downloadedAt: s.downloadedAt };
        }
      }
      return res.json({ badges });
    } catch (error) {
      console.error('[app-usage] badges failed:', error.message);
      return res.status(500).json({ message: 'Failed to load app marks.' });
    }
  });
}

module.exports = { registerAppUsageTracking, registerAppUsageRoutes, collectAppRecords };
