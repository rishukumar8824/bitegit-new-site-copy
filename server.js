require('dotenv').config();

const { sendViaProvider } = require('./services/auth-email-service');
const { createOtpCode, consumeOtp, passwordResetSendGate } = require('./lib/otp-guard');
const { participantRole } = require('./lib/p2p-participants');
const { pickSellerPaymentDetails } = require('./lib/p2p-payment-details');
const { toPublicAd } = require('./lib/p2p-public-ad');
const { registerSliderCaptcha } = require('./lib/slider-captcha');
const { createAlertService } = require('./lib/alert-service');

// Nothing was watching console.log/console.error in production — a stuck
// withdrawal or a crash just sat in Render's log stream unread. This mails
// ADMIN_EMAIL for crashes and (via the monitoring sweep below) for stuck
// withdrawals / repeated-failure patterns, deduped so a repeating issue
// doesn't spam the inbox every tick.
const crashAlertService = createAlertService({
  sendEmail: sendViaProvider,
  adminEmail: process.env.ADMIN_EMAIL,
  minIntervalMs: 6 * 60 * 60 * 1000
});

// Prevent an unhandled promise rejection or async throw anywhere in the app
// (payment/withdrawal/P2P paths included) from silently killing the process
// with no log line. uncaughtException still exits (Node's own state after one
// is not trustworthy to keep serving from), but now it exits loudly and lets
// the platform (Render) restart the process instead of hanging or corrupting
// in-flight requests silently.
process.on('unhandledRejection', (reason, promise) => {
  const message = reason && reason.stack ? reason.stack : String(reason);
  console.error('[unhandledRejection]', message);
  crashAlertService.notify('unhandled_rejection', 'Unhandled promise rejection', message).catch(() => {});
});
process.on('uncaughtException', (error) => {
  const message = error && error.stack ? error.stack : String(error);
  console.error('[uncaughtException] shutting down:', message);
  const alertPromise = crashAlertService
    .notify('uncaught_exception', 'Uncaught exception — process exiting', message)
    .catch(() => {});
  // Give the alert email a few seconds to go out, but never let a slow/failed
  // send delay the restart Render is waiting to do.
  Promise.race([alertPromise, new Promise((resolve) => setTimeout(resolve, 3000))]).finally(() =>
    process.exit(1)
  );
});

// One-time first-deposit bonus rule (see /api/admin/wallet/deposits/:id/review and
// /api/rewards/deposit-bonus for the two places that read these).
const DEPOSIT_BONUS_THRESHOLD_USDT = 100;
const DEPOSIT_BONUS_AMOUNT_USDT = 5;

const crypto = require('crypto');
const { localFaceMatch } = require('./services/local-face-match');
const express = require('express');
const compression = require('compression');
const path = require('path');
const { connectToMongo, getCollections, getMongoClient, getMongoConfig, isDbConnected } = require('./lib/db');
const { createRepositories } = require('./lib/repositories');
const { createWalletService } = require('./lib/wallet-service');
const { createShortCache } = require('./lib/short-cache');
const { createActiveWork } = require('./lib/active-work');
const { createAuthMiddleware } = require('./middleware/auth');
const { applySecurityHardening } = require('./middleware/security');
const { sanitizeRequestPayload, validateRequest, validationRules } = require('./middleware/validation');
const { apiNotFoundHandler, errorHandler } = require('./middleware/error-handler');
const { registerAuthRoutes } = require('./routes/auth');
const { registerP2POrderRoutes } = require('./routes/p2p-orders');
const { registerPushRoutes } = require('./routes/push');
const { createPushNotificationService } = require('./services/push-notification-service');
const { createAuditLogService } = require('./services/audit-log-service');
const { createP2POrderExpiryService } = require('./services/p2p-order-expiry-service');
const { createMonitoringService } = require('./lib/monitoring-service');
const { createAuthEmailService } = require('./services/auth-email-service');
const { createP2PEmailService } = require('./services/p2p-email-service');
const tokenService = require('./services/tokenService');
const { readAuthOtpConfig } = require('./modules/auth-otp/config');
const { createMySqlAuthStore } = require('./modules/auth-otp/mysql-store');
const { createGeetestService } = require('./modules/auth-otp/geetest-service');
const { createOtpEmailService } = require('./modules/auth-otp/email-service');
const { createOtpAuthService } = require('./modules/auth-otp/otp-service');
const { createRepoFallbackOtpAuthService } = require('./modules/auth-otp/repo-fallback-service');
const { registerOtpAuthRoutes } = require('./routes/otp-auth');
const { readUserCenterConfig } = require('./modules/user-center/config');
const { createUserCenterStore } = require('./modules/user-center/mysql-store');
const { createUserCenterService } = require('./modules/user-center/service');
const { registerUserCenterRoutes } = require('./routes/user-center');
const { readSocialFeedConfig } = require('./modules/social-feed/config');
const { createSocialFeedStore } = require('./modules/social-feed/mysql-store');
const { createSocialFeedFallbackStore } = require('./modules/social-feed/fallback-store');
const { createSocialFeedService } = require('./modules/social-feed/service');
const { registerSocialFeedRoutes } = require('./routes/social-feed');
const { registerAppMetaRoutes } = require('./routes/app-meta');
const { registerAppUsageTracking, registerAppUsageRoutes } = require('./routes/app-usage');
const { registerSupportAnswerRoutes } = require('./routes/support-answers');
const { createP2POrderController } = require('./controllers/p2p-order-controller');
const { createAdminStore } = require('./admin/services/admin-store');
const { createAdminExtendedStore } = require('./admin/services/admin-extended-store');
const { createAdminAuthMiddleware } = require('./admin/middleware/admin-auth');
const { createAdminControllers } = require('./admin/controllers/admin-controller');
const { registerAdminRoutes } = require('./admin/routes/admin-routes');
const { registerAdminExtendedRoutes } = require('./admin/routes/admin-extended-routes');

const app = express();
const PORT = process.env.PORT || 10000;
const HOST = '0.0.0.0';
app.set('trust proxy', 1);

const ADMIN_SEED_USERNAME = String(process.env.ADMIN_USERNAME || 'admin')
  .trim()
  .toLowerCase();
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || 'admin123').trim();
const ADMIN_SEED_EMAIL = String(process.env.ADMIN_EMAIL || `${ADMIN_SEED_USERNAME || 'admin'}@admin.local`)
  .trim()
  .toLowerCase();
const ADMIN_SEED_ROLE = String(process.env.ADMIN_ROLE || 'SUPER_ADMIN')
  .trim()
  .toUpperCase();
const SESSION_COOKIE_NAME = 'admin_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12;
const ADMIN_ACCESS_COOKIE_NAME = 'admin_access_token';
const ADMIN_REFRESH_COOKIE_NAME = 'admin_refresh_token';

const P2P_USER_COOKIE_NAME = 'p2p_user_session';
const P2P_USER_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const P2P_ACCESS_COOKIE_NAME = 'p2p_access_token';
const P2P_REFRESH_COOKIE_NAME = 'p2p_refresh_token';
const P2P_ORDER_TTL_MS = 1000 * 60 * 15;
const P2P_EXPIRY_SWEEP_INTERVAL_MS = 30 * 1000;
const MONITORING_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const MERCHANT_ACTIVATION_DEPOSIT = 200; // Minimum security deposit to post ads
const MERCHANT_BADGE_MIN_DEPOSIT = 500;  // Minimum security deposit for badge eligibility

// In-memory merchant applications store (backed by MongoDB)
const merchantApplications = new Map(); // id -> application
let merchantAppCounter = 1;

function _getBadgesArray(app) {
  if (!app) return [];
  if (Array.isArray(app.assignedBadges) && app.assignedBadges.length) return app.assignedBadges;
  if (app.assignedBadge) return [app.assignedBadge];
  return [];
}

function keepLatestMerchantBadges(targetMap, key, badges, reviewedAtMs) {
  const normalizedKey = String(key || '').trim().toLowerCase();
  if (!normalizedKey || !badges || !badges.length) return;
  const existing = targetMap.get(normalizedKey);
  if (!existing || reviewedAtMs >= existing.reviewedAtMs) {
    targetMap.set(normalizedKey, { badges, reviewedAtMs });
  } else {
    // merge badges from both records
    const merged = Array.from(new Set([...existing.badges, ...badges]));
    targetMap.set(normalizedKey, { badges: merged, reviewedAtMs: existing.reviewedAtMs });
  }
}

function buildApprovedMerchantBadgeLookup() {
  const byUserId = new Map();
  const byUsername = new Map();

  for (const [, app] of merchantApplications) {
    const badges = _getBadgesArray(app);
    if (app.status !== 'approved' || !badges.length) continue;
    const reviewedAtMs = app.reviewedAt ? new Date(app.reviewedAt).getTime() || 0 : 0;
    keepLatestMerchantBadges(byUserId, app.userId, badges, reviewedAtMs);
    keepLatestMerchantBadges(byUsername, app.username, badges, reviewedAtMs);
  }

  return { byUserId, byUsername };
}

function resolveApprovedMerchantBadges(lookup, userId, username, fallbackBadges = null) {
  if (!lookup) return fallbackBadges;
  const normalizedUserId = String(userId || '').trim().toLowerCase();
  const normalizedUsername = String(username || '').trim().toLowerCase();
  if (normalizedUserId && lookup.byUserId.has(normalizedUserId)) {
    return lookup.byUserId.get(normalizedUserId).badges;
  }
  if (normalizedUsername && lookup.byUsername.has(normalizedUsername)) {
    return lookup.byUsername.get(normalizedUsername).badges;
  }
  return fallbackBadges;
}
// backward-compat alias: returns first badge (single number) or null
function resolveApprovedMerchantBadge(lookup, userId, username, fallbackBadge = null) {
  const arr = resolveApprovedMerchantBadges(lookup, userId, username, null);
  if (arr && arr.length) return arr[0];
  return fallbackBadge;
}

function matchesMerchantIdentity(app, userId, username, email) {
  const appUserId = String(app?.userId || '').trim();
  const appUsername = String(app?.username || '').trim().toLowerCase();
  const appEmail = String(app?.email || '').trim().toLowerCase();
  const normalizedUserId = String(userId || '').trim();
  const normalizedUsername = String(username || '').trim().toLowerCase();
  const normalizedEmail = String(email || '').trim().toLowerCase();

  return Boolean(
    (normalizedUserId && appUserId && appUserId === normalizedUserId) ||
    (normalizedUsername && appUsername && appUsername === normalizedUsername) ||
    (normalizedEmail && appEmail && appEmail === normalizedEmail)
  );
}

function isLegacyDepositActivationApproval(app) {
  return String(app?.approvalSource || '').trim().toLowerCase() === 'deposit_activation';
}

function getMerchantApplicationPriority(app) {
  if (!app) {
    return -1;
  }
  if (app.status === 'approved' && !isLegacyDepositActivationApproval(app)) {
    return 4;
  }
  if (app.status === 'pending') {
    return 3;
  }
  if (app.status === 'rejected') {
    return 2;
  }
  if (app.status === 'approved') {
    return 1;
  }
  return 0;
}

function getBestMerchantApplicationForUser({ userId, username, email }) {
  let best = null;

  for (const [, app] of merchantApplications) {
    if (!matchesMerchantIdentity(app, userId, username, email)) {
      continue;
    }
    if (!best) {
      best = app;
      continue;
    }
    const appPriority = getMerchantApplicationPriority(app);
    const bestPriority = getMerchantApplicationPriority(best);
    if (appPriority > bestPriority) {
      best = app;
      continue;
    }
    if (appPriority < bestPriority) {
      continue;
    }
    const appTime = app.reviewedAt ? new Date(app.reviewedAt).getTime() : new Date(app.submittedAt || 0).getTime();
    const bestTime = best.reviewedAt ? new Date(best.reviewedAt).getTime() : new Date(best.submittedAt || 0).getTime();
    if (appTime > bestTime) {
      best = app;
    }
  }

  return best;
}

async function getMerchantAccessState({ userId, username, email }) {
  const bestApplication = getBestMerchantApplicationForUser({ userId, username, email });
  const badges = _getBadgesArray(bestApplication);
  const badge = badges.length ? badges[0] : null;
  const status = isLegacyDepositActivationApproval(bestApplication) ? null : bestApplication?.status || null;

  let depositLocked = 0;
  let merchantActivated = false;
  if (repos && typeof repos.getP2PCredential === 'function' && email) {
    try {
      const credential = await repos.getP2PCredential(String(email || '').trim().toLowerCase());
      const merchantMeta = credential?.merchant && typeof credential.merchant === 'object' ? credential.merchant : {};
      const rawDepositLocked = Number(merchantMeta.depositLocked);
      if (Number.isFinite(rawDepositLocked) && rawDepositLocked > 0) {
        depositLocked = rawDepositLocked;
      } else if (credential?.merchantDepositLocked === true) {
        depositLocked = MERCHANT_ACTIVATION_DEPOSIT;
      }
      merchantActivated =
        merchantMeta.isMerchant === true ||
        credential?.isMerchant === true ||
        credential?.merchantDepositLocked === true ||
        depositLocked >= MERCHANT_ACTIVATION_DEPOSIT;
      if (merchantActivated && depositLocked < MERCHANT_ACTIVATION_DEPOSIT) {
        depositLocked = MERCHANT_ACTIVATION_DEPOSIT;
      }
    } catch (_) {}
  }

  const approvedMerchant = status === 'approved';
  // If admin formally approved this merchant, treat as activated
  // even if the deposit credential lookup failed (DB error/timeout)
  if (approvedMerchant && !merchantActivated) {
    merchantActivated = true;
    if (depositLocked < MERCHANT_ACTIVATION_DEPOSIT) depositLocked = MERCHANT_ACTIVATION_DEPOSIT;
  }

  return {
    application: bestApplication,
    status,
    badge,
    badges,
    depositLocked,
    merchantActivated,
    canApplyMerchant: merchantActivated,
    canPostAds: merchantActivated && approvedMerchant,
    badgeEligible: depositLocked >= MERCHANT_BADGE_MIN_DEPOSIT
  };
}

async function saveMerchantApp(app) {
  try {
    const collections = getCollections();
    await collections.merchantApplications.updateOne(
      { id: app.id },
      { $set: app },
      { upsert: true }
    );
  } catch (e) {
    console.error('[merchants] MongoDB save failed:', e.message);
  }
}
const SIGNUP_OTP_TTL_MS = Math.max(
  60 * 1000,
  Number.parseInt(String(process.env.SIGNUP_OTP_TTL_MS || '600000'), 10) || 600000
);
const P2P_ORDER_ACTIVE_STATUSES = ['CREATED', 'PENDING', 'PAID', 'PAYMENT_SENT', 'DISPUTED'];
const IS_PRODUCTION = String(process.env.NODE_ENV || '')
  .trim()
  .toLowerCase() === 'production';
const ENABLE_DEV_TEST_ROUTES = String(process.env.ENABLE_DEV_TEST_ROUTES || '')
  .trim()
  .toLowerCase() === 'true' && !IS_PRODUCTION;

const p2pOrderStreams = new Map();
// Per-user SSE streams: userId → Set of res objects
const p2pUserStreams = new Map();
// Admin support SSE clients
const adminSupportSseClients = new Set();
function broadcastAdminSupportEvent(payload) {
  const msg = `data: ${JSON.stringify(payload)}\n\n`;
  adminSupportSseClients.forEach(res => { try { res.write(msg); } catch(e) {} });
}
const adminWithdrawalSseClients = new Set();
function broadcastAdminWithdrawalEvent(payload) {
  const msg = `data: ${JSON.stringify(payload)}\n\n`;
  adminWithdrawalSseClients.forEach(res => { try { res.write(msg); } catch(e) {} });
}
const adminUserSseClients = new Set();
function broadcastAdminUserEvent(payload) {
  const msg = `data: ${JSON.stringify(payload)}\n\n`;
  adminUserSseClients.forEach(res => { try { res.write(msg); } catch(e) {} });
}
const adminDepositSseClients = new Set();
function broadcastAdminDepositEvent(payload) {
  const msg = `data: ${JSON.stringify(payload)}\n\n`;
  adminDepositSseClients.forEach(res => { try { res.write(msg); } catch(e) {} });
}
const adminKycSseClients = new Set();
function broadcastAdminKycEvent(payload) {
  const msg = `data: ${JSON.stringify(payload)}\n\n`;
  adminKycSseClients.forEach(res => { try { res.write(msg); } catch(e) {} });
}
function getUserStreams(userId) {
  if (!p2pUserStreams.has(userId)) p2pUserStreams.set(userId, new Set());
  return p2pUserStreams.get(userId);
}
function broadcastUserEvent(userId, eventName, payload) {
  const streams = p2pUserStreams.get(userId);
  if (!streams || streams.size === 0) return;
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const stream of streams) stream.write(data);
}
const DEFAULT_TICKER_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'HYPEUSDT', 'XAUUSDT'];
const DEFAULT_SYMBOL_PRICES = {
  BTCUSDT: 63000,
  ETHUSDT: 3200,
  SOLUSDT: 145,
  HYPEUSDT: 28,
  XAUUSDT: 3300
};

const KYC_ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const KYC_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const KYC_FACE_MATCH_THRESHOLD = Math.max(
  1,
  Math.min(100, Number.parseFloat(String(process.env.KYC_FACE_MATCH_THRESHOLD || '82')) || 82)
);

const ENCRYPTION_ALGORITHM = 'aes-256-cbc';
const ENCRYPTION_IV_LENGTH = 16;

function getMasterEncryptionKey() {
  const masterKey = String(process.env.MASTER_ENCRYPTION_KEY || process.env.JWT_SECRET || '').trim();
  if (!masterKey) {
    throw new Error('MASTER_ENCRYPTION_KEY or JWT_SECRET is required');
  }
  return crypto.createHash('sha256').update(masterKey, 'utf8').digest();
}

const { encryptMediaDataUrl } = require('./lib/crypto-utils');
function encryptText(plainText) {
  if (plainText === undefined || plainText === null) {
    throw new Error('Text is required for encryption');
  }

  const iv = crypto.randomBytes(ENCRYPTION_IV_LENGTH);
  const cipher = crypto.createCipheriv(ENCRYPTION_ALGORITHM, getMasterEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptText(payload) {
  const raw = String(payload || '').trim();
  if (!raw) {
    throw new Error('Encrypted payload is required');
  }

  const parts = raw.split(':');
  if (parts.length !== 2) {
    throw new Error('Invalid encrypted payload format');
  }

  const [ivHex, encryptedHex] = parts;
  if (!/^[0-9a-fA-F]+$/.test(ivHex) || ivHex.length !== ENCRYPTION_IV_LENGTH * 2) {
    throw new Error('Invalid IV format');
  }
  if (!/^[0-9a-fA-F]+$/.test(encryptedHex) || encryptedHex.length === 0 || encryptedHex.length % 2 !== 0) {
    throw new Error('Invalid ciphertext format');
  }

  const iv = Buffer.from(ivHex, 'hex');
  const encrypted = Buffer.from(encryptedHex, 'hex');
  const decipher = crypto.createDecipheriv(ENCRYPTION_ALGORITHM, getMasterEncryptionKey(), iv);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}


const dataDir = path.join(__dirname, 'data');
const dataFile = path.join(dataDir, 'leads.json');

let repos = null;
const { getIpLocation } = require('./lib/geo-lookup');

let walletService = null;
let authMiddleware = null;
let adminStore = null;
let adminAuthMiddleware = null;
let adminControllers = null;
let auditLogService = null;
let p2pOrderExpiryService = null;
let p2pOrderController = null;
let authEmailService = null;
let p2pEmailService = null;
let pushService = null;
let otpAuthStore = null;
let otpAuthService = null;
let userCenterStore = null;
let userCenterService = null;
let socialFeedStore = null;
let socialFeedService = null;
let persistenceReady = false;
let httpServer = null;
let shuttingDown = false;
let bootRetryTimer = null;
let p2pExpirySweepTimer = null;
let monitoringSweepTimer = null;
const socialFeedBootstrapConfig = readSocialFeedConfig();
const socialFeedBootstrapStore = createSocialFeedFallbackStore();
const socialFeedBootstrapInitPromise = socialFeedBootstrapStore
  .initialize()
  .catch((error) => {
    console.error(
      '[social-feed] Failed to initialize bootstrap fallback store:',
      error?.message || error
    );
  });
const socialFeedBootstrapService = createSocialFeedService({
  store: socialFeedBootstrapStore,
  config: socialFeedBootstrapConfig.app
});

const validation = validationRules();
app.use(compression());
// The HTTP port opens before Mongo connects and the API routes are registered (see boot()).
// Until then every /api/* call would fall through to Express's HTML 404 ("Request failed (404)"
// in the admin panel). Answer a clear, retryable 503 instead — the admin UI retries 503s.
app.use((req, res, next) => {
  if (!persistenceReady && req.path.startsWith('/api/') && req.path !== '/api/health') {
    res.set('Retry-After', '5');
    return res.status(503).json({ message: 'Server is starting up. Please retry in a few seconds.' });
  }
  next();
});
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));
app.use(sanitizeRequestPayload);
applySecurityHardening(app);
// A restart waits for requests that are writing (see registerShutdownHandlers).
const activeWork = createActiveWork();
app.use(activeWork.middleware);

// The P2P ad list is served from memory (see readOfferBook). A change to an ad, or anything an admin or
// merchant does, drops the held list so it shows at once; orders and wallet moves only read it again.
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const target = String(req.originalUrl || '').split('?')[0];
  const editsAds = /^\/api(\/v1)?\/(p2p\/(offers|ads|payment-methods)|admin|merchant)(\/|$)/.test(target);
  const movesFunds = /^\/api(\/v1)?\/(p2p\/orders(\/[^/]+\/(cancel|release))?\/?$|wallet|withdrawals|deposits)/.test(target);
  if (editsAds || movesFunds) {
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      if (editsAds) offerBooks.clear();
      warmOfferBooks();
    });
  }
  return next();
});
// Rewrite /api/v1/* → /* so frontend calls like /api/v1/auth/login hit /auth/login
// (skip /api/v1/market/* which has its own explicit routes)
app.use(function(req, res, next) {
  if (req.url.startsWith('/api/v1/') && !req.url.startsWith('/api/v1/market/')) {
    req.url = req.url.slice('/api/v1'.length);
  }
  next();
});

// The admin panel keeps its own copy of the withdrawals and refreshes it after any change to one.
app.use((req, res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && /withdraw/i.test(String(req.originalUrl || '').split('?')[0])) {
    const changed = () => adminStore?.markWithdrawalsChanged?.();
    changed();
    res.on('finish', changed);
  }
  return next();
});

// Registered after that rewrite, so no spelling of a guarded address slips past it,
// and before the sign-in routes so it can guard them.
registerSliderCaptcha(app);

// Which accounts download and use the Android app (see routes/app-usage.js). Both lookups only
// read: they never renew or end anybody's sign-in.
function signedInUserOfToken(token) {
  try {
    const claims = token ? tokenService.verifyAccessToken(token) : null;
    if (!claims || String(claims.typ || 'access').toLowerCase() !== 'access' || claims.scope === 'admin') return null;
    return toP2PRequestUser(claims);
  } catch (_) {
    return null;
  }
}
const bearerOf = (req) => String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
registerAppUsageTracking(app, {
  getCollections,
  appUser: (req) => signedInUserOfToken(bearerOf(req)),
  webVisitor: async (req) => {
    const user = signedInUserOfToken(authMiddleware ? authMiddleware.extractAccessTokenFromRequest(req) : bearerOf(req));
    if (user) return user;
    const cookies = parseCookies(req);
    const sessionToken = cookies[P2P_USER_COOKIE_NAME];
    const session = sessionToken && repos ? await repos.getP2PUserSession(sessionToken) : null;
    if (session && new Date(session.expiresAt).getTime() > Date.now()) return toP2PRequestUser(session);
    const refresh = cookies[P2P_REFRESH_COOKIE_NAME];
    try {
      return refresh ? toP2PRequestUser(tokenService.verifyRefreshToken(refresh)) : null;
    } catch (_) {
      return null;
    }
  }
});

app.use('/downloads', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  // In-app browsers (WhatsApp/Telegram/Instagram share links) can't always
  // resolve a filename from the URL alone and fall back to a generic
  // ".bin" name without this — forces the real filename+extension everywhere.
  if (/\.apk$/i.test(req.path)) {
    // Without this a missing app file would be answered with a web page, saved on the phone as an .apk.
    if (!require('fs').existsSync(path.join(__dirname, 'public', 'downloads', path.basename(req.path)))) {
      return res.status(404).type('text/plain').send('The app download is not available right now.');
    }
    res.set('Content-Disposition', `attachment; filename="${path.basename(req.path)}"`);
  }
  next();
});
const LONG_CACHE_EXTENSIONS = /\.(png|jpe?g|webp|gif|ico|svg|woff2?|ttf|mp4|webm)$/i;
const MEDIUM_CACHE_EXTENSIONS = /\.(css|js)$/i;

// Block the old, guessable admin entry points from ever being served — the
// admin panel now only lives behind ADMIN_PANEL_SECRET_PATH (see below).
// Without this, express.static below would still hand these files out by
// filename even after the route handlers for them were removed.
const BLOCKED_ADMIN_FILE_PATHS = new Set([
  '/admin.html',
  '/admin-login.html',
  '/admin-dashboard.html'
]);
app.use((req, res, next) => {
  if (BLOCKED_ADMIN_FILE_PATHS.has(req.path)) {
    return res.status(404).end();
  }
  next();
});

// Clean-URL redirects for every page that has a raw .html filename in
// public/. This MUST run before express.static below — static serves any
// matching file by its exact path first, so a redirect route registered
// after express.static (as these used to be, further down this file) never
// actually fires and the .html stays visible in the address bar.
const HTML_TO_CLEAN_URL = {
  '/p2p.html': '/p2p',
  '/index.html': '/',
  '/market.html': '/markets',
  '/markets.html': '/markets',
  '/chart.html': '/chart',
  '/auth.html': '/auth',
  '/wallet.html': '/wallet',
  '/p2p-order-flow.html': '/p2p-order-flow',
  '/p2p-buy.html': '/p2p-buy',
  '/p2p-chat.html': '/p2p-chat',
  '/p2p-order-history.html': '/p2p-order-history',
  '/p2p-sell-flow.html': '/p2p-sell-flow',
  '/p2p-user-center.html': '/p2p-user-center',
  '/trade.html': '/trade',
  '/tradfi.html': '/futures',
  '/futures.html': '/futures',
  '/about.html': '/about',
  '/settings.html': '/settings',
  '/kyc.html': '/kyc',
  '/forgot-password.html': '/forgot-password',
  '/login.html': '/login',
  '/signup.html': '/signup',
  '/register.html': '/signup',
  '/rewards.html': '/rewards',
  '/p2p-appeal.html': '/p2p-appeal',
  '/p2p-ratings.html': '/p2p-ratings',
  '/how_to_buy.html': '/how-to-buy',
  '/app_download.html': '/app-download',
  '/referral.html': '/referral',
  '/finance.html': '/finance',
  '/credit_card.html': '/credit-card',
  '/affiliate.html': '/affiliate',
  '/futures_overview.html': '/futures-overview',
  '/gate-markets.html': '/gate-markets',
  '/gate-home.html': '/gate-home',
  '/gate-trade.html': '/gate-trade',
  '/terms.html': '/terms',
  '/privacy.html': '/privacy',
  '/rewards.html': '/rewards',
  '/p2p-appeal.html': '/p2p-appeal',
  '/p2p-ratings.html': '/p2p-ratings',
  '/app.html': '/app-home'
};
app.use((req, res, next) => {
  const cleanUrl = HTML_TO_CLEAN_URL[req.path];
  if (cleanUrl) {
    return res.redirect(301, cleanUrl);
  }
  next();
});

// Support home, Help Center and support chat. Registered before express.static, which would
// otherwise answer /support-center/ with the old single-page app whose API this server does not have.
const SUPPORT_PAGES = [
  [['/support', '/support-center', '/support-center/index.html'], 'support.html'],
  [['/help', '/help-center'], 'help.html'],
  [['/support/chat'], 'support-chat.html']
];
SUPPORT_PAGES.forEach(([paths, fileName]) => {
  app.get(paths, (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.sendFile(path.join(__dirname, 'public', 'bx', fileName));
  });
});

app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  maxAge: 0,
  setHeaders: function(res, filePath) {
    if (LONG_CACHE_EXTENSIONS.test(filePath)) {
      // Images/fonts/video rarely change and are the heaviest assets on the
      // page — was previously no-store, forcing a full re-download of every
      // asset on every single page view (including repeat visits).
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else if (MEDIUM_CACHE_EXTENSIONS.test(filePath)) {
      // Shorter cache for CSS/JS so bug-fix deploys still reach users soon.
      res.setHeader('Cache-Control', 'public, max-age=3600');
    } else {
      // HTML and everything else (unversioned pages that must always be fresh).
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

function readLeads() {
  if (!repos) {
    throw new Error('Persistence layer not initialized');
  }
  return repos.getLeadsLatest();
}

function validateStartupConfig() {
  const missing = [];
  const parsedPort = Number(PORT);
  const isProductionEnv = String(process.env.NODE_ENV || '')
    .trim()
    .toLowerCase() === 'production';

  if (!String(process.env.MONGO_URI || process.env.MONGODB_URI || '').trim()) {
    missing.push('MONGO_URI or MONGODB_URI');
  }
  if (!String(process.env.JWT_SECRET || '').trim()) {
    missing.push('JWT_SECRET');
  }
  if (!Number.isFinite(parsedPort) || parsedPort <= 0) {
    missing.push('PORT');
  }
  if (isProductionEnv && !String(process.env.ADMIN_USERNAME || '').trim()) {
    missing.push('ADMIN_USERNAME');
  }
  if (isProductionEnv && !String(process.env.ADMIN_PASSWORD || '').trim()) {
    missing.push('ADMIN_PASSWORD');
  }
  if (isProductionEnv && String(process.env.ADMIN_PASSWORD || '').trim().length < 10) {
    throw new Error('ADMIN_PASSWORD must be at least 10 characters in production.');
  }

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}. Configure them in .env file.`);
  }
}

function logEmailProviderRuntimeEnv() {
  const effectiveResendApiKey = String(process.env.RESEND_API_KEY || process.env.RESEND || '').trim();
  const effectiveResendFromEmail = String(
    process.env.RESEND_FROM_EMAIL || process.env.MAIL_FROM || process.env.SMTP_FROM_EMAIL || ''
  ).trim();
  const effectiveSmtpHost = String(process.env.SMTP_HOST || '').trim();
  const effectiveSmtpUser = String(process.env.SMTP_USER || '').trim();
  const effectiveSmtpPass = String(process.env.SMTP_PASS || '').trim();
  const effectiveGmailUser = String(process.env.GMAIL_USER || '').trim();
  const effectiveGmailAppPassword = String(process.env.GMAIL_APP_PASSWORD || '').trim();

  let effectiveProvider = 'none';
  if (effectiveResendApiKey && effectiveResendFromEmail) {
    effectiveProvider = 'resend';
  } else if (effectiveSmtpHost && effectiveSmtpUser && effectiveSmtpPass) {
    effectiveProvider = 'smtp';
  } else if (effectiveGmailUser && effectiveGmailAppPassword) {
    effectiveProvider = 'gmail';
  }

  console.log('Email provider env status:', {
    nodeEnv: String(process.env.NODE_ENV || 'development'),
    hasResendApiKey: Boolean(String(process.env.RESEND_API_KEY || '').trim()),
    hasResendAliasKey: Boolean(String(process.env.RESEND || '').trim()),
    hasResendFromEmail: Boolean(String(process.env.RESEND_FROM_EMAIL || '').trim()),
    hasMailFromAlias: Boolean(String(process.env.MAIL_FROM || '').trim()),
    hasEffectiveResendApiKey: Boolean(effectiveResendApiKey),
    hasEffectiveResendFromEmail: Boolean(effectiveResendFromEmail),
    hasSmtpHost: Boolean(String(process.env.SMTP_HOST || '').trim()),
    hasSmtpUser: Boolean(String(process.env.SMTP_USER || '').trim()),
    hasSmtpPass: Boolean(String(process.env.SMTP_PASS || '').trim()),
    hasSmtpFromEmail: Boolean(String(process.env.SMTP_FROM_EMAIL || '').trim()),
    hasGmailUser: Boolean(String(process.env.GMAIL_USER || '').trim()),
    hasGmailAppPassword: Boolean(String(process.env.GMAIL_APP_PASSWORD || '').trim()),
    effectiveProvider
  });
}

function saveLeadRecord(name, contact, extra = {}) {
  if (!repos) {
    throw new Error('Persistence layer not initialized');
  }
  return repos.saveLeadRecord(name, contact, extra);
}

function normalizeMarketSymbol(rawSymbol) {
  const symbol = String(rawSymbol || '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9]{5,12}$/.test(symbol)) {
    return 'BTCUSDT';
  }
  return symbol;
}

function normalizeUsdtNetwork(rawNetwork) {
  const normalized = String(rawNetwork || '')
    .trim()
    .toUpperCase();
  if (['TRC20', 'ERC20', 'BEP20'].includes(normalized)) {
    return normalized;
  }
  return 'TRC20';
}

function isValidAddressForNetwork(address, network) {
  const rawAddress = String(address || '').trim();
  if (!rawAddress) {
    return false;
  }

  const normalizedNetwork = normalizeUsdtNetwork(network);
  if (normalizedNetwork === 'TRC20') {
    return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(rawAddress);
  }

  return /^0x[a-fA-F0-9]{40}$/.test(rawAddress);
}

// Deposit requests may name more networks than withdrawals do: the app shows a USDT address on
// each of these. TON addresses are followed by "#memo".
const USDT_DEPOSIT_ONLY_NETWORKS = {
  SOL: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  POL: /^0x[a-fA-F0-9]{40}$/,
  ARB: /^0x[a-fA-F0-9]{40}$/,
  AVAXC: /^0x[a-fA-F0-9]{40}$/,
  TON: /^[A-Za-z0-9_-]{48}(#[A-Za-z0-9]{1,64})?$/,
  MORPH: /^0x[a-fA-F0-9]{40}$/, // offered by the website's older deposit form
  OPT: /^0x[a-fA-F0-9]{40}$/
};

async function getUsdtDepositConfigForUser() {
  const fallbackNetworks = [
    {
      network: 'TRC20',
      address: String(process.env.USDT_TRC20_DEPOSIT_ADDRESS || 'TGtoZDgjh2R8fo5fSuBzgUQmKzgAj4SwXy').trim(),
      minConfirmations: 20
    },
    {
      network: 'ERC20',
      address: String(process.env.USDT_ERC20_DEPOSIT_ADDRESS || '0x01e0bb0ae1228012899ffdddefd96329087150b5').trim(),
      minConfirmations: 12
    },
    {
      network: 'BEP20',
      address: String(process.env.USDT_BEP20_DEPOSIT_ADDRESS || '0x01e0bb0ae1228012899ffdddefd96329087150b5').trim(),
      minConfirmations: 15
    }
  ];
  const fallbackDefaultNetwork = normalizeUsdtNetwork(process.env.USDT_DEFAULT_NETWORK || 'TRC20');

  let config = null;
  if (adminStore && typeof adminStore.getUserDepositConfig === 'function') {
    try {
      config = await adminStore.getUserDepositConfig('USDT');
    } catch (error) {
      config = null;
    }
  }

  const defaultNetwork = normalizeUsdtNetwork(config?.defaultNetwork || fallbackDefaultNetwork);
  const rawNetworks = Array.isArray(config?.networks) ? config.networks : fallbackNetworks;

  const networks = rawNetworks
    .map((item) => {
      const network = normalizeUsdtNetwork(item?.network || item?.chain || item?.name || item);
      const address = String(item?.address || '').trim();
      const minConfirmations = Math.max(1, Number.parseInt(String(item?.minConfirmations || item?.confirmations || 1), 10) || 1);
      const enabled = item?.enabled !== undefined ? Boolean(item.enabled) : Boolean(address);
      const qrCodeUrl = String(item?.qrCodeUrl || item?.qrUrl || item?.qr || '').trim();
      return { network, address, minConfirmations, enabled, qrCodeUrl };
    })
    .filter((item, index, arr) => arr.findIndex((candidate) => candidate.network === item.network) === index);

  const activeNetwork =
    networks.find((item) => item.network === defaultNetwork && item.enabled && item.address) ||
    networks.find((item) => item.enabled && item.address) || {
      network: defaultNetwork,
      address: '',
      minConfirmations: 1,
      enabled: false
    };

  const depositsEnabled = config?.depositsEnabled !== undefined ? Boolean(config.depositsEnabled) : true;

  return {
    coin: 'USDT',
    token: 'USDT',
    depositsEnabled,
    defaultNetwork,
    networks,
    activeNetwork,
    depositAddress: activeNetwork.address || ''
  };
}

async function getDepositWalletCatalogForUser() {
  const fallbackUsdtConfig = await getUsdtDepositConfigForUser();

  if (!adminStore || typeof adminStore.listUserDepositWalletCatalog !== 'function') {
    return [fallbackUsdtConfig];
  }

  try {
    const rows = await adminStore.listUserDepositWalletCatalog();
    if (!Array.isArray(rows) || rows.length === 0) {
      return [fallbackUsdtConfig];
    }

    const normalized = rows
      .map((item) => {
        const coin = String(item?.coin || '').trim().toUpperCase();
        if (!coin) {
          return null;
        }
        const networks = (Array.isArray(item?.networks) ? item.networks : [])
          .map((networkItem) => ({
            network: String(networkItem?.network || '').trim().toUpperCase(),
            address: String(networkItem?.address || '').trim(),
            minConfirmations: Math.max(1, Number.parseInt(String(networkItem?.minConfirmations || 1), 10) || 1),
            enabled: networkItem?.enabled !== false,
            qrCodeUrl: String(networkItem?.qrCodeUrl || '').trim()
          }))
          .filter((networkItem) => Boolean(networkItem.network))
          .filter((networkItem) => networkItem.enabled && Boolean(networkItem.address));

        if (networks.length === 0) {
          return null;
        }

        const defaultNetwork = String(item?.defaultNetwork || '').trim().toUpperCase() || networks[0].network;
        const activeNetwork =
          networks.find((networkItem) => networkItem.network === defaultNetwork && networkItem.enabled && networkItem.address) ||
          networks.find((networkItem) => networkItem.enabled && networkItem.address) ||
          networks[0];

        return {
          coin,
          token: coin,
          depositsEnabled: item?.depositsEnabled !== false,
          defaultNetwork,
          networks,
          activeNetwork,
          depositAddress: String(activeNetwork?.address || '').trim()
        };
      })
      .filter(Boolean);

    if (normalized.length === 0) {
      return [fallbackUsdtConfig];
    }

    if (!normalized.some((item) => item.coin === 'USDT')) {
      normalized.unshift(fallbackUsdtConfig);
    }

    return normalized;
  } catch (error) {
    return [fallbackUsdtConfig];
  }
}

function normalizeKycStatus(rawStatus) {
  const normalized = String(rawStatus || '').trim().toUpperCase();
  if (normalized === 'APPROVED') return 'VERIFIED'; // admin uses APPROVED
  if (normalized === 'PENDING') return 'PENDING_REVIEW';
  if (['NOT_SUBMITTED', 'PENDING_REVIEW', 'VERIFIED', 'REJECTED'].includes(normalized)) return normalized;
  return 'NOT_SUBMITTED';
}

function getKycStatusLabel(status) {
  const normalized = normalizeKycStatus(status);
  if (normalized === 'VERIFIED') {
    return 'Verified';
  }
  if (normalized === 'PENDING_REVIEW') {
    return 'Pending Review';
  }
  if (normalized === 'REJECTED') {
    return 'Rejected';
  }
  return 'Not Submitted';
}

function normalizeAadhaarNumber(rawValue) {
  const digits = String(rawValue || '').replace(/\D/g, '');
  if (!/^\d{12}$/.test(digits)) {
    throw new Error('Enter a valid 12-digit Aadhaar number.');
  }
  return digits;
}

function maskAadhaar(aadhaarDigits) {
  const digits = String(aadhaarDigits || '').replace(/\D/g, '');
  if (digits.length < 4) {
    return 'XXXXXXXXXXXX';
  }
  return `XXXXXXXX${digits.slice(-4)}`;
}

function hashSensitive(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function extractKycImageData(rawInput, fieldLabel) {
  const raw = String(rawInput || '').trim();
  if (!raw) {
    throw new Error(`${fieldLabel} image is required.`);
  }

  const matched = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!matched) {
    throw new Error(`${fieldLabel} must be a valid base64 image.`);
  }

  const mimeType = String(matched[1] || '').trim().toLowerCase();
  const base64Payload = String(matched[2] || '').replace(/\s/g, '');
  if (!KYC_ALLOWED_IMAGE_TYPES.includes(mimeType)) {
    throw new Error(`${fieldLabel} image type is not supported.`);
  }

  const buffer = Buffer.from(base64Payload, 'base64');
  if (!buffer || buffer.length === 0) {
    throw new Error(`${fieldLabel} image data is invalid.`);
  }
  if (buffer.length > KYC_MAX_IMAGE_BYTES) {
    throw new Error(`${fieldLabel} image must be 5MB or smaller.`);
  }

  return {
    dataUrl: `data:${mimeType};base64,${base64Payload}`,
    mimeType,
    sizeBytes: buffer.length,
    sha256: hashSensitive(buffer.toString('base64'))
  };
}

function createKycRequestId() {
  return `kyc_${Date.now()}_${Math.floor(100000 + Math.random() * 900000)}`;
}

async function runKycFaceMatch({ aadhaarFrontImage, selfieWithDocumentImage }) {
  const endpoint = String(process.env.KYC_FACE_MATCH_ENDPOINT || '').trim();
  const apiKey = String(process.env.KYC_FACE_MATCH_API_KEY || '').trim();
  const timeoutMs = Math.max(3000, Number.parseInt(String(process.env.KYC_FACE_MATCH_TIMEOUT_MS || '12000'), 10) || 12000);

  // ── Local face match (no external API needed) ──────────────────────────────
  if (!endpoint) {
    try {
      const result = await localFaceMatch(
        aadhaarFrontImage.dataUrl,
        selfieWithDocumentImage.dataUrl,
        KYC_FACE_MATCH_THRESHOLD
      );
      console.log(`[KYC local-face-match] score=${result.score} passed=${result.passed} reason=${result.reason}`);
      return {
        provider: 'local',
        available: true,
        passed: result.passed,
        score: result.score,
        reason: result.reason
      };
    } catch (localErr) {
      console.error('[KYC local-face-match error]', localErr?.message);
      return {
        provider: 'local',
        available: false,
        passed: false,
        score: null,
        reason: String(localErr?.message || 'local_face_match_failed')
      };
    }
  }

  // ── External API face match ────────────────────────────────────────────────
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify({
        documentImage: aadhaarFrontImage.dataUrl,
        selfieImage: selfieWithDocumentImage.dataUrl
      }),
      signal: controller.signal
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        provider: 'external',
        available: false,
        passed: false,
        score: null,
        reason: String(payload?.message || `face_match_http_${response.status}`)
      };
    }

    const scoreRaw = Number(payload?.score ?? payload?.similarity ?? payload?.confidence ?? NaN);
    const score = Number.isFinite(scoreRaw) ? Math.max(0, Math.min(100, scoreRaw)) : null;
    const passedByProvider = payload?.passed === true || payload?.match === true;
    const passedByThreshold = score !== null ? score >= KYC_FACE_MATCH_THRESHOLD : false;

    return {
      provider: String(payload?.provider || 'external').trim().toLowerCase() || 'external',
      available: true,
      passed: Boolean(passedByProvider || passedByThreshold),
      score,
      reason: passedByProvider || passedByThreshold ? '' : 'face_similarity_below_threshold'
    };
  } catch (error) {
    return {
      provider: 'external',
      available: false,
      passed: false,
      score: null,
      reason: String(error?.name === 'AbortError' ? 'face_match_timeout' : error?.message || 'face_match_failed')
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildP2PKycProfileFromCredential(credential = {}) {
  const status = normalizeKycStatus(credential?.kycStatus);
  return {
    status,
    statusLabel: getKycStatusLabel(status),
    canBuy: true,
    level: String(credential?.kycLevel || 'BASIC').trim().toUpperCase() || 'BASIC',
    aadhaarLast4: String(credential?.kycAadhaarLast4 || '').trim(),
    requestId: String(credential?.kycRequestId || '').trim(),
    updatedAt: credential?.kycUpdatedAt ? new Date(credential.kycUpdatedAt).toISOString() : null,
    verifiedAt: credential?.kycVerifiedAt ? new Date(credential.kycVerifiedAt).toISOString() : null,
    rejectedAt: credential?.kycRejectedAt ? new Date(credential.kycRejectedAt).toISOString() : null,
    rejectionReason: String(credential?.kycRejectionReason || credential?.kycRemarks || '').trim()
  };
}

async function getP2PKycProfileByEmail(email) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail || !repos || typeof repos.getP2PCredential !== 'function') {
    return buildP2PKycProfileFromCredential();
  }
  const credential = await repos.getP2PCredential(normalizedEmail);
  return buildP2PKycProfileFromCredential(credential || {});
}

function createFallbackOrderBook(symbol) {
  const basePrice = DEFAULT_SYMBOL_PRICES[symbol] || 100;
  const asks = [];
  const bids = [];
  const trades = [];
  const now = Date.now();

  for (let i = 0; i < 10; i += 1) {
    const askPrice = Number((basePrice + i * (basePrice * 0.00045 + 0.01)).toFixed(6));
    const bidPrice = Number((basePrice - i * (basePrice * 0.00045 + 0.01)).toFixed(6));
    const askQty = Number((0.6 + i * 0.21).toFixed(5));
    const bidQty = Number((0.65 + i * 0.19).toFixed(5));

    asks.push({
      price: askPrice,
      quantity: askQty,
      total: Number((askPrice * askQty).toFixed(2))
    });
    bids.push({
      price: bidPrice,
      quantity: bidQty,
      total: Number((bidPrice * bidQty).toFixed(2))
    });
  }

  for (let i = 0; i < 18; i += 1) {
    const side = i % 2 === 0 ? 'buy' : 'sell';
    const drift = (Math.random() - 0.5) * basePrice * 0.0012;
    const price = Number((basePrice + drift).toFixed(6));
    const quantity = Number((Math.random() * 1.2 + 0.05).toFixed(5));
    trades.push({
      id: `fallback_${i}`,
      price,
      quantity,
      side,
      time: now - i * 25000
    });
  }

  return {
    source: 'fallback',
    symbol,
    updatedAt: new Date().toISOString(),
    ticker: {
      lastPrice: basePrice,
      change24h: 0,
      high24h: Number((basePrice * 1.02).toFixed(6)),
      low24h: Number((basePrice * 0.98).toFixed(6)),
      volume24h: Number((basePrice * 500).toFixed(2))
    },
    orderBook: { asks, bids },
    trades
  };
}

const KLINE_INTERVAL_MS = {
  '1m': 60 * 1000,
  '3m': 3 * 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000
};

function normalizeKlineInterval(rawInterval) {
  const interval = String(rawInterval || '')
    .trim()
    .toLowerCase();
  if (KLINE_INTERVAL_MS[interval]) {
    return interval;
  }
  return '15m';
}

function normalizeKlineLimit(rawLimit) {
  const parsed = Number.parseInt(rawLimit, 10);
  if (!Number.isFinite(parsed)) {
    return 120;
  }
  return Math.min(Math.max(parsed, 20), 500);
}

function createFallbackKlines(symbol, interval = '15m', limit = 120) {
  const intervalMs = KLINE_INTERVAL_MS[interval] || KLINE_INTERVAL_MS['15m'];
  const safeLimit = normalizeKlineLimit(limit);
  const basePrice = DEFAULT_SYMBOL_PRICES[symbol] || 100;
  const startTime = Date.now() - safeLimit * intervalMs;
  const klines = [];

  let prevClose = basePrice * (0.98 + Math.random() * 0.04);
  for (let i = 0; i < safeLimit; i += 1) {
    const openTime = startTime + i * intervalMs;
    const open = prevClose;
    const drift = (Math.sin(i / 7) + (Math.random() - 0.5) * 0.65) * basePrice * 0.0013;
    const close = Math.max(0.000001, open + drift);
    const high = Math.max(open, close) + Math.abs(drift) * 0.85 + basePrice * 0.00035;
    const low = Math.max(0.000001, Math.min(open, close) - Math.abs(drift) * 0.85 - basePrice * 0.00035);
    const volume = Math.abs(drift) * 2800 + basePrice * (0.08 + Math.random() * 0.2);

    klines.push({
      openTime,
      closeTime: openTime + intervalMs - 1,
      open: Number(open.toFixed(6)),
      high: Number(high.toFixed(6)),
      low: Number(low.toFixed(6)),
      close: Number(close.toFixed(6)),
      volume: Number(volume.toFixed(4))
    });

    prevClose = close;
  }

  return {
    source: 'fallback',
    symbol,
    interval,
    klines
  };
}

function createStableSymbolDrift(symbol, minuteBucket = Math.floor(Date.now() / 60000)) {
  const seed = String(symbol || '')
    .split('')
    .reduce((sum, char, index) => sum + char.charCodeAt(0) * (index + 3), 0);
  const wave = Math.sin((minuteBucket + seed) / 13);
  const micro = ((seed % 17) - 8) * 0.04;
  return wave * 0.9 + micro;
}

const FALLBACK_QUOTE_VOLUMES = {
  BTCUSDT: 1_650_000_000, ETHUSDT: 980_000_000, SOLUSDT: 340_000_000,
  HYPEUSDT: 120_000_000,  XAUUSDT: 79_000_000,
};

function createFallbackTickerSnapshot(symbols) {
  const safeSymbols = Array.isArray(symbols) && symbols.length ? symbols : DEFAULT_TICKER_SYMBOLS;
  const nowBucket = Math.floor(Date.now() / 60000);

  return safeSymbols.map((symbol) => {
    const refPrice = DEFAULT_SYMBOL_PRICES[symbol] || 100;
    const driftPercent = createStableSymbolDrift(symbol, nowBucket);
    const priceFactor = 1 + driftPercent / 100;
    const lastPrice = Number((refPrice * priceFactor).toFixed(6));

    return {
      symbol,
      lastPrice,
      change24h: Number(driftPercent.toFixed(2)),
      quoteVolume: FALLBACK_QUOTE_VOLUMES[symbol] || 50_000_000
    };
  });
}

function normalizeTradeSide(rawSide) {
  return String(rawSide || '').trim().toLowerCase() === 'sell' ? 'sell' : 'buy';
}

function normalizeTradeAmount(rawAmount) {
  const amount = Number(rawAmount);
  if (!Number.isFinite(amount)) {
    return 0;
  }
  return Number(amount.toFixed(2));
}

function normalizeSignupContact(input) {
  const raw = String(input || '').trim();
  const digits = raw.replace(/\D/g, '');

  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
    return { type: 'email', value: raw.toLowerCase() };
  }
  if (/^\d{10}$/.test(digits)) {
    return { type: 'phone', value: digits };
  }
  return null;
}

async function trySendSignupEmailOtp(email, code) {
  if (!authEmailService || typeof authEmailService.sendSignupOtpEmail !== 'function') {
    return { delivered: false, reason: 'missing_email_provider_config' };
  }

  try {
    const expiresInMinutes = Math.max(1, Math.floor(SIGNUP_OTP_TTL_MS / (60 * 1000)));
    return await authEmailService.sendSignupOtpEmail(email, code, { expiresInMinutes });
  } catch (error) {
    return { delivered: false, reason: `provider_error:${error.message}` };
  }
}

function parseCookies(req) {
  const rawCookie = req.headers.cookie || '';
  const parsed = {};

  for (const item of rawCookie.split(';')) {
    const [rawKey, ...rawValueParts] = item.trim().split('=');
    if (!rawKey) {
      continue;
    }
    parsed[rawKey] = decodeURIComponent(rawValueParts.join('='));
  }

  return parsed;
}

function appendSetCookie(res, cookieValue) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [cookieValue]);
    return;
  }

  if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieValue]);
    return;
  }

  res.setHeader('Set-Cookie', [existing, cookieValue]);
}

function setCookie(res, key, value, maxAgeSeconds, options = {}) {
  const sameSite = options.sameSite || 'Lax';
  const pathValue = options.path || '/';
  const secure = options.secure === undefined ? IS_PRODUCTION : Boolean(options.secure);
  const httpOnly = options.httpOnly === undefined ? true : Boolean(options.httpOnly);
  const cookieParts = [
    `${key}=${encodeURIComponent(String(value || ''))}`,
    `Path=${pathValue}`,
    `Max-Age=${Math.max(0, Number(maxAgeSeconds) || 0)}`,
    `SameSite=${sameSite}`
  ];
  if (httpOnly) {
    cookieParts.push('HttpOnly');
  }
  if (secure) {
    cookieParts.push('Secure');
  }
  appendSetCookie(res, cookieParts.join('; '));
}

function clearCookie(res, key, options = {}) {
  setCookie(res, key, '', 0, options);
}

function createToken() {
  return crypto.randomBytes(32).toString('hex');
}

function createIpAttemptLimiter({ maxAttempts, windowMs }) {
  const store = new Map();
  return function checkAttempt(ipKey) {
    const key = String(ipKey || 'unknown');
    const now = Date.now();
    const existing = store.get(key);
    if (!existing || now > existing.resetAt) {
      store.set(key, {
        count: 1,
        resetAt: now + windowMs
      });
      return {
        allowed: true
      };
    }

    if (existing.count >= maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000))
      };
    }

    existing.count += 1;
    store.set(key, existing);
    return {
      allowed: true
    };
  };
}

// Mirrors sanitizeImageUrl in public/p2p-chat.js — that copy only protects
// users of that one page. Any endpoint that stores a user-supplied "image"
// value (P2P appeal evidence, order-chat images) must run it server-side too,
// otherwise a value like "javascript:..." gets stored as-is and the admin
// dashboard turns it into a clickable link/thumbnail — stored XSS in the
// admin's session the moment they open it.
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp);base64,[a-z0-9+/=\s]+$/i;
const SAFE_REMOTE_IMAGE_RE = /^https?:\/\/[^\s]+$/i;
function sanitizeStoredImageUrl(rawUrl) {
  const source = String(rawUrl || '').trim();
  if (!source) return '';
  if (SAFE_DATA_IMAGE_RE.test(source)) return source;
  if (SAFE_REMOTE_IMAGE_RE.test(source)) return source;
  if (source.startsWith('/')) return source;
  return '';
}

// A payment screenshot sent with "mark as paid": an inline image only (no outside
// links), small enough to sit inside the order document. Returns '' otherwise.
const MAX_PAYMENT_PROOF_CHARS = 3 * 1024 * 1024;
function readPaymentProof(body) {
  const source = String(body?.proofBase64 || '').trim();
  return source.length <= MAX_PAYMENT_PROOF_CHARS && SAFE_DATA_IMAGE_RE.test(source) ? source : '';
}

function readCancelReason(body) {
  return String(body?.reason || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 200);
}

function getPaymentProof(order) {
  const message = (order?.messages || []).find((item) => item.isPaymentProof && item.imageBase64);
  return message ? message.imageBase64 : null;
}

function getRequestIp(req) {
  const forwardedRaw = String(req.headers['x-forwarded-for'] || '').trim();
  const firstForwarded = forwardedRaw.split(',')[0].trim();
  return firstForwarded || String(req.ip || req.connection?.remoteAddress || 'unknown');
}

const loginAttemptLimiter = createIpAttemptLimiter({
  maxAttempts: 5,
  windowMs: 15 * 60 * 1000  // 15-minute lockout after 5 failed attempts
});

// A 6-digit OTP (900,000 possibilities) is brute-forceable in its 10-minute
// validity window without a strict limiter — this caps both the requesting
// IP and the target email independently, so an attacker can't just rotate IPs.
const resetPasswordIpLimiter = createIpAttemptLimiter({
  maxAttempts: 8,
  windowMs: 15 * 60 * 1000
});
const resetPasswordEmailLimiter = createIpAttemptLimiter({
  maxAttempts: 8,
  windowMs: 15 * 60 * 1000
});

// Guest support-chat tickets are looked up by ticketId with no login (by
// design — a user without an account can still get support). That makes
// ticketId itself a bearer token, so without a limiter here an attacker
// could script through IDs and read/post into other people's conversations.
// An open chat checks for replies every few seconds. Ticket ids are 128 random bits,
// so this limit is about load, not about guessing them.
const supportTicketLookupLimiter = createIpAttemptLimiter({
  maxAttempts: 150,
  windowMs: 5 * 60 * 1000
});

// SECURITY: validate support-ticket/chat `image` fields as a *whole-string* match, not a
// startsWith('data:image/') prefix check — a prefix check lets anything after the prefix
// (including quotes/attribute-breakout text) through untouched, which becomes stored XSS
// once the value is interpolated into an `src="..."` attribute in the admin dashboard or
// the p2p.html support widget. This regex requires the entire string to be a well-formed
// base64 data URL.
const SUPPORT_IMAGE_DATA_URL_RE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+=*$/;
function isValidSupportImage(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 6 * 1024 * 1024) return false; // ~6MB base64 ceiling
  return SUPPORT_IMAGE_DATA_URL_RE.test(trimmed);
}

async function createSession() {
  const token = createToken();
  await repos.createAdminSession(token, Date.now() + SESSION_TTL_MS);
  return token;
}

async function isSessionValid(token) {
  if (!token) return false;

  // HMAC fallback token (used when repos/DB not ready at login time)
  if (token.includes('.') && !repos) {
    try {
      const [b64, sig] = token.split('.');
      const payload = Buffer.from(b64, 'base64url').toString();
      const secret = process.env.JWT_SECRET || process.env.SESSION_SECRET;
      if (!secret) return false;
      const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
      if (sig !== expected) return false;
      const expiresAt = parseInt(payload.split(':')[1], 10);
      return Date.now() < expiresAt;
    } catch (_) { return false; }
  }
  if (token.includes('.') && repos) {
    try {
      const [b64, sig] = token.split('.');
      const payload = Buffer.from(b64, 'base64url').toString();
      const secret = process.env.JWT_SECRET || process.env.SESSION_SECRET;
      if (!secret) return false;
      const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
      if (sig === expected) {
        const expiresAt = parseInt(payload.split(':')[1], 10);
        return Date.now() < expiresAt;
      }
    } catch (_) {}
  }

  try {
    const session = await repos.getAdminSession(token);
    if (!session || !session.expiresAt) return false;
    if (new Date(session.expiresAt).getTime() < Date.now()) {
      await repos.deleteAdminSession(token);
      return false;
    }
    await repos.refreshAdminSession(token, Date.now() + SESSION_TTL_MS);
    return true;
  } catch (_) { return false; }
}

async function requiresAdminSession(req, res, next) {
  if (authMiddleware) {
    return authMiddleware.requireAdmin({ allowLegacy: true })(req, res, next);
  }
  try {
    const cookies = parseCookies(req);
    const token = cookies[SESSION_COOKIE_NAME];

    if (!(await isSessionValid(token))) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    return next();
  } catch (error) {
    return res.status(500).json({ message: 'Server error while validating admin session.' });
  }
}

function isLegacyAdminIdentifier(identifier) {
  const normalized = String(identifier || '').trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (normalized === ADMIN_SEED_EMAIL) {
    return true;
  }
  if (normalized === ADMIN_SEED_USERNAME) {
    return true;
  }
  return normalized === `${ADMIN_SEED_USERNAME}@admin.local`;
}

async function handleLegacyAdminLogin(req, res) {
  const ipAddress = getRequestIp(req);
  const limiter = loginAttemptLimiter(`admin_legacy_login:${ipAddress}`);
  if (!limiter.allowed) {
    res.setHeader('Retry-After', String(limiter.retryAfterSeconds));
    return res.status(429).json({
      message: 'Too many login attempts. Please try again later.',
      retryAfterSeconds: limiter.retryAfterSeconds
    });
  }

  const identifier = String(req.body?.email || req.body?.username || req.body?.identifier || '')
    .trim()
    .toLowerCase();
  const password = String(req.body?.password || '').trim();

  if (!identifier || !password) {
    return res.status(400).json({ message: 'Admin email/username and password are required.' });
  }

  if (!isLegacyAdminIdentifier(identifier) || password !== ADMIN_PASSWORD) {
    return res.status(401).json({ message: 'Invalid login credentials.' });
  }

  let sessionToken;
  if (repos) {
    sessionToken = await createSession();
  } else {
    // DB not ready — use a signed HMAC token so session works without MongoDB
    const secret = process.env.JWT_SECRET || process.env.SESSION_SECRET;
    if (!secret) throw new Error('JWT_SECRET env var is required for admin sessions.');
    const payload = `admin_legacy:${Date.now() + SESSION_TTL_MS}`;
    const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    sessionToken = `${Buffer.from(payload).toString('base64url')}.${sig}`;
  }
  setCookie(res, SESSION_COOKIE_NAME, sessionToken, Math.floor(SESSION_TTL_MS / 1000), {
    sameSite: 'Lax',
    secure: IS_PRODUCTION,
    httpOnly: true
  });

  return res.json({
    message: 'Admin login successful.',
    admin: {
      id: 'admin_legacy',
      username: ADMIN_SEED_USERNAME,
      email: ADMIN_SEED_EMAIL,
      role: ADMIN_SEED_ROLE,
      status: 'ACTIVE'
    },
    legacySession: true
  });
}

// Keep admin login available even if modular admin routes are delayed (e.g. external DB module timeouts).
app.post('/api/admin/auth/login', async (req, res, next) => {
  if (adminControllers && adminAuthMiddleware) {
    return next();
  }
  return handleLegacyAdminLogin(req, res);
});

app.post('/api/admin/login', async (req, res, next) => {
  if (adminControllers && adminAuthMiddleware) {
    return next();
  }
  return handleLegacyAdminLogin(req, res);
});

function buildP2PUserFromEmail(email, role = 'USER') {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const baseName = normalizedEmail.split('@')[0] || 'trader';
  const username = baseName.replace(/[^a-z0-9_]/gi, '_').slice(0, 20) || 'trader';
  const userHash = crypto.createHash('sha1').update(normalizedEmail).digest('hex').slice(0, 16);
  return {
    id: `usr_${userHash}`,
    username,
    email: normalizedEmail,
    role: tokenService.normalizeRole(role),
    expiresAt: Date.now() + P2P_USER_TTL_MS
  };
}

async function createP2PUserSession(email, role = 'USER') {
  const token = createToken();
  const user = buildP2PUserFromEmail(email, role);

  await repos.createP2PUserSession(token, user, user.expiresAt);
  return { token, user };
}

async function persistRefreshToken(user, refreshToken, refreshTokenExpiresAtMs) {
  await repos.saveRefreshToken({
    userId: user.id,
    role: user.role,
    username: user.username,
    email: user.email,
    tokenHash: tokenService.hashRefreshToken(refreshToken),
    issuedAt: Date.now(),
    expiresAt: refreshTokenExpiresAtMs
  });
}

async function issueAuthTokenPairForUser(user) {
  const tokenPair = tokenService.createTokenPair(user);
  await persistRefreshToken(user, tokenPair.refreshToken, tokenPair.refreshTokenExpiresAt);
  return tokenPair;
}

function setP2PAuthCookies(res, tokenPair) {
  setCookie(res, P2P_ACCESS_COOKIE_NAME, tokenPair.accessToken, tokenService.ACCESS_TOKEN_TTL_SECONDS);
  setCookie(res, P2P_REFRESH_COOKIE_NAME, tokenPair.refreshToken, tokenService.REFRESH_TOKEN_TTL_SECONDS);
}

function clearP2PAuthCookies(res) {
  clearCookie(res, P2P_ACCESS_COOKIE_NAME);
  clearCookie(res, P2P_REFRESH_COOKIE_NAME);
}

function setAdminAuthCookies(res, tokenPair) {
  setCookie(res, ADMIN_ACCESS_COOKIE_NAME, tokenPair.accessToken, tokenService.ACCESS_TOKEN_TTL_SECONDS);
  setCookie(res, ADMIN_REFRESH_COOKIE_NAME, tokenPair.refreshToken, tokenService.REFRESH_TOKEN_TTL_SECONDS);
}

function clearAdminAuthCookies(res) {
  clearCookie(res, ADMIN_ACCESS_COOKIE_NAME);
  clearCookie(res, ADMIN_REFRESH_COOKIE_NAME);
}

function toP2PRequestUser(input = {}) {
  const userId = String(input.id || input.userId || input.sub || '').trim();
  if (!userId) {
    return null;
  }

  return {
    id: userId,
    userId,
    username: String(input.username || '').trim(),
    email: String(input.email || '')
      .trim()
      .toLowerCase(),
    role: tokenService.normalizeRole(input.role || 'USER'),
    expiresAt: Date.now() + P2P_USER_TTL_MS
  };
}

async function restoreP2PUserFromRefreshToken(req, res) {
  if (!repos) {
    return null;
  }

  const cookies = parseCookies(req);
  const refreshToken = authMiddleware
    ? authMiddleware.extractRefreshTokenFromRequest(req)
    : String(cookies[P2P_REFRESH_COOKIE_NAME] || '').trim();

  if (!refreshToken) {
    return null;
  }

  const clearAuthState = async () => {
    const refreshTokenHash = tokenService.hashRefreshToken(refreshToken);
    await repos.deleteRefreshTokenByHash(refreshTokenHash).catch(() => {});
    if (res) {
      clearCookie(res, P2P_USER_COOKIE_NAME);
      clearP2PAuthCookies(res);
    }
  };

  try {
    const decoded = tokenService.verifyRefreshToken(refreshToken);
    const refreshTokenHash = tokenService.hashRefreshToken(refreshToken);
    const dbToken = await repos.getRefreshTokenByHash(refreshTokenHash);
    if (!dbToken || String(dbToken.userId || '').trim() !== String(decoded.sub || '').trim()) {
      await clearAuthState();
      return null;
    }

    const expiresAtMs = new Date(dbToken.expiresAt).getTime();
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
      await clearAuthState();
      return null;
    }

    const user = toP2PRequestUser({
      id: dbToken.userId,
      username: dbToken.username,
      email: dbToken.email,
      role: dbToken.role
    });
    if (!user) {
      await clearAuthState();
      return null;
    }

    if (res) {
      const tokenPair = await issueAuthTokenPairForUser(user);
      setP2PAuthCookies(res, tokenPair);

      if (user.email) {
        const legacySession = await createP2PUserSession(user.email, user.role);
        setCookie(res, P2P_USER_COOKIE_NAME, legacySession.token, P2P_USER_TTL_MS / 1000);
      }
    }

    return user;
  } catch (error) {
    await clearAuthState();
    return null;
  }
}

async function getP2PUserFromRequest(req, res = null) {
  if (authMiddleware) {
    const accessToken = authMiddleware.extractAccessTokenFromRequest(req);
    if (accessToken) {
      try {
        const decoded = tokenService.verifyAccessToken(accessToken);
        if (String(decoded?.typ || 'access').trim().toLowerCase() === 'access' && String(decoded?.sub || '').trim()) {
          return toP2PRequestUser(decoded);
        }
      } catch (error) {
        // Fall back to legacy session lookup and refresh-token recovery.
      }
    }
  }

  const cookies = parseCookies(req);
  const token = cookies[P2P_USER_COOKIE_NAME];

  if (!token) {
    return restoreP2PUserFromRefreshToken(req, res);
  }

  if (!repos) return restoreP2PUserFromRefreshToken(req, res); // DB not ready yet

  const session = await repos.getP2PUserSession(token);
  if (!session || !session.expiresAt) {
    return restoreP2PUserFromRefreshToken(req, res);
  }

  if (new Date(session.expiresAt).getTime() < Date.now()) {
    await repos.deleteP2PUserSession(token);
    return restoreP2PUserFromRefreshToken(req, res);
  }

  const expiresAt = Date.now() + P2P_USER_TTL_MS;
  await repos.refreshP2PUserSession(token, expiresAt);

  return {
    id: session.userId,
    userId: session.userId,
    username: session.username,
    email: session.email,
    role: tokenService.normalizeRole(session.role || 'USER'),
    expiresAt
  };
}

// Id of the logged-in visitor on a public route, or '' for a guest.
async function getOptionalP2PViewerId(req) {
  try {
    const user = await getP2PUserFromRequest(req);
    return String(user?.id || '').trim();
  } catch (_) {
    return '';
  }
}

// A merchant's ads show them online from this. Written at most once a minute per account.
const adsMarkedActiveAt = new Map();
function markAdsActive(user) {
  const id = String(user?.id || '').trim();
  if (!id || !repos || Date.now() - (adsMarkedActiveAt.get(id) || 0) < 60 * 1000) return;
  adsMarkedActiveAt.set(id, Date.now());
  repos.updateLastActive(id, user.username).catch(() => adsMarkedActiveAt.delete(id));
}

async function requiresP2PUser(req, res, next) {
  try {
    const user = await getP2PUserFromRequest(req, res);
    if (!user) {
      return res.status(401).json({ message: 'Please login to continue.' });
    }

    const accessProfile = await getCollections().adminUserProfiles.findOne(
      { userId: user.id },
      { projection: { deviceBlocked: 1, ipBlocked: 1, blockedIp: 1 } }
    ).catch(() => null);
    if (accessProfile && (
      accessProfile.deviceBlocked === true ||
      (accessProfile.ipBlocked === true && accessProfile.blockedIp && accessProfile.blockedIp === getRequestIp(req))
    )) {
      return res.status(403).json({ message: 'Access blocked. Contact support.', code: 'ACCESS_BLOCKED' });
    }

    req.authUser = {
      id: user.id,
      username: user.username,
      email: user.email,
      role: tokenService.normalizeRole(user.role || 'USER')
    };
    req.p2pUser = user;

    markAdsActive(user);

    // Update lastActiveAt in p2pCredentials (fire-and-forget, non-blocking)
    if (user.email) {
      const cols = getCollections();
      if (cols && cols.p2pCredentials) {
        cols.p2pCredentials.updateOne(
          { email: user.email },
          { $set: { lastActiveAt: new Date() } }
        ).catch(() => {});
      }
    }

    return next();
  } catch (error) {
    return res.status(500).json({ message: 'Server error while validating user session.' });
  }
}

function createOfferId() {
  return repos.nextCounterValue('p2p_offer_seq').then((sequence) => `ofr_${sequence}`);
}

function findOrderByReference(reference) {
  return repos.getP2POrderByReference(reference);
}

function getParticipantsText(order) {
  if (Array.isArray(order.participants) && order.participants.length > 0) {
    return order.participants.map((participant) => participant.username).join(', ');
  }

  const sellerName = String(order.sellerUsername || 'seller').trim();
  const buyerName = String(order.buyerUsername || 'buyer').trim();
  return `${buyerName}, ${sellerName}`;
}

// Appeal photos are megabytes each and only the admin panel shows them: order lists and order
// pages get the names without the pictures.
function withoutAppealFiles(details) {
  if (!details) return null;
  if (!Array.isArray(details.attachments)) return details;
  return { ...details, attachments: details.attachments.map(({ dataUrl, ...file }) => file) };
}

function normalizeOrderState(order) {
  if (!order) {
    return null;
  }

  const disputedDate = order.disputedAt ? new Date(order.disputedAt) : null;
  const remainingSeconds =
    P2P_ORDER_ACTIVE_STATUSES.includes(order.status) && Number(order.expiresAt) > Date.now()
      ? Math.max(0, Math.floor((Number(order.expiresAt) - Date.now()) / 1000))
      : 0;

  return {
    id: order.id,
    reference: order.reference,
    side: order.side,
    asset: order.asset,
    status: order.status,
    advertiser: order.advertiser,
    price: order.price,
    amountInr: order.amountInr,
    assetAmount: order.assetAmount,
    paymentMethod: order.paymentMethod || 'UPI',
    cancelReason: order.cancelReason || null,
    cancelledByRole: order.cancelledByRole || null,
    participants: order.participants,
    participantsLabel: getParticipantsText(order),
    sellerUserId: order.sellerUserId,
    sellerId: order.sellerId || order.sellerUserId || null,
    sellerUsername: order.sellerUsername,
    sellerEmail: order.sellerEmail || null,
    buyerUserId: order.buyerUserId,
    buyerId: order.buyerId || order.buyerUserId || null,
    buyerUsername: order.buyerUsername,
    buyerEmail: order.buyerEmail || null,
    escrowAmount: order.escrowAmount,
    disputedAt: disputedDate && !Number.isNaN(disputedDate.getTime()) ? disputedDate.toISOString() : null,
    disputedBy: order.disputedBy || null,
    disputeReason: order.disputeReason || null,
    disputeStatus: order.disputeStatus || null,
    appealDetails: withoutAppealFiles(order.appealDetails),
    appealedByRole: order.appealedByRole || null,
    // a release has started and not yet finished; after two minutes the order may be appealed
    releasing: Boolean(order.releaseLock) && ['PAYMENT_SENT', 'PAID', 'DISPUTED'].includes(order.status),
    releaseOverdue: Boolean(order.releaseLock) && ['PAYMENT_SENT', 'PAID'].includes(order.status)
      && Date.now() - Number(order.releaseLockAt || 0) > 2 * 60 * 1000,
    preDisputeStatus: order.preDisputeStatus || null,
    isParticipant: true,
    createdAt: new Date(order.createdAt).toISOString(),
    expiresAt: new Date(order.expiresAt).toISOString(),
    updatedAt: new Date(order.updatedAt).toISOString(),
    remainingSeconds
  };
}

function isParticipant(order, userId, p2pUser) {
  if (!order || !userId) return false;

  // Check participants array by id
  if (Array.isArray(order.participants) && order.participants.some((p) => p.id === userId)) return true;

  // Check direct userId fields
  if ([order.sellerUserId, order.buyerUserId, order.sellerId, order.buyerId].includes(userId)) return true;

  // Orders stored differently in the past: see lib/p2p-participants
  return Boolean(participantRole(order, { ...(p2pUser || {}), id: userId }));
}

function resolveMyRole(order, p2pUser) {
  return participantRole(order, p2pUser);
}

function addSystemMessage(order, text) {
  const now = Date.now();
  order.messages.push({
    id: `msg_${now}_${Math.floor(Math.random() * 1000)}`,
    sender: 'System',
    text,
    createdAt: now
  });
}

function toClientMessages(messages) {
  return messages.map((msg) => {
    const m = {
      id: msg.id,
      sender: msg.sender,
      text: msg.text,
      createdAt: new Date(msg.createdAt).toISOString()
    };
    if (msg.imageBase64) m.imageBase64 = msg.imageBase64;
    if (msg.imageUrl) m.imageUrl = msg.imageUrl;
    if (msg.isPaymentProof) m.isPaymentProof = true;
    if (msg.role) m.role = msg.role; // 'buyer' | 'seller' | undefined=all
    if (msg.senderRole) m.senderRole = msg.senderRole;
    if (msg.messageType) m.messageType = msg.messageType;
    if (msg.isSystem != null) m.isSystem = Boolean(msg.isSystem);
    return m;
  });
}

function getOrderStreams(orderId) {
  if (!p2pOrderStreams.has(orderId)) {
    p2pOrderStreams.set(orderId, new Set());
  }
  return p2pOrderStreams.get(orderId);
}

function broadcastOrderEvent(orderId, eventName, payload) {
  const streams = p2pOrderStreams.get(orderId);
  if (!streams || streams.size === 0) {
    return;
  }

  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const stream of streams) {
    stream.write(data);
  }
}

function getOrderParticipantIds(order) {
  const participantIds = new Set();
  for (const candidate of [order?.sellerUserId, order?.buyerUserId, order?.sellerId, order?.buyerId]) {
    const normalized = String(candidate || '').trim();
    if (normalized) {
      participantIds.add(normalized);
    }
  }
  return Array.from(participantIds);
}

function broadcastParticipantOrderEvent(order, eventName, payload) {
  for (const participantId of getOrderParticipantIds(order)) {
    broadcastUserEvent(participantId, eventName, payload);
  }
}

function cloneOrder(order) {
  return JSON.parse(JSON.stringify(order));
}

async function withOrderMutation(orderId, mutator, maxRetries = 4) {
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const current = await repos.getP2POrderById(orderId);
    if (!current) {
      return { error: 'not_found' };
    }

    const next = cloneOrder(current);
    const mutatorResult = mutator(next, current);
    if (mutatorResult?.error) {
      return mutatorResult;
    }

    const updated = await repos.replaceP2POrderIfVersionMatches(orderId, current.updatedAt, next);
    if (updated) {
      return { order: next, meta: mutatorResult?.meta || {} };
    }
  }

  return { error: 'conflict' };
}

app.post('/api/p2p/login', async (req, res) => {
  if (!repos) return res.status(503).json({ message: 'Service is starting up. Please try again in a moment.' });
  const requestIp = getRequestIp(req);
  const requestUa = String(req.headers['user-agent'] || '').trim().slice(0, 1024);
  const ipCheck = loginAttemptLimiter(`p2p_login:${getRequestIp(req)}`);
  if (!ipCheck.allowed) {
    if (auditLogService) {
      await auditLogService.safeLog({
        userId: '',
        action: 'login_failed',
        ipAddress: requestIp,
        metadata: { reason: 'rate_limited', route: '/api/p2p/login' }
      });
    }
    res.setHeader('Retry-After', String(ipCheck.retryAfterSeconds));
    return res.status(429).json({
      message: 'Too many login attempts. Please try again later.',
      retryAfterSeconds: ipCheck.retryAfterSeconds
    });
  }

  const email = String(req.body.email || '')
    .trim()
    .toLowerCase();
  const password = String(req.body.password || '').trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    if (auditLogService) {
      await auditLogService.safeLog({
        userId: '',
        action: 'login_failed',
        ipAddress: requestIp,
        metadata: { reason: 'invalid_email', route: '/api/p2p/login', email }
      });
    }
    return res.status(400).json({ message: 'Enter a valid email address.' });
  }
  if (password.length < 6) {
    if (auditLogService) {
      await auditLogService.safeLog({
        userId: '',
        action: 'login_failed',
        ipAddress: requestIp,
        metadata: { reason: 'invalid_password_length', route: '/api/p2p/login', email }
      });
    }
    return res.status(400).json({ message: 'Password must be at least 6 characters.' });
  }

  try {
    const existingCredential = await repos.getP2PCredential(email);
    if (!existingCredential) {
      if (auditLogService) {
        await auditLogService.safeLog({
          userId: '',
          action: 'login_failed',
          ipAddress: requestIp,
          metadata: { reason: 'account_not_found', route: '/api/p2p/login', email }
        });
      }
      // Generic message — don't reveal whether email exists (prevents enumeration)
      return res.status(401).json({ message: 'Invalid email or password.' });
    }
    if (!repos.verifyPassword(password, existingCredential.passwordHash)) {
      if (auditLogService) {
        await auditLogService.safeLog({
          userId: '',
          action: 'login_failed',
          ipAddress: requestIp,
          metadata: { reason: 'invalid_credentials', route: '/api/p2p/login', email }
        });
      }
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const userRole = tokenService.normalizeRole(existingCredential.role || 'USER');

    const { token, user } = await createP2PUserSession(email, userRole);
    const tokenPair = await issueAuthTokenPairForUser(user);
    await walletService.ensureWallet(user.id, { username: user.username });
    setCookie(res, P2P_USER_COOKIE_NAME, token, P2P_USER_TTL_MS / 1000);
    setP2PAuthCookies(res, tokenPair);
    if (auditLogService) {
      const loc = await getIpLocation(requestIp);
      await auditLogService.safeLog({
        userId: user.id,
        action: 'login_success',
        ipAddress: requestIp,
        metadata: {
          route: '/api/p2p/login',
          email: user.email,
          role: user.role,
          userAgent: requestUa,
          country: loc.country,
          city: loc.city,
          region: loc.region
        }
      });
    }

    const kycProfile = await getP2PKycProfileByEmail(user.email);

    return res.json({
      message: 'P2P login successful.',
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        kyc: kycProfile
      },
      accessToken: tokenPair.accessToken,
      refreshToken: tokenPair.refreshToken
    });
  } catch (error) {
    clearP2PAuthCookies(res);
    if (auditLogService) {
      await auditLogService.safeLog({
        userId: '',
        action: 'login_failed',
        ipAddress: requestIp,
        metadata: {
          reason: 'server_error',
          route: '/api/p2p/login',
          email
        }
      });
    }
    if (String(error.message || '').includes('JWT_SECRET')) {
      return res.status(503).json({ message: 'JWT auth is not configured.' });
    }
    return res.status(500).json({ message: 'Server error while logging into P2P.' });
  }
});

app.post('/api/signup/send-code', async (req, res) => {
  const contactInfo = normalizeSignupContact(req.body.contact);
  if (!contactInfo) {
    return res.status(400).json({ message: 'Enter a valid email or 10-digit mobile number.' });
  }

  const code = createOtpCode();
  const otpState = {
    code,
    type: contactInfo.type,
    expiresAt: Date.now() + SIGNUP_OTP_TTL_MS,
    attempts: 0
  };

  await repos.upsertSignupOtp(contactInfo.value, otpState);

  let delivery = 'email';
  let deliveryMessage = 'Verification code sent to your email.';

  if (contactInfo.type === 'email') {
    const sendResult = await trySendSignupEmailOtp(contactInfo.value, code);
    if (sendResult.delivered) {
      delivery = 'email';
      deliveryMessage = 'Verification code sent to your email.';
    } else {
      await repos.deleteSignupOtp(contactInfo.value);
      const failureReason = String(sendResult.reason || 'email_provider_unavailable').trim();
      return res.status(503).json({
        message: 'Unable to send email OTP right now.',
        reason: failureReason
      });
    }
  } else {
    await repos.deleteSignupOtp(contactInfo.value);
    return res.status(503).json({
      message: 'SMS OTP service is not configured.',
      reason: 'missing_sms_provider_config'
    });
  }

  const payload = {
    message: deliveryMessage,
    contactType: contactInfo.type,
    expiresInSeconds: Math.floor(SIGNUP_OTP_TTL_MS / 1000),
    delivery
  };

  return res.json(payload);
});

app.post('/api/signup/verify-code', async (req, res) => {
  const contactInfo = normalizeSignupContact(req.body.contact);
  const code = String(req.body.code || '').trim();
  const name = String(req.body.name || 'Website Lead').trim() || 'Website Lead';

  if (!contactInfo) {
    return res.status(400).json({ message: 'Enter a valid email or 10-digit mobile number.' });
  }
  if (!/^\d{6}$/.test(code)) {
    return res.status(400).json({ message: 'Enter a valid 6-digit verification code.' });
  }
  if (name.length < 2) {
    return res.status(400).json({ message: 'Name must be at least 2 characters.' });
  }

  const otpState = await repos.getSignupOtp(contactInfo.value);
  if (!otpState) {
    return res.status(400).json({ message: 'Verification code expired. Please request a new code.' });
  }

  if (new Date(otpState.expiresAt).getTime() < Date.now()) {
    await repos.deleteSignupOtp(contactInfo.value);
    return res.status(400).json({ message: 'Verification code expired. Please request a new code.' });
  }

  if (otpState.code !== code) {
    const attempts = Number(otpState.attempts || 0) + 1;
    if (attempts >= 5) {
      await repos.deleteSignupOtp(contactInfo.value);
      return res.status(400).json({ message: 'Too many failed attempts. Request a new code.' });
    }
    await repos.upsertSignupOtp(contactInfo.value, {
      ...otpState,
      attempts,
      expiresAt: new Date(otpState.expiresAt).getTime()
    });
    return res.status(400).json({ message: 'Invalid verification code.' });
  }

  await repos.deleteSignupOtp(contactInfo.value);

  try {
    await saveLeadRecord(name, contactInfo.value, {
      verified: true,
      verificationMethod: contactInfo.type,
      source: 'signup_otp'
    });
    return res.status(201).json({ message: 'Signup verified successfully.' });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while saving signup.' });
  }
});

// ===== P2P PASSWORD RESET =====
app.post('/api/p2p/forgot-password', async (req, res) => {
  if (!repos) return res.status(503).json({ message: 'Service unavailable.' });
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) return res.status(400).json({ message: 'Valid email required.' });
  try {
    const credential = await repos.getP2PCredential(email);
    // Same per-address limit as the app's reset page, applied to known and unknown addresses alike
    const active = await repos.getSignupOtp(email, { purpose: 'p2p_password_reset' });
    const verdict = passwordResetSendGate(email, {
      hasActiveCode: Boolean(active) && new Date(active.expiresAt).getTime() > Date.now()
    });
    if (verdict.status === 'limit') {
      res.setHeader('Retry-After', String(verdict.retryAfterSeconds));
      return res.status(429).json({ message: 'Too many codes requested for this email. Please try again later.', retryAfterSeconds: verdict.retryAfterSeconds });
    }
    // Always return success to avoid email enumeration
    if (verdict.status === 'send' && credential && authEmailService) {
      const code = createOtpCode();
      await repos.upsertSignupOtp(email, { code, type: 'email', attempts: 0, expiresAt: new Date(Date.now() + 10 * 60 * 1000), payload: {} }, { purpose: 'p2p_password_reset' });
      await authEmailService.sendForgotPasswordOtpEmail(email, code, { expiresInMinutes: 10 }).catch(() => {});
    }
    return res.json({ message: 'If that email is registered, a reset code has been sent.' });
  } catch (error) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

app.post('/api/p2p/reset-password', async (req, res) => {
  if (!repos) return res.status(503).json({ message: 'Service unavailable.' });
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  const newPassword = String(req.body.newPassword || '').trim();
  if (!email || !code || !newPassword) return res.status(400).json({ message: 'Email, code and new password required.' });
  if (newPassword.length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters.' });

  const requestIp = getRequestIp(req);
  const ipCheck = resetPasswordIpLimiter(`reset_pw_ip:${requestIp}`);
  const emailCheck = resetPasswordEmailLimiter(`reset_pw_email:${email}`);
  if (!ipCheck.allowed || !emailCheck.allowed) {
    const retryAfterSeconds = Math.max(ipCheck.retryAfterSeconds || 0, emailCheck.retryAfterSeconds || 0);
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({ message: 'Too many attempts. Please try again later.', retryAfterSeconds });
  }

  try {
    const otp = await consumeOtp(repos, email, code, 'p2p_password_reset');
    if (!otp.ok) {
      return res.status(400).json({
        message: otp.reason === 'too_many'
          ? 'Too many incorrect attempts. Please request a new reset code.'
          : 'Invalid or expired reset code.'
      });
    }
    const hash = repos.hashPassword(newPassword);
    await repos.updateP2PCredentialPassword(email, hash);
    return res.json({ message: 'Password reset successfully. Please login.' });
  } catch (error) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

app.post('/api/p2p/register', async (req, res) => {
  if (!repos) return res.status(503).json({ message: 'Service unavailable.' });

  const requestIp = getRequestIp(req);
  const ipCheck = loginAttemptLimiter(`p2p_register:${requestIp}`);
  if (!ipCheck.allowed) {
    res.setHeader('Retry-After', String(ipCheck.retryAfterSeconds));
    return res.status(429).json({ message: 'Too many attempts. Please try again later.', retryAfterSeconds: ipCheck.retryAfterSeconds });
  }

  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '').trim();
  const otpCode = String(req.body.otpCode || '').trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ message: 'Enter a valid email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ message: 'Password must be at least 8 characters.' });
  }
  if (!/^\d{6}$/.test(otpCode)) {
    return res.status(400).json({ message: 'Enter the 6-digit verification code sent to your email.' });
  }

  try {
    // Verify OTP
    const otpState = await repos.getSignupOtp(email);
    if (!otpState) {
      return res.status(400).json({ message: 'Verification code expired. Please request a new code.' });
    }
    if (new Date(otpState.expiresAt).getTime() < Date.now()) {
      await repos.deleteSignupOtp(email);
      return res.status(400).json({ message: 'Verification code expired. Please request a new code.' });
    }
    if (otpState.code !== otpCode) {
      const attempts = Number(otpState.attempts || 0) + 1;
      if (attempts >= 5) {
        await repos.deleteSignupOtp(email);
        return res.status(400).json({ message: 'Too many failed attempts. Request a new code.' });
      }
      await repos.upsertSignupOtp(email, { ...otpState, attempts, expiresAt: new Date(otpState.expiresAt).getTime() });
      return res.status(400).json({ message: 'Invalid verification code.' });
    }

    // OTP valid — check email not already registered
    const existing = await repos.getP2PCredential(email);
    if (existing) {
      await repos.deleteSignupOtp(email);
      return res.status(409).json({ message: 'An account with this email already exists. Please login.' });
    }

    // Create account
    await repos.deleteSignupOtp(email);
    const hash = repos.hashPassword(password);
    await repos.setP2PCredential(email, hash, { role: 'USER' });

    // Auto-login after registration
    const { token, user } = await createP2PUserSession(email, 'USER');
    const tokenPair = await issueAuthTokenPairForUser(user);
    await walletService.ensureWallet(user.id, { username: user.username });
    setCookie(res, P2P_USER_COOKIE_NAME, token, P2P_USER_TTL_MS / 1000);
    setP2PAuthCookies(res, tokenPair);

    if (auditLogService) {
      await auditLogService.safeLog({
        userId: user.id,
        action: 'register_success',
        ipAddress: requestIp,
        metadata: { email, route: '/api/p2p/register' }
      });
    }

    const kycProfile = await getP2PKycProfileByEmail(user.email);

    // Notify admin via SSE
    broadcastAdminUserEvent({ type: 'new_user', userId: user.id, username: user.username, email: user.email, createdAt: new Date().toISOString() });

    return res.status(201).json({
      message: 'Account created successfully.',
      user: { id: user.id, username: user.username, email: user.email, role: user.role, kyc: kycProfile },
      accessToken: tokenPair.accessToken,
      refreshToken: tokenPair.refreshToken
    });
  } catch (error) {
    console.error('[p2p/register] error:', error?.message);
    return res.status(500).json({ message: 'Server error while creating account.' });
  }
});

app.post('/api/p2p/logout', async (req, res) => {
  const cookies = parseCookies(req);
  const token = cookies[P2P_USER_COOKIE_NAME];
  const refreshToken = authMiddleware ? authMiddleware.extractRefreshTokenFromRequest(req) : String(cookies[P2P_REFRESH_COOKIE_NAME] || '').trim();
  const userFromRequest = await getP2PUserFromRequest(req).catch(() => null);

  try {
    if (token) {
      await repos.deleteP2PUserSession(token);
    }
    if (refreshToken) {
      await repos.deleteRefreshTokenByHash(tokenService.hashRefreshToken(refreshToken));
    } else {
      if (userFromRequest?.id) {
        await repos.deleteRefreshTokensByUserId(userFromRequest.id);
      }
    }

    clearCookie(res, P2P_USER_COOKIE_NAME);
    clearP2PAuthCookies(res);
    return res.json({ message: 'Logged out from P2P.' });
  } catch (error) {
    clearCookie(res, P2P_USER_COOKIE_NAME);
    clearP2PAuthCookies(res);
    return res.status(500).json({ message: 'Server error while logging out from P2P.' });
  }
});

// ── Update P2P username ──
app.put('/api/p2p/profile', requiresP2PUser, async (req, res) => {
  try {
    const userId = req.p2pUser.id;
    const email = req.p2pUser.email;
    const newUsername = String(req.body.nickname || req.body.username || '').trim();

    if (!newUsername || newUsername.length < 3 || newUsername.length > 20) {
      return res.status(400).json({ ok: false, message: 'Username must be 3–20 characters.' });
    }
    if (!/^[a-zA-Z0-9_]+$/.test(newUsername)) {
      return res.status(400).json({ ok: false, message: 'Only letters, numbers and underscores allowed.' });
    }

    const collections = getCollections();

    // Check change limit (max 5 times)
    const cred = await collections.p2pCredentials.findOne({ email });
    const changeCount = Number(cred?.usernameChangeCount || 0);
    if (changeCount >= 5) {
      return res.status(400).json({ ok: false, message: 'Username can only be changed 5 times. Limit reached.' });
    }

    // Check uniqueness
    const taken = await collections.p2pCredentials.findOne({ username: newUsername, email: { $ne: email } });
    if (taken) return res.status(400).json({ ok: false, message: 'Username already taken. Try another.' });

    // Update credential + increment change count
    await collections.p2pCredentials.updateOne(
      { email },
      { $set: { username: newUsername, updatedAt: new Date() }, $inc: { usernameChangeCount: 1 } }
    );

    // Update all offers by this user
    await collections.p2pOffers.updateMany(
      { createdByUserId: userId },
      { $set: { advertiser: newUsername, createdByUsername: newUsername } }
    );

    // Update wallet username
    await collections.wallets.updateOne({ userId }, { $set: { username: newUsername } });

    // Update ALL active sessions so refresh returns the new username immediately
    await collections.p2pUserSessions.updateMany({ userId }, { $set: { username: newUsername } });

    // Update orders where this user is buyer or seller (participants array)
    await collections.p2pOrders.updateMany(
      { 'participants.id': userId },
      { $set: { 'participants.$[p].username': newUsername } },
      { arrayFilters: [{ 'p.id': userId }] }
    );

    const remaining = 5 - (changeCount + 1);
    return res.json({ ok: true, nickname: newUsername, message: 'Username updated.', changesLeft: remaining });
  } catch (err) {
    console.error('[profile] update error:', err.message);
    return res.status(500).json({ ok: false, message: 'Server error while updating username.' });
  }
});

app.post('/api/p2p/change-password', requiresP2PUser, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ ok: false, message: 'currentPassword and newPassword are required.' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ ok: false, message: 'New password must be at least 8 characters.' });
    }
    const collections = getCollections();
    const repos = createRepositories(collections);
    const cred = await collections.p2pCredentials.findOne({ email: req.p2pUser.email });
    if (!cred) return res.status(404).json({ ok: false, message: 'User not found.' });
    if (!repos.verifyPassword(currentPassword, cred.passwordHash)) {
      return res.status(401).json({ ok: false, message: 'Current password is incorrect.' });
    }
    const newHash = repos.hashPassword(newPassword);
    await collections.p2pCredentials.updateOne(
      { email: req.p2pUser.email },
      { $set: { passwordHash: newHash, updatedAt: new Date() } }
    );
    return res.json({ ok: true, message: 'Password changed successfully.' });
  } catch (err) {
    return res.status(500).json({ ok: false, message: 'Server error.' });
  }
});

app.get('/api/p2p/me', async (req, res) => {
  const user = await getP2PUserFromRequest(req, res);

  if (!user) {
    return res.json({ loggedIn: false, user: null });
  }

  const kycProfile = await getP2PKycProfileByEmail(user.email);

  return res.json({
    loggedIn: true,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      role: tokenService.normalizeRole(user.role || 'USER'),
      createdAt: user.createdAt || null,
      avatar: user.avatar || '',
      emailVerified: true, // logged-in = email verified (registration requires OTP on email)
      kyc: kycProfile
    }
  });
});

// ── Deposit bonus status — one-time credit for a first deposit >= threshold ──
app.get('/api/rewards/deposit-bonus', requiresP2PUser, async (req, res) => {
  try {
    const cols = getCollections();
    const claim = await cols.depositBonusClaims.findOne({ userId: req.p2pUser.id });
    return res.json({
      thresholdUsdt: DEPOSIT_BONUS_THRESHOLD_USDT,
      bonusAmountUsdt: DEPOSIT_BONUS_AMOUNT_USDT,
      claimed: Boolean(claim),
      claimedAt: claim ? claim.createdAt : null
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while loading deposit bonus status.' });
  }
});

app.get('/api/p2p/kyc/status', requiresP2PUser, async (req, res) => {
  try {
    const kycProfile = await getP2PKycProfileByEmail(req.p2pUser.email);
    const userId = String(req.p2pUser?.id || '').trim();
    let address = { status: 'none', reason: null };
    let identity = null;
    try {
      if (repos && typeof repos.getP2PKycAddressMeta === 'function') {
        const meta = await repos.getP2PKycAddressMeta(userId);
        address = { status: meta.status, reason: meta.reason || null };
      }
      const request = repos && typeof repos.getP2PKycIdentity === 'function'
        ? await repos.getP2PKycIdentity(userId)
        : null;
      if (request && request.docType) {
        identity = {
          docType: request.docType,
          firstName: request.firstName || '',
          lastName: request.lastName || ''
        };
      }
    } catch (_) { /* extras are best-effort; core status still returned */ }
    const body = { kyc: kycProfile, address };
    if (identity) body.identity = identity;
    return res.json(body);
  } catch (error) {
    return res.status(500).json({ message: 'Server error while loading KYC status.' });
  }
});

// Temporary diagnostic — lets the submitting user (no admin needed) confirm what
// actually landed in their own KYC request record, e.g. whether the liveness
// video really made it to storage. Safe to remove once the video pipeline is
// confirmed working end-to-end; returns presence/size only, never raw content.
app.get('/api/p2p/kyc/debug', requiresP2PUser, async (req, res) => {
  try {
    const userId = String(req.p2pUser?.id || '').trim();
    const request = await repos.getP2PKycRequestByUserId(userId);
    if (!request) return res.json({ found: false });
    return res.json({
      found: true,
      requestId: request.requestId,
      status: request.status,
      createdAt: request.createdAt,
      hasAadhaarFront: !!request.aadhaarFrontImage,
      hasAadhaarBack: !!request.aadhaarBackImage,
      hasSelfie: !!request.selfieWithDocumentImage,
      hasLivenessVideo: !!request.livenessVideo,
      livenessVideoEncryptedLength: String(request.livenessVideo || '').length,
      fullName: request.fullName,
      dateOfBirth: request.dateOfBirth
    });
  } catch (error) {
    return res.status(500).json({ message: 'debug error', error: error.message });
  }
});

app.post('/api/p2p/kyc/submit', requiresP2PUser, async (req, res) => {
  const userId = String(req.p2pUser?.id || '').trim();
  const email = String(req.p2pUser?.email || '')
    .trim()
    .toLowerCase();

  if (!userId || !email) {
    return res.status(401).json({ message: 'Please login to continue.' });
  }

  if (
    !repos ||
    typeof repos.upsertP2PKycRequest !== 'function' ||
    typeof repos.updateP2PCredentialKyc !== 'function'
  ) {
    return res.status(503).json({ message: 'KYC service is unavailable right now.' });
  }

  const consentRaw = req.body?.consent;
  const consentGiven =
    consentRaw === true ||
    String(consentRaw || '')
      .trim()
      .toLowerCase() === 'true';
  if (!consentGiven) {
    return res.status(400).json({ message: 'Consent is required to continue KYC verification.' });
  }

  let aadhaarDigits = '';
  const KYC_MAX_VIDEO_BYTES = 15 * 1024 * 1024; // stored as one Mongo doc (<16MB limit)
  const KYC_ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];
  const EMPTY_MEDIA_FIELD = { dataUrl: '', mimeType: '', sizeBytes: 0, sha256: '' };
  // Parse + validate a data: URL from the request body. allowedTypes/maxBytes
  // enforce the same allowlist the strict KYC upload path already uses
  // (extractKycImageData, KYC_ALLOWED_IMAGE_TYPES/KYC_MAX_IMAGE_BYTES above) —
  // this path was missing that check, so a spoofed mimeType or oversized
  // payload went straight into storage and, on review, straight into the
  // admin's Content-Type header at the KYC image endpoint.
  function parseMediaField(raw, allowedTypes, maxBytes) {
    const s = String(raw || '').trim();
    if (!s || !s.startsWith('data:')) return EMPTY_MEDIA_FIELD;
    const mimeMatch = s.match(/^data:([^;]+);base64,/);
    const mimeType = mimeMatch ? mimeMatch[1].toLowerCase() : '';
    if (!allowedTypes.includes(mimeType)) return EMPTY_MEDIA_FIELD;
    const b64 = s.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length === 0 || buf.length > maxBytes) return EMPTY_MEDIA_FIELD;
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return { dataUrl: s, mimeType, sizeBytes: buf.length, sha256 };
  }
  const parseImageField = (raw) => parseMediaField(raw, KYC_ALLOWED_IMAGE_TYPES, KYC_MAX_IMAGE_BYTES);
  const aadhaarFrontImage       = parseImageField(req.body?.aadhaarFrontImage);
  const aadhaarBackImage        = parseImageField(req.body?.aadhaarBackImage);
  const selfieWithDocumentImage = parseImageField(req.body?.selfieImage);
  const livenessVideo           = parseMediaField(req.body?.livenessVideo, KYC_ALLOWED_VIDEO_TYPES, KYC_MAX_VIDEO_BYTES);
  try {
    aadhaarDigits = normalizeAadhaarNumber(req.body?.aadhaarNumber);
  } catch (error) {
    return res.status(400).json({ message: error.message || 'Invalid KYC submission payload.' });
  }

  try {
    const currentCredential = await repos.getP2PCredential(email);
    if (!currentCredential) {
      return res.status(400).json({ message: 'Please login again before submitting KYC documents.' });
    }
    const currentKyc = buildP2PKycProfileFromCredential(currentCredential || {});

    if (currentKyc.status === 'VERIFIED') {
      return res.json({
        message: 'KYC is already verified for this account.',
        kyc: currentKyc
      });
    }

    const requestId = createKycRequestId();
    const submittedAt = new Date();
    const faceMatch = await runKycFaceMatch({
      aadhaarFrontImage,
      selfieWithDocumentImage
    });

    // Always queue for manual admin review — admin must approve/reject
    let nextStatus = 'PENDING_REVIEW';
    let rejectionReason = '';

    // Encrypt and store images for admin review
    // Media goes to its own collection as compact binary (see lib/crypto-utils.js); the request
    // doc only keeps a '1' marker so it stays tiny and can never hit Mongo's 16MB document limit.
    const encAadhaarFront = aadhaarFrontImage.dataUrl ? '1' : '';
    const encAadhaarBack  = aadhaarBackImage.dataUrl  ? '1' : '';
    const encSelfie       = selfieWithDocumentImage.dataUrl ? '1' : '';
    const encLivenessVideo = livenessVideo.dataUrl ? '1' : '';
    await repos.saveP2PKycMedia(userId, requestId, {
      aadhaarFront: aadhaarFrontImage.dataUrl ? encryptMediaDataUrl(aadhaarFrontImage.dataUrl) : null,
      aadhaarBack: aadhaarBackImage.dataUrl ? encryptMediaDataUrl(aadhaarBackImage.dataUrl) : null,
      selfie: selfieWithDocumentImage.dataUrl ? encryptMediaDataUrl(selfieWithDocumentImage.dataUrl) : null,
      video: livenessVideo.dataUrl ? encryptMediaDataUrl(livenessVideo.dataUrl) : null
    });

    const firstName = String(req.body?.firstName || '').trim();
    const lastName  = String(req.body?.lastName  || '').trim();
    const dob       = String(req.body?.dateOfBirth || '').trim();

    await repos.upsertP2PKycRequest(userId, email, {
      requestId,
      status: nextStatus,
      firstName,
      lastName,
      fullName: [firstName, lastName].filter(Boolean).join(' ') || '',
      dateOfBirth: dob,
      aadhaarMasked: maskAadhaar(aadhaarDigits),
      aadhaarHash: hashSensitive(aadhaarDigits),
      aadhaarFrontImage: encAadhaarFront,
      aadhaarBackImage: encAadhaarBack,
      selfieWithDocumentImage: encSelfie,
      livenessVideo: encLivenessVideo,
      rejectionReason,
      faceMatch: {
        provider: faceMatch.provider,
        available: Boolean(faceMatch.available),
        passed: Boolean(faceMatch.passed),
        score: faceMatch.score,
        reason: String(faceMatch.reason || '').trim(),
        threshold: KYC_FACE_MATCH_THRESHOLD,
        aadhaarImageHash: aadhaarFrontImage.sha256,
        selfieImageHash: selfieWithDocumentImage.sha256,
        aadhaarImageSize: aadhaarFrontImage.sizeBytes,
        selfieImageSize: selfieWithDocumentImage.sizeBytes,
        checkedAt: submittedAt.toISOString()
      },
      createdAt: submittedAt
    });

    const updatedCredential = await repos.updateP2PCredentialKyc(email, {
      status: nextStatus,
      requestId,
      kycLevel: 'FULL',
      aadhaarLast4: aadhaarDigits.slice(-4),
      faceMatchScore: faceMatch.score,
      faceMatchProvider: faceMatch.provider,
      rejectionReason
    });

    const kycProfile = buildP2PKycProfileFromCredential(updatedCredential || {});
    if (auditLogService) {
      await auditLogService.safeLog({
        userId,
        action: 'kyc_submitted',
        ipAddress: getRequestIp(req),
        metadata: {
          requestId,
          status: nextStatus,
          faceMatchScore: faceMatch.score,
          faceMatchProvider: faceMatch.provider,
          faceMatchAvailable: Boolean(faceMatch.available)
        }
      });
    }

    // Notify admin via SSE
    broadcastAdminKycEvent({ type: 'kyc_submitted', userId, username: req.p2pUser.username, email: req.p2pUser.email, status: nextStatus, requestId, submittedAt: submittedAt.toISOString() });

    const statusMessageByState = {
      VERIFIED: 'KYC verified successfully! You can now trade on Bitcovex.',
      REJECTED: rejectionReason || 'KYC verification failed. Please re-submit with clearer photos.',
      PENDING_REVIEW: 'KYC submitted successfully. Our team will review your documents shortly.'
    };

    return res.status(202).json({
      message: statusMessageByState[nextStatus] || 'KYC submitted successfully.',
      kyc: kycProfile,
      faceMatch: {
        available: Boolean(faceMatch.available),
        passed: Boolean(faceMatch.passed),
        score: faceMatch.score,
        threshold: KYC_FACE_MATCH_THRESHOLD,
        provider: faceMatch.provider,
        reason: String(faceMatch.reason || '').trim()
      }
    });
  } catch (error) {
    console.error('[KYC submit error]', error?.message, error?.stack);
    return res.status(500).json({ message: 'Server error while submitting KYC verification.' });
  }
});

// ── Vantage-style identity KYC (additive; /api/p2p/kyc/submit is unchanged) ──
const KYC_IDENTITY_DOC_TYPES = ['DRIVERS', 'AADHAAR', 'PAN', 'VOTER', 'RESIDENCE_PERMIT', 'PASSPORT'];
const kycIdentityLimiter = createIpAttemptLimiter({ maxAttempts: 10, windowMs: 15 * 60 * 1000 });

function validateKycPersonName(raw, label, required) {
  const v = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!v) {
    if (required) throw new Error(`${label} is required.`);
    return '';
  }
  if (v.length > 80 || /[\u0000-\u001f<>]/.test(v)) throw new Error(`${label} is invalid.`);
  return v;
}

// Mobile number for KYC: "+<country code><number>" (8-15 digits). A bare 10-digit number is taken as Indian (+91).
function validateKycMobile(raw) {
  const v = String(raw || '').trim().replace(/[\s\-().]/g, '');
  if (!v) throw new Error('Mobile number is required.');
  let digits;
  if (v.startsWith('+')) {
    digits = v.slice(1);
  } else if (/^\d{10}$/.test(v)) {
    digits = '91' + v;
  } else {
    throw new Error('Enter your mobile number with country code, e.g. +919876543210.');
  }
  if (!/^[1-9]\d{7,14}$/.test(digits)) throw new Error('Mobile number is not valid.');
  return '+' + digits;
}

function validateKycDateOfBirth(raw) {
  const v = String(raw || '').trim();
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error('Date of birth must be in YYYY-MM-DD format.');
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new Error('Date of birth is not a valid date.');
  }
  const now = new Date();
  if (dt.getTime() >= Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) {
    throw new Error('Date of birth must be in the past.');
  }
  let age = now.getUTCFullYear() - y;
  if (now.getUTCMonth() + 1 < mo || (now.getUTCMonth() + 1 === mo && now.getUTCDate() < d)) age -= 1;
  if (age < 18) throw new Error('You must be at least 18 years old.');
  if (age > 120) throw new Error('Date of birth is not valid.');
  return v;
}

function validateKycIso2(raw, label) {
  const v = String(raw || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(v)) throw new Error(`${label} must be a 2-letter country code.`);
  return v;
}

app.post('/api/p2p/kyc/identity', requiresP2PUser, async (req, res) => {
  const userId = String(req.p2pUser?.id || '').trim();
  const email = String(req.p2pUser?.email || '').trim().toLowerCase();
  if (!userId || !email) return res.status(401).json({ message: 'Please login to continue.' });
  if (!repos || typeof repos.upsertP2PKycRequest !== 'function' || typeof repos.updateP2PCredentialKyc !== 'function') {
    return res.status(503).json({ message: 'KYC service is unavailable right now.' });
  }

  let details;
  let front;
  let back = null;
  try {
    const body = req.body || {};
    const docType = String(body.docType || '').trim().toUpperCase();
    if (!KYC_IDENTITY_DOC_TYPES.includes(docType)) throw new Error('Document type is not supported.');
    details = {
      firstName: validateKycPersonName(body.firstName, 'First name', true),
      middleName: validateKycPersonName(body.middleName, 'Middle name', false),
      lastName: validateKycPersonName(body.lastName, 'Last name', true),
      nationality: String(body.nationality || '').trim() ? validateKycIso2(body.nationality, 'Nationality') : '',
      dateOfBirth: validateKycDateOfBirth(body.dateOfBirth),
      mobileNumber: validateKycMobile(body.mobileNumber),
      docType,
      issuingCountry: String(body.issuingCountry || '').trim() ? validateKycIso2(body.issuingCountry, 'Issuing country') : ''
    };
    front = extractKycImageData(body.frontImage, 'Front document');
    if (docType !== 'PASSPORT') {
      back = extractKycImageData(body.backImage, 'Back document');
    } else if (String(body.backImage || '').trim()) {
      back = extractKycImageData(body.backImage, 'Back document');
    }
  } catch (error) {
    return res.status(400).json({ message: error.message || 'Invalid KYC submission payload.' });
  }

  // Rate-limit only well-formed submissions (they cost encryption + DB writes).
  const limit = kycIdentityLimiter(`kyc_identity:${userId}`);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    return res.status(429).json({ message: 'Too many attempts. Please try again later.' });
  }

  try {
    const currentCredential = await repos.getP2PCredential(email);
    if (!currentCredential) return res.status(400).json({ message: 'Please login again before submitting KYC documents.' });
    const currentKyc = buildP2PKycProfileFromCredential(currentCredential);
    if (currentKyc.status === 'VERIFIED') {
      return res.status(409).json({ message: 'KYC is already verified for this account.' });
    }
    if (currentKyc.status === 'PENDING_REVIEW') {
      return res.status(409).json({ message: 'Your KYC is already under review.' });
    }

    const requestId = createKycRequestId();
    const submittedAt = new Date();
    await repos.saveP2PKycMedia(userId, requestId, {
      aadhaarFront: encryptMediaDataUrl(front.dataUrl),
      aadhaarBack: back ? encryptMediaDataUrl(back.dataUrl) : null,
      selfie: null,
      video: null
    });
    await repos.upsertP2PKycRequest(userId, email, {
      requestId,
      status: 'PENDING_REVIEW',
      ...details,
      fullName: [details.firstName, details.middleName, details.lastName].filter(Boolean).join(' '),
      aadhaarFrontImage: '1',
      aadhaarBackImage: back ? '1' : '',
      selfieWithDocumentImage: '',
      livenessVideo: '',
      rejectionReason: '',
      createdAt: submittedAt
    });
    const updatedCredential = await repos.updateP2PCredentialKyc(email, {
      status: 'PENDING_REVIEW',
      requestId,
      kycLevel: 'FULL',
      rejectionReason: ''
    });
    // A previous admin decision on the profile would otherwise keep showing (e.g. REJECTED) after re-submit.
    try {
      await getCollections().adminUserProfiles.updateOne(
        { userId, kycStatus: { $exists: true } },
        { $set: { kycStatus: 'PENDING', kycRemarks: '', updatedAt: new Date() } }
      );
    } catch (_) { /* best-effort */ }

    if (auditLogService) {
      await auditLogService.safeLog({
        userId,
        action: 'kyc_identity_submitted',
        ipAddress: getRequestIp(req),
        metadata: { requestId, docType: details.docType, status: 'PENDING_REVIEW' }
      });
    }
    broadcastAdminKycEvent({ type: 'kyc_submitted', userId, username: req.p2pUser.username, email, status: 'PENDING_REVIEW', requestId, submittedAt: submittedAt.toISOString() });

    return res.status(201).json({
      message: 'KYC submitted successfully. Our team will review your documents shortly.',
      kyc: buildP2PKycProfileFromCredential(updatedCredential || {})
    });
  } catch (error) {
    console.error('[KYC identity error]', error?.message);
    return res.status(500).json({ message: 'Server error while submitting KYC verification.' });
  }
});

app.post('/api/p2p/kyc/address', requiresP2PUser, async (req, res) => {
  const userId = String(req.p2pUser?.id || '').trim();
  if (!userId) return res.status(401).json({ message: 'Please login to continue.' });
  if (!repos || typeof repos.saveP2PKycAddress !== 'function') {
    return res.status(503).json({ message: 'KYC service is unavailable right now.' });
  }
  let image;
  try {
    image = extractKycImageData(req.body?.image, 'Proof of address');
  } catch (error) {
    return res.status(400).json({ message: error.message || 'Invalid image.' });
  }
  const limit = kycIdentityLimiter(`kyc_address:${userId}`);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    return res.status(429).json({ message: 'Too many attempts. Please try again later.' });
  }
  try {
    const meta = await repos.getP2PKycAddressMeta(userId);
    if (meta.status === 'approved') return res.status(409).json({ message: 'address already verified' });
    await repos.saveP2PKycAddress(userId, encryptMediaDataUrl(image.dataUrl));
    if (auditLogService) {
      await auditLogService.safeLog({ userId, action: 'kyc_address_submitted', ipAddress: getRequestIp(req), metadata: {} });
    }
    broadcastAdminKycEvent({ type: 'kyc_submitted', userId, username: req.p2pUser.username, email: req.p2pUser.email, status: 'ADDRESS_PENDING', submittedAt: new Date().toISOString() });
    return res.json({ ok: true, address: { status: 'pending' } });
  } catch (error) {
    console.error('[KYC address error]', error?.message);
    return res.status(500).json({ message: 'Server error while submitting proof of address.' });
  }
});


if (ENABLE_DEV_TEST_ROUTES) {
  app.get('/api/security/protected-sample', requiresP2PUser, (req, res) => {
    return res.json({
      message: 'Protected route access granted.',
      user: {
        id: req.p2pUser.id,
        username: req.p2pUser.username,
        role: req.p2pUser.role
      }
    });
  });
}

app.get(
  '/api/security/object/:id',
  requiresP2PUser,
  validateRequest([validation.mongoObjectId('id', 'params', 'id')]),
  (req, res) => {
    return res.json({
      message: 'Valid ObjectId.',
      id: req.params.id
    });
  }
);

app.get('/api/p2p/wallet', requiresP2PUser, async (req, res) => {
  try {
    const ensured = await walletService.ensureWallet(req.p2pUser.id, {
      username: req.p2pUser.username
    });
    const depositConfig = await getUsdtDepositConfigForUser();
    const depositWallets = await getDepositWalletCatalogForUser();
    const assetBalances =
      ensured && ensured.assets && typeof ensured.assets === 'object'
        ? ensured.assets
        : {
            USDT: Number(ensured.availableBalance || ensured.balance || 0)
          };

    // Read security deposit from p2pCredentials
    let securityDeposit = 0;
    try {
      const cols = getCollections();
      const cred = await cols.p2pCredentials.findOne({ email: req.p2pUser.email });
      if (cred) {
        const depositLocked = Number(cred?.merchant?.depositLocked || 0);
        securityDeposit = Number.isFinite(depositLocked) ? depositLocked : 0;
      }
    } catch (_) {}

    return res.json({
      wallet: {
        ...ensured,
        securityDeposit,
        depositAddress: depositConfig.depositAddress,
        depositNetwork: depositConfig.activeNetwork?.network || depositConfig.defaultNetwork,
        depositNetworks: depositConfig.networks,
        assetBalances
      },
      depositConfig,
      depositWallets
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while loading wallet.' });
  }
});

// ── /api/wallet/balance — quick available balance for withdraw form ──
app.get('/api/wallet/balance', requiresP2PUser, async (req, res) => {
  try {
    const wallet = await walletService.ensureWallet(req.p2pUser.id, { username: req.p2pUser.username });
    return res.json({ balance: Number(wallet.availableBalance || wallet.balance || 0), currency: 'USDT' });
  } catch (_) {
    return res.json({ balance: 0, currency: 'USDT' });
  }
});

app.get('/api/wallet/summary', requiresP2PUser, async (req, res) => {
  try {
    const wallet = await walletService.ensureWallet(req.p2pUser.id, {
      username: req.p2pUser.username
    });
    const depositConfig = await getUsdtDepositConfigForUser();
    const depositWallets = await getDepositWalletCatalogForUser();
    const assetBalances =
      wallet && wallet.assets && typeof wallet.assets === 'object'
        ? wallet.assets
        : {
            USDT: Number(wallet.availableBalance || wallet.balance || 0)
          };

    return res.json({
      summary: {
        total_balance: Number(wallet.availableBalance || wallet.balance || 0),
        available_balance: Number(wallet.availableBalance || wallet.balance || 0),
        locked_balance: Number(wallet.lockedBalance || wallet.p2pLocked || 0),
        spot_balance: Number(wallet.availableBalance || wallet.balance || 0),
        funding_balance: Number(wallet.lockedBalance || wallet.p2pLocked || 0),
        asset_balances: assetBalances,
        deposit_address: depositConfig.depositAddress,
        deposit_network: depositConfig.activeNetwork?.network || depositConfig.defaultNetwork,
        deposit_networks: depositConfig.networks
      },
      wallet: {
        ...wallet,
        depositAddress: depositConfig.depositAddress,
        depositNetwork: depositConfig.activeNetwork?.network || depositConfig.defaultNetwork,
        depositNetworks: depositConfig.networks,
        assetBalances
      },
      depositConfig,
      depositWallets
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while loading wallet summary.' });
  }
});

// Spot <-> Funding transfer is switched off. "Funding" would be the same locked balance that holds
// P2P escrow, merchant deposits and pending withdrawals, so moving it back to Spot must never be
// allowed without checking what that balance is committed to.
app.post('/api/wallet/transfer', requiresP2PUser, (req, res) => {
  return res.status(503).json({ success: false, message: 'Wallet transfer is not available right now.' });
});

const WALLET_CONVERT_COINS = new Set(['USDT', 'BTC', 'ETH', 'BNB', 'XRP']);

// Binance's market-data host: the same API as api.binance.com, which refuses the US region the server runs in.
const BINANCE_REST_HOST = String(process.env.BINANCE_REST_HOST || 'data-api.binance.vision').trim();
// A pair that has stopped trading keeps answering with its last price; one this old is not a market price.
const LIVE_PRICE_MAX_AGE_MS = 10 * 60 * 1000;

// The price balances are exchanged at (convert and spot orders): live from the market, or 0.
// Never a built-in or made-up figure — createFallbackTickerSnapshot() is for display only.
async function getLiveUsdtPrice(symbol) {
  try {
    const response = await fetch(
      `https://${BINANCE_REST_HOST}/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbol)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    const ticker = await response.json();
    const price = Number(ticker?.lastPrice);
    const fresh = Date.now() - Number(ticker?.closeTime) < LIVE_PRICE_MAX_AGE_MS;
    return response.ok && ticker?.symbol === symbol && fresh && Number.isFinite(price) && price > 0 ? price : 0;
  } catch (_) {
    return 0;
  }
}

async function getConvertUsdtPrice(coinSymbol) {
  return coinSymbol === 'USDT' ? 1 : getLiveUsdtPrice(`${coinSymbol}USDT`);
}

// Instant coin swap within the spot wallet, priced off the same live market
// price as /api/trade/orders. Only USDT + the 5 coins the Convert
// screen's coin picker supports are allowed (CV_COINS in wallet.html).
app.post('/api/wallet/convert', requiresP2PUser, async (req, res) => {
  try {
    const from = String(req.body?.from_currency || '').trim().toUpperCase();
    const to = String(req.body?.to_currency || '').trim().toUpperCase();
    const amount = Number(req.body?.amount);

    if (!WALLET_CONVERT_COINS.has(from) || !WALLET_CONVERT_COINS.has(to) || from === to) {
      return res.status(400).json({ success: false, message: 'Invalid conversion pair.' });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid amount.' });
    }

    const userId = req.p2pUser.id;
    const { wallets } = getCollections();
    const wallet = await wallets.findOne({ userId });
    const fromBal =
      from === 'USDT'
        ? Number(wallet?.availableBalance ?? wallet?.balance ?? 0)
        : Number(wallet?.spotHoldings?.[from] ?? 0);
    if (fromBal < amount) {
      return res.status(400).json({ success: false, message: `Insufficient ${from} balance. Available: ${fromBal.toFixed(8)} ${from}.` });
    }

    const [fromPrice, toPrice] = await Promise.all([getConvertUsdtPrice(from), getConvertUsdtPrice(to)]);
    if (!fromPrice || !toPrice) {
      return res.status(503).json({ success: false, message: 'Unable to get market price right now.' });
    }
    const usdtValue = amount * fromPrice;
    const toQty = Number((usdtValue / toPrice).toFixed(8));

    const inc = {};
    if (from === 'USDT') {
      inc.availableBalance = -amount;
      inc.balance = -amount;
    } else {
      inc[`spotHoldings.${from}`] = -amount;
    }
    if (to === 'USDT') {
      inc.availableBalance = (inc.availableBalance || 0) + toQty;
      inc.balance = (inc.balance || 0) + toQty;
    } else {
      inc[`spotHoldings.${to}`] = toQty;
    }

    const filter = { userId };
    if (from === 'USDT') {
      filter.$or = [{ availableBalance: { $gte: amount } }, { balance: { $gte: amount } }];
    } else {
      filter[`spotHoldings.${from}`] = { $gte: amount };
    }

    const now = Date.now();
    const updated = await wallets.findOneAndUpdate(
      filter,
      { $inc: inc, $set: { updatedAt: now } },
      { returnDocument: 'after' }
    );
    if (!updated?.value && !updated) {
      return res.status(400).json({ success: false, message: `Insufficient ${from} balance or concurrent update. Please try again.` });
    }

    return res.json({
      success: true,
      message: `Converted ${amount} ${from} to ${toQty} ${to}.`,
      from,
      to,
      amount,
      received: toQty,
      rate: fromPrice / toPrice
    });
  } catch (error) {
    console.error('[wallet-convert]', error);
    return res.status(500).json({ success: false, message: 'Server error while processing conversion.' });
  }
});

app.get('/api/deposits/active', requiresP2PUser, async (req, res) => {
  if (!adminStore || typeof adminStore.getPendingDepositByUser !== 'function') {
    return res.status(503).json({ message: 'Deposit service is not available right now.' });
  }

  try {
    const pending = await adminStore.getPendingDepositByUser(req.p2pUser.id);
    return res.json({
      hasActiveDeposit: Boolean(pending),
      deposit: pending || null
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while loading active deposit session.' });
  }
});

app.get('/api/deposits/wallets', requiresP2PUser, async (req, res) => {
  try {
    const coins = await getDepositWalletCatalogForUser();
    return res.json({
      total: coins.length,
      coins
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while loading deposit wallets.' });
  }
});

app.get('/api/deposits', requiresP2PUser, async (req, res) => {
  if (!adminStore || typeof adminStore.listUserDeposits !== 'function') {
    return res.status(503).json({ message: 'Deposit service is not available right now.' });
  }

  const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit || 20), 10) || 20));
  try {
    const deposits = await adminStore.listUserDeposits(req.p2pUser.id, { limit });
    return res.json({
      total: deposits.length,
      deposits
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching deposits.' });
  }
});

app.post(
  '/api/deposits',
  requiresP2PUser,
  validateRequest([
    validation.required('coin'),
    validation.required('network'),
    validation.required('address'),
    validation.required('amount'),
    validation.amount('amount')
  ]),
  async (req, res) => {
    if (!adminStore || typeof adminStore.createDepositRequest !== 'function') {
      return res.status(503).json({ message: 'Deposit service is not available right now.' });
    }

    // the website's older deposit form sends the page title ("Deposit USDT") as the coin
    const coin = String(req.body.coin || '').trim().toUpperCase().replace(/^DEPOSIT\s+/, '');
    const network = String(req.body.network || req.body.chain || '').trim().toUpperCase();
    const amount = Number(req.body.amount);
    const address = String(req.body.address || '').trim();
    const txHash = String(req.body.txHash || req.body.txid || '').trim();
    const proofUrl = String(
      req.body.proofUrl || req.body.depositProof || req.body.proofFileUrl || req.body.screenshotUrl || ''
    ).trim();
    const requestIp = getRequestIp(req);

    if (coin === 'USDT') {
      const depositOnly = Object.prototype.hasOwnProperty.call(USDT_DEPOSIT_ONLY_NETWORKS, network);
      const normalizedNetwork = depositOnly ? network : normalizeUsdtNetwork(network);
      const valid = depositOnly
        ? USDT_DEPOSIT_ONLY_NETWORKS[network].test(address)
        : isValidAddressForNetwork(address, normalizedNetwork);
      if (!valid) {
        return res.status(400).json({
          message: `Invalid ${normalizedNetwork} deposit address format.`
        });
      }
    }

    try {
      const deposit = await adminStore.createDepositRequest({
        userId: req.p2pUser.id,
        email: req.p2pUser.email,
        username: req.p2pUser.username,
        coin,
        network,
        address,
        amount,
        txHash,
        proofUrl,
        metadata: {
          source: 'api.deposits',
          ipAddress: requestIp,
          userAgent: String(req.headers['user-agent'] || '').trim()
        }
      });

      if (auditLogService) {
        await auditLogService.safeLog({
          userId: req.p2pUser.id,
          action: 'deposit_request_created',
          ipAddress: requestIp,
          metadata: {
            depositId: deposit.id,
            coin: deposit.coin,
            network: deposit.network,
            amount: deposit.amount
          }
        });
      }

      // Notify admin via SSE
      broadcastAdminDepositEvent({ type: 'new_deposit', depositId: deposit.id, userId: req.p2pUser.id, username: req.p2pUser.username, email: req.p2pUser.email, amount: deposit.amount, coin: deposit.coin || coin, network: deposit.network || network, createdAt: new Date().toISOString() });

      return res.status(201).json({
        message: 'Deposit request created. Awaiting admin confirmation.',
        deposit
      });
    } catch (error) {
      if (auditLogService) {
        await auditLogService.safeLog({
          userId: req.p2pUser.id,
          action: 'deposit_request_failed',
          ipAddress: requestIp,
          metadata: {
            coin,
            network,
            amount,
            address,
            errorCode: String(error.code || 'DEPOSIT_REQUEST_ERROR'),
            errorMessage: String(error.message || 'Deposit request failed')
          }
        });
      }

      const message = String(error?.message || 'Server error while creating deposit request.');
      if (message.toLowerCase().includes('active deposit request')) {
        return res.status(409).json({ message });
      }
      if (message.toLowerCase().includes('unsupported')) {
        return res.status(400).json({ message });
      }
      return res.status(500).json({ message });
    }
  }
);

const WITHDRAWAL_OTP_PURPOSE = 'withdrawal';
const WITHDRAWAL_OTP_TTL_MS = Math.max(
  60 * 1000,
  Number.parseInt(String(process.env.WITHDRAWAL_OTP_TTL_MS || '600000'), 10) || 600000
);
const _withdrawalOtpSendState = new Map(); // userId -> resettable-at ms, simple per-user throttle

function createWithdrawalOtpCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

async function verifyWithdrawalOtp(contact, code) {
  const otpState = await repos.getSignupOtp(contact, { purpose: WITHDRAWAL_OTP_PURPOSE });
  if (!otpState) {
    return { ok: false, message: 'Verification code expired. Please request a new code.' };
  }
  const expiresAtMs = new Date(otpState.expiresAt).getTime();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs < Date.now()) {
    await repos.deleteSignupOtp(contact, { purpose: WITHDRAWAL_OTP_PURPOSE });
    return { ok: false, message: 'Verification code expired. Please request a new code.' };
  }
  if (String(otpState.code || '').trim() !== String(code || '').trim()) {
    const attempts = Number(otpState.attempts || 0) + 1;
    if (attempts >= 5) {
      await repos.deleteSignupOtp(contact, { purpose: WITHDRAWAL_OTP_PURPOSE });
      return { ok: false, message: 'Too many failed attempts. Request a new code.' };
    }
    await repos.upsertSignupOtp(contact, { ...otpState, attempts, expiresAt: expiresAtMs }, { purpose: WITHDRAWAL_OTP_PURPOSE });
    return { ok: false, message: 'Invalid verification code.' };
  }
  await repos.deleteSignupOtp(contact, { purpose: WITHDRAWAL_OTP_PURPOSE });
  return { ok: true };
}

app.post('/api/withdrawals/send-otp', requiresP2PUser, async (req, res) => {
  const email = String(req.p2pUser.email || '').trim().toLowerCase();
  if (!email) {
    return res.status(400).json({ message: 'No email on file for this account.' });
  }
  const now = Date.now();
  const nextAllowedAt = _withdrawalOtpSendState.get(req.p2pUser.id) || 0;
  if (now < nextAllowedAt) {
    return res.status(429).json({
      message: 'Please wait before requesting another code.',
      retryAfterSeconds: Math.ceil((nextAllowedAt - now) / 1000)
    });
  }
  try {
    const code = createWithdrawalOtpCode();
    const expiresAt = now + WITHDRAWAL_OTP_TTL_MS;
    await repos.upsertSignupOtp(email, { code, type: 'email', attempts: 0, expiresAt }, { purpose: WITHDRAWAL_OTP_PURPOSE });
    _withdrawalOtpSendState.set(req.p2pUser.id, now + 60 * 1000);

    const expiresInMinutes = Math.max(1, Math.floor(WITHDRAWAL_OTP_TTL_MS / (60 * 1000)));
    let delivered = false;
    if (authEmailService && typeof authEmailService.sendWithdrawalOtpEmail === 'function') {
      try {
        const result = await authEmailService.sendWithdrawalOtpEmail(email, code, { expiresInMinutes });
        delivered = !!(result && result.delivered);
      } catch (_) {}
    }
    if (!delivered) {
      await repos.deleteSignupOtp(email, { purpose: WITHDRAWAL_OTP_PURPOSE });
      _withdrawalOtpSendState.delete(req.p2pUser.id);
      return res.status(503).json({ message: 'Unable to send email OTP right now. Please try again shortly.' });
    }
    return res.json({
      message: 'Verification code sent to your email.',
      expiresInSeconds: Math.floor(WITHDRAWAL_OTP_TTL_MS / 1000)
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while sending verification code.' });
  }
});

// What a USDT withdrawal costs on each network that normalizeUsdtNetwork() can return.
const WITHDRAWAL_NETWORK_FEES = Object.freeze({ TRC20: 1, BEP20: 0, ERC20: 2 });

app.post(
  '/api/withdrawals',
  requiresP2PUser,
  validateRequest([
    validation.required('amount'),
    validation.amount('amount'),
    validation.required('currency'),
    validation.required('address')
  ]),
  async (req, res) => {
    const amount = Number(req.body.amount);
    const currency = String(req.body.currency || 'USDT')
      .trim()
      .toUpperCase();
    const address = String(req.body.address || '').trim();
    const requestedNetwork = String(req.body.network || req.body.chain || req.body.blockchain || '').trim();
    const network = normalizeUsdtNetwork(requestedNetwork || 'TRC20');
    const requestIp = getRequestIp(req);
    // The server alone decides the fee; a `fee` sent by the client is ignored.
    const fee = WITHDRAWAL_NETWORK_FEES[network];

    // A withdrawal is paid out of the wallet's single USDT balance, so no other coin can be asked for.
    if (currency !== 'USDT') {
      return res.status(400).json({
        message: 'Only USDT withdrawals are available right now.'
      });
    }

    if (!isValidAddressForNetwork(address, network)) {
      return res.status(400).json({
        message: `Invalid ${network} withdrawal address format.`
      });
    }

    if (!(amount > fee)) {
      return res.status(400).json({
        message: `Withdrawal amount must be more than the ${fee} USDT network fee.`
      });
    }

    // Email-OTP step intentionally not required for withdrawals (removed on
    // request). /api/withdrawals/send-otp + verifyWithdrawalOtp() remain in
    // place, unused, so it can be switched back on by restoring the check here.

    try {
      const wdProfile = await getCollections().adminUserProfiles.findOne({ userId: req.p2pUser.id });
      if (wdProfile?.withdrawalBanned === true) {
        return res.status(403).json({
          success: false,
          message: 'You are restricted from making withdrawals. Contact support if you believe this is a mistake.',
          code: 'WITHDRAWAL_BANNED'
        });
      }

      // Block withdrawal if user has an active or disputed order
      const activeOrders = await repos.listMyActiveOrders(req.p2pUser.id);
      const blockingOrder = activeOrders.find(o => ['CREATED', 'PENDING', 'PAYMENT_SENT', 'PAID', 'DISPUTED'].includes(o.status));
      if (blockingOrder) {
        const msg = blockingOrder.status === 'DISPUTED'
          ? 'Withdrawal blocked: you have an ongoing dispute. Resolve it first.'
          : 'Withdrawal blocked: complete or cancel your active order first.';
        return res.status(409).json({ message: msg });
      }

      const withdrawal = await walletService.createWithdrawalRequest(req.p2pUser.id, {
        username: req.p2pUser.username,
        email: req.p2pUser.email || '',
        amount,
        currency,
        address,
        metadata: {
          source: 'api_withdrawals',
          network,
          fee,
          ipAddress: requestIp,
          userAgent: String(req.headers['user-agent'] || '').trim()
        }
      });

      if (adminStore && typeof adminStore.createWithdrawalRequest === 'function') {
        try {
          await adminStore.createWithdrawalRequest({
            requestId: withdrawal.requestId || withdrawal.id,
            userId: req.p2pUser.id,
            username: req.p2pUser.username || req.p2pUser.email || 'User',
            amount: withdrawal.amount,
            currency: withdrawal.currency || currency,
            coin: withdrawal.currency || currency,
            network: withdrawal.metadata?.network || network,
            address: withdrawal.address || address,
            source: 'assets_withdrawal',
            createdAt: withdrawal.createdAt
          });
        } catch (_adminErr) {
          // Admin store sync is non-critical — withdrawal already saved; sync will catch up on next admin view
        }
      }

      // Notify admin via SSE
      broadcastAdminWithdrawalEvent({
        type: 'new_withdrawal',
        requestId: withdrawal.requestId || withdrawal.id,
        userId: req.p2pUser.id,
        username: req.p2pUser.username || req.p2pUser.email || 'User',
        amount: withdrawal.amount,
        currency: withdrawal.currency,
        network: withdrawal.network,
        address: withdrawal.address,
        createdAt: new Date()
      });

      if (auditLogService) {
        await auditLogService.safeLog({
          userId: req.p2pUser.id,
          action: 'withdrawal_request_created',
          ipAddress: requestIp,
          metadata: {
            requestId: withdrawal.requestId,
            amount: withdrawal.amount,
            currency: withdrawal.currency,
            network
          }
        });
      }

      return res.status(201).json({
        message: 'Withdrawal request created.',
        withdrawal
      });
    } catch (error) {
      if (auditLogService) {
        await auditLogService.safeLog({
          userId: req.p2pUser.id,
          action: 'withdrawal_request_failed',
          ipAddress: requestIp,
          metadata: {
            amount,
            currency,
            network,
            address,
            errorCode: String(error.code || 'WITHDRAWAL_ERROR'),
            errorMessage: String(error.message || 'Withdrawal request failed')
          }
        });
      }
      if (error.status) {
        return res.status(error.status).json({ message: error.message });
      }
      // MongoDB duplicate key — another pending withdrawal exists
      if (error.code === 11000 || (error.message && error.message.includes('E11000'))) {
        return res.status(409).json({ message: 'You already have a pending withdrawal. Please wait for it to be processed.' });
      }
      return res.status(500).json({ message: 'Server error while creating withdrawal request.', _debug: String(error.message || error.code || error) });
    }
  }
);

app.get('/api/withdrawals', requiresP2PUser, async (req, res) => {
  const limit = Number.parseInt(req.query.limit, 10) || 25;
  try {
    const withdrawals = await walletService.listWithdrawalRequests(req.p2pUser.id, { limit });
    return res.json({
      total: withdrawals.length,
      withdrawals
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching withdrawals.' });
  }
});

app.post('/api/withdrawals/:requestId/cancel', requiresP2PUser, async (req, res) => {
  const requestId = String(req.params.requestId || '').trim();
  if (!requestId) {
    return res.status(400).json({ message: 'Withdrawal request id is required.' });
  }

  const requestIp = getRequestIp(req);
  try {
    const withdrawal = await walletService.processWithdrawalRequest(requestId, 'rejected', {
      userId: req.p2pUser.id,
      username: req.p2pUser.username,
      reason: 'User cancelled withdrawal request',
      isAdmin: false
    });

    if (auditLogService) {
      await auditLogService.safeLog({
        userId: req.p2pUser.id,
        action: 'withdrawal_request_cancelled',
        ipAddress: requestIp,
        metadata: {
          requestId,
          status: withdrawal.status
        }
      });
    }

    return res.json({
      message: 'Withdrawal request cancelled.',
      withdrawal
    });
  } catch (error) {
    if (auditLogService) {
      await auditLogService.safeLog({
        userId: req.p2pUser.id,
        action: 'withdrawal_request_cancel_failed',
        ipAddress: requestIp,
        metadata: {
          requestId,
          errorCode: String(error.code || 'WITHDRAWAL_CANCEL_ERROR'),
          errorMessage: String(error.message || 'Withdrawal cancellation failed')
        }
      });
    }
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    return res.status(500).json({ message: 'Server error while cancelling withdrawal request.' });
  }
});

// Binance ticker proxy — used by app.js to avoid CORS issues
app.get('/api/v3/ticker/24hr', async (req, res) => {
  try {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const upstream = await fetch(`https://${BINANCE_REST_HOST}/api/v3/ticker/24hr${qs}`);
    const data = await upstream.json();
    res.set('Cache-Control', 'public, max-age=10');
    res.json(data);
  } catch (e) {
    res.status(502).json({ code: -1, msg: 'upstream error' });
  }
});

app.get('/api/p2p/exchange-ticker', async (req, res) => {
  const requestedSymbols = String(req.query.symbols || '')
    .split(',')
    .map((item) => item.trim().toUpperCase())
    .filter((item) => /^[A-Z0-9]{5,12}$/.test(item))
    .slice(0, 10);
  const symbols = requestedSymbols.length > 0 ? requestedSymbols : DEFAULT_TICKER_SYMBOLS;
  const encodedSymbols = encodeURIComponent(JSON.stringify(symbols));

  try {
    const response = await fetch(
      `https://${BINANCE_REST_HOST}/api/v3/ticker/24hr?symbols=${encodedSymbols}`
    );
    const data = await response.json();

    if (!response.ok || !Array.isArray(data)) {
      throw new Error('Exchange API unavailable');
    }

    const ticker = data.map((item) => ({
      symbol: item.symbol,
      lastPrice: Number(item.lastPrice),
      change24h: Number(item.priceChangePercent),
      quoteVolume: Number(item.quoteVolume)
    }));

    return res.json({
      source: 'binance',
      updatedAt: new Date().toISOString(),
      ticker
    });
  } catch (error) {
    return res.json({
      source: 'fallback',
      updatedAt: new Date().toISOString(),
      ticker: createFallbackTickerSnapshot(symbols)
    });
  }
});

// API v1 ticker endpoint - used by frontend market pages
app.get('/api/v1/market/stock', async (req, res) => {
  const symbol = String(req.query.symbol || 'NVDA').toUpperCase().replace(/[^A-Z.]/g, '').slice(0, 10);
  try {
    const response = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } }
    );
    const data = await response.json();
    const meta = data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta;
    if (!response.ok || !meta || typeof meta.regularMarketPrice !== 'number') {
      throw new Error('Stock API unavailable');
    }
    const lastPrice = meta.regularMarketPrice;
    const prevClose = meta.previousClose || meta.chartPreviousClose || lastPrice;
    const change24h = prevClose ? ((lastPrice - prevClose) / prevClose) * 100 : 0;
    return res.json({ source: 'yahoo', symbol, lastPrice, change24h, updatedAt: new Date().toISOString() });
  } catch (error) {
    return res.json({ source: 'fallback', symbol, lastPrice: null, change24h: null, updatedAt: new Date().toISOString() });
  }
});

app.get('/api/v1/market/tickers', async (req, res) => {
  const requestedSymbols = String(req.query.symbols || '')
    .split(',')
    .map((item) => item.trim().toUpperCase())
    .filter((item) => /^[A-Z0-9]{5,12}$/.test(item))
    .slice(0, 10);
  const symbols = requestedSymbols.length > 0 ? requestedSymbols : DEFAULT_TICKER_SYMBOLS;
  const encodedSymbols = encodeURIComponent(JSON.stringify(symbols));

  try {
    const response = await fetch(
      `https://${BINANCE_REST_HOST}/api/v3/ticker/24hr?symbols=${encodedSymbols}`
    );
    const data = await response.json();

    if (!response.ok || !Array.isArray(data)) {
      throw new Error('Exchange API unavailable');
    }

    const ticker = data.map((item) => ({
      symbol: item.symbol,
      lastPrice: Number(item.lastPrice),
      change24h: Number(item.priceChangePercent),
      quoteVolume: Number(item.quoteVolume)
    }));

    return res.json({
      source: 'binance',
      updatedAt: new Date().toISOString(),
      ticker
    });
  } catch (error) {
    return res.json({
      source: 'fallback',
      updatedAt: new Date().toISOString(),
      ticker: createFallbackTickerSnapshot(symbols)
    });
  }
});

app.get('/api/proxy/futures-tickers', async (req, res) => {
  try {
    const data = await fetch('https://fapi.binance.com/fapi/v1/ticker/24hr').then(r => r.json());
    res.json(Array.isArray(data) ? data : []);
  } catch(e) {
    res.json([]);
  }
});

app.get('/api/p2p/market-depth', async (req, res) => {
  const symbol = normalizeMarketSymbol(req.query.symbol);

  try {
    const [tickerRes, depthRes, tradesRes] = await Promise.all([
      fetch(`https://${BINANCE_REST_HOST}/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbol)}`),
      fetch(`https://${BINANCE_REST_HOST}/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=12`),
      fetch(`https://${BINANCE_REST_HOST}/api/v3/trades?symbol=${encodeURIComponent(symbol)}&limit=18`)
    ]);

    const [tickerRaw, depthRaw, tradesRaw] = await Promise.all([tickerRes.json(), depthRes.json(), tradesRes.json()]);

    if (!tickerRes.ok || !depthRes.ok || !tradesRes.ok || !Array.isArray(depthRaw.bids) || !Array.isArray(depthRaw.asks)) {
      throw new Error('Binance market depth unavailable');
    }

    const bids = depthRaw.bids.slice(0, 10).map(([price, quantity]) => {
      const numericPrice = Number(price);
      const numericQuantity = Number(quantity);
      return {
        price: numericPrice,
        quantity: numericQuantity,
        total: Number((numericPrice * numericQuantity).toFixed(2))
      };
    });

    const asks = depthRaw.asks.slice(0, 10).map(([price, quantity]) => {
      const numericPrice = Number(price);
      const numericQuantity = Number(quantity);
      return {
        price: numericPrice,
        quantity: numericQuantity,
        total: Number((numericPrice * numericQuantity).toFixed(2))
      };
    });

    const trades = Array.isArray(tradesRaw)
      ? tradesRaw.slice(0, 18).map((trade) => ({
          id: trade.id,
          price: Number(trade.price),
          quantity: Number(trade.qty),
          side: trade.isBuyerMaker ? 'sell' : 'buy',
          time: Number(trade.time)
        }))
      : [];

    return res.json({
      source: 'binance',
      symbol,
      updatedAt: new Date().toISOString(),
      ticker: {
        lastPrice: Number(tickerRaw.lastPrice || 0),
        change24h: Number(tickerRaw.priceChangePercent || 0),
        high24h: Number(tickerRaw.highPrice || 0),
        low24h: Number(tickerRaw.lowPrice || 0),
        volume24h: Number(tickerRaw.volume || 0)
      },
      orderBook: { bids, asks },
      trades
    });
  } catch (error) {
    return res.json(createFallbackOrderBook(symbol));
  }
});

app.get('/api/p2p/klines', async (req, res) => {
  const symbol = normalizeMarketSymbol(req.query.symbol);
  const interval = normalizeKlineInterval(req.query.interval);
  const limit = normalizeKlineLimit(req.query.limit);

  try {
    const response = await fetch(
      `https://${BINANCE_REST_HOST}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`
    );
    const raw = await response.json();
    if (!response.ok || !Array.isArray(raw)) {
      throw new Error('Binance kline API unavailable');
    }

    const klines = raw
      .map((entry) => ({
        openTime: Number(entry[0]),
        closeTime: Number(entry[6]),
        open: Number(entry[1]),
        high: Number(entry[2]),
        low: Number(entry[3]),
        close: Number(entry[4]),
        volume: Number(entry[5])
      }))
      .filter(
        (item) =>
          Number.isFinite(item.openTime) &&
          Number.isFinite(item.closeTime) &&
          Number.isFinite(item.open) &&
          Number.isFinite(item.high) &&
          Number.isFinite(item.low) &&
          Number.isFinite(item.close) &&
          Number.isFinite(item.volume)
      );

    if (!klines.length) {
      throw new Error('No klines returned');
    }

    return res.json({
      source: 'binance',
      symbol,
      interval,
      klines
    });
  } catch (error) {
    return res.json(createFallbackKlines(symbol, interval, limit));
  }
});

app.post('/api/trade/orders', requiresP2PUser, async (req, res) => {
  const symbol = normalizeMarketSymbol(req.body.symbol);
  const market = String(req.body.market || 'spot').trim().toLowerCase();
  const side = normalizeTradeSide(req.body.side);
  const amountUsdt = normalizeTradeAmount(req.body.amountUsdt);

  if (!['spot', 'perp'].includes(market)) {
    return res.status(400).json({ message: 'Market must be spot or perp.' });
  }
  if (!Number.isFinite(amountUsdt) || amountUsdt < 10 || amountUsdt > 1000000) {
    return res.status(400).json({ message: 'Amount must be between 10 and 1,000,000 USDT.' });
  }

  // the order is settled in USDT, so only a price quoted in USDT will do
  if (!symbol.endsWith('USDT')) {
    return res.status(400).json({ message: 'Only USDT pairs can be traded.' });
  }

  const referencePrice = await getLiveUsdtPrice(symbol);
  if (!referencePrice) {
    return res.status(503).json({ message: 'Unable to get market price right now.' });
  }
  const priceSource = 'binance';

  const estimatedQty = Number((amountUsdt / referencePrice).toFixed(8));
  const coinSymbol = symbol.replace(/USDT$/, '').replace(/PERP$/, '').toUpperCase();
  const userId = req.p2pUser.id;

  try {
    const { wallets } = getCollections();
    const wallet = await wallets.findOne({ userId });
    const now = Date.now();

    if (side === 'buy') {
      // Check USDT balance
      const usdtBal = Number(wallet?.availableBalance ?? wallet?.balance ?? 0);
      if (usdtBal < amountUsdt) {
        return res.status(400).json({ message: `Insufficient USDT balance. Available: ${usdtBal.toFixed(2)} USDT, required: ${amountUsdt.toFixed(2)} USDT.` });
      }
      // Deduct USDT, credit coin
      const result = await wallets.findOneAndUpdate(
        { userId, $or: [{ availableBalance: { $gte: amountUsdt } }, { balance: { $gte: amountUsdt } }] },
        {
          $inc: { availableBalance: -amountUsdt, balance: -amountUsdt, [`spotHoldings.${coinSymbol}`]: estimatedQty },
          $set: { updatedAt: now }
        },
        { returnDocument: 'after', upsert: false }
      );
      if (!result?.value && !result) {
        return res.status(400).json({ message: 'Insufficient balance or concurrent update conflict. Please try again.' });
      }
    } else {
      // SELL: Check coin balance
      const coinBal = Number(wallet?.spotHoldings?.[coinSymbol] ?? 0);
      if (coinBal < estimatedQty) {
        return res.status(400).json({ message: `Insufficient ${coinSymbol} balance. Available: ${coinBal.toFixed(8)} ${coinSymbol}, required: ${estimatedQty.toFixed(8)} ${coinSymbol}.` });
      }
      // Deduct coin, credit USDT
      const result = await wallets.findOneAndUpdate(
        { userId, [`spotHoldings.${coinSymbol}`]: { $gte: estimatedQty } },
        {
          $inc: { availableBalance: amountUsdt, balance: amountUsdt, [`spotHoldings.${coinSymbol}`]: -estimatedQty },
          $set: { updatedAt: now }
        },
        { returnDocument: 'after', upsert: false }
      );
      if (!result?.value && !result) {
        return res.status(400).json({ message: `Insufficient ${coinSymbol} balance. Please try again.` });
      }
    }

    // Fetch updated wallet for response
    const updatedWallet = await wallets.findOne({ userId });
    const newUsdtBal = Number(updatedWallet?.availableBalance ?? updatedWallet?.balance ?? 0);
    const newCoinBal = Number(updatedWallet?.spotHoldings?.[coinSymbol] ?? 0);

    const order = {
      id: `trd_${now}_${Math.floor(Math.random() * 10000)}`,
      userId,
      symbol,
      market,
      side,
      amountUsdt,
      referencePrice: Number(referencePrice.toFixed(6)),
      estimatedQty,
      coinSymbol,
      status: 'FILLED',
      source: priceSource,
      createdAt: now
    };

    const savedOrder = await repos.createTradeOrder(order);
    return res.status(201).json({
      message: `${side.toUpperCase()} order executed successfully.`,
      order: savedOrder,
      balance: { usdt: newUsdtBal, [coinSymbol]: newCoinBal }
    });
  } catch (error) {
    console.error('[spot-trade]', error);
    return res.status(500).json({ message: 'Server error while executing trade.' });
  }
});

app.get('/api/trade/orders', requiresP2PUser, async (req, res) => {
  try {
    const userId = req.p2pUser.id;
    const limit = Math.min(Number(req.query.limit) || 30, 100);
    const { wallets } = getCollections();
    const [orders, wallet] = await Promise.all([
      repos.getUserTradeOrders(userId, limit),
      wallets.findOne({ userId })
    ]);
    const holdings = wallet?.spotHoldings || {};
    return res.json({ total: orders.length, orders, holdings });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching trade orders.' });
  }
});

// Spot holdings balance endpoint
app.get('/api/trade/balance', requiresP2PUser, async (req, res) => {
  try {
    const { wallets } = getCollections();
    const wallet = await wallets.findOne({ userId: req.p2pUser.id });
    const usdt = Number(wallet?.availableBalance ?? wallet?.balance ?? 0);
    const holdings = wallet?.spotHoldings || {};
    return res.json({ usdt, holdings });
  } catch (e) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

app.post('/api/leads', async (req, res) => {
  const { name, mobile } = req.body;

  if (!name || !mobile) {
    return res.status(400).json({ message: 'Name and contact are required.' });
  }

  const cleanedName = String(name).trim();
  const rawContact = String(mobile).trim();
  const cleanedMobile = rawContact.replace(/\D/g, '');
  const isPhone = /^\d{10}$/.test(cleanedMobile);
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawContact);

  if (cleanedName.length < 2) {
    return res.status(400).json({ message: 'Name must be at least 2 characters.' });
  }

  if (!isPhone && !isEmail) {
    return res.status(400).json({ message: 'Enter a valid 10-digit mobile number or email.' });
  }

  try {
    await saveLeadRecord(cleanedName, isPhone ? cleanedMobile : rawContact.toLowerCase(), {
      verified: false,
      source: 'direct_form'
    });
    return res.status(201).json({ message: 'Lead saved successfully.' });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while saving lead.' });
  }
});

app.get('/api/leads', requiresAdminSession, async (req, res) => {
  try {
    const leads = await readLeads();
    return res.json(leads);
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching leads.' });
  }
});

// ── /api/p2p/ping — merchant heartbeat to track online status ──
app.post('/api/p2p/ping', requiresP2PUser, async (req, res) => {
  try {
    const userId = String(req.p2pUser.id || req.p2pUser.userId || req.p2pUser._id || '').trim();
    const username = String(req.p2pUser.username || '').trim();
    if (!userId) return res.json({ ok: false });
    await repos.updateLastActive(userId, username);
    return res.json({ ok: true });
  } catch (_) { return res.json({ ok: false }); }
});

app.get('/api/p2p/ping', async (req, res) => {
  try {
    const user = await getP2PUserFromRequest(req, res);
    const userId = String(user?.id || user?.userId || '').trim();
    const username = String(user?.username || '').trim();
    if (userId && repos) {
      await repos.updateLastActive(userId, username);
    }
  } catch (_) {
    // Wake-up ping should never surface an error to the client.
  }
  return res.json({ ok: true });
});

// ── /api/p2p/notifications — save & load notification preferences ──
app.get('/api/p2p/notifications', requiresP2PUser, async (req, res) => {
  try {
    const userId = String(req.p2pUser.id || req.p2pUser.userId || req.p2pUser._id || '').trim();
    const cols = await getCollections();
    const doc = await cols.adminUserProfiles.findOne({ userId });
    const prefs = doc?.notifPrefs || {};
    return res.json(prefs);
  } catch (e) { return res.json({}); }
});

app.put('/api/p2p/notifications', requiresP2PUser, async (req, res) => {
  try {
    const userId = String(req.p2pUser.id || req.p2pUser.userId || req.p2pUser._id || '').trim();
    if (!userId) return res.status(400).json({ ok: false });
    const allowed = ['newOrders','orderUpdates','chat','priceAlerts','email','security'];
    const update = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) update['notifPrefs.' + k] = !!req.body[k];
    }
    if (Object.keys(update).length) {
      const cols = await getCollections();
      await cols.adminUserProfiles.updateOne({ userId }, { $set: update }, { upsert: true });
    }
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ ok: false }); }
});

// ── /api/p2p/public — used by p2p-live.js to load buy/sell ads ──
app.get('/api/p2p/public', async (req, res) => {
  try {
    const allOffers = await repos.listOffers({ activeOnly: true, availableOnly: true, excludeDemo: true });
    const mapAd = (o) => ({
      id: o.id || o._id,
      advertiser: o.advertiser,
      price: o.price,
      availableUsdt: Number(o.available || o.availableAmount || 0),
      totalUsdt: Number(o.totalAmount || o.available || 0),
      minLimit: o.minLimit,
      maxLimit: o.maxLimit,
      paymentMethods: Array.isArray(o.payments) ? o.payments : (o.payMethod ? [o.payMethod] : []),
      completionRate: o.completionRate || 100,
      totalOrders: o.totalOrders || 0,
      status: o.status === 'ACTIVE' ? 'active' : 'paused',
      createdAt: o.createdAt,
      asset: o.asset || 'USDT',
      side: o.side,
      createdByUserId: o.createdByUserId,
      merchantBadge: o.merchantBadge,
      releaseTime: o.releaseTime || '15',
      onlineStatus: (o.lastActiveAt && (Date.now() - new Date(o.lastActiveAt).getTime()) < 300000) ? 'online' : 'offline',
    });
    const viewerId = await getOptionalP2PViewerId(req);
    const toAd = (o) => toPublicAd(mapAd(o), viewerId);
    const sell_ads = allOffers.filter(o => o.side === 'sell').map(toAd).sort((a, b) => a.price - b.price);
    const buy_ads  = allOffers.filter(o => o.side === 'buy').map(toAd).sort((a, b) => a.price - b.price);
    const payment_methods = ['UPI','PhonePe','Paytm','Google Pay','IMPS','Bank Transfer','Digital eRupee','NEFT','RTGS'];
    return res.json({ status: 'success', data: { sell_ads, buy_ads, payment_methods } });
  } catch (err) {
    return res.status(500).json({ status: 'error', message: 'Failed to load P2P public data.' });
  }
});

// A sell ad as buyers may see it: cut down to what its owner can deliver now, or null when
// that does not cover the ad's own minimum order. Other ads are returned unchanged.
function fitAdToCapacity(offer, capacity) {
  if (!capacity.has(offer.id)) return offer;
  const most = capacity.get(offer.id);
  const price = Number(offer.price || 0);
  if (!(most > 0) || most * price + 0.005 < Number(offer.minLimit || 0)) return null;
  if (most >= Number(offer.availableAmount ?? offer.available ?? 0)) return offer;
  return {
    ...offer,
    availableAmount: most,
    available: most,
    maxLimit: Math.min(Number(offer.maxLimit || 0), Math.floor(most * price * 100) / 100)
  };
}

// The public ad book is worked out from every seller's wallet and orders, which takes the database a
// while. One copy is kept per side and coin: served at once, read again behind, never older than about
// a minute and a half. Orders are still checked against live balances when they are placed.
const offerBooks = createShortCache({ ttlMs: 12000, staleMs: 80000 });

function offerBookQuery(side, asset) {
  // Step-1 secure listing: only production escrow-backed active ads.
  return {
    side,
    asset,
    activeOnly: true,
    merchantDepositLocked: true,
    availableOnly: true,
    excludeDemo: true,
    escrowBackedOnly: true,
    merchantOwnedOnly: true
  };
}

async function readOfferBook(side, asset) {
  const all = await repos.listOffers(offerBookQuery(side, asset));
  const [capacity, stats, funded] = await Promise.all([
    walletService.sellAdCapacity(all).catch((error) => {
      console.error('[p2p-offers] capacity check failed:', error.message);
      return new Map();
    }),
    // If either of these fails the cards fall back to the ad's own numbers.
    repos.getMerchantOrderStats(all.map((offer) => offer.createdByUserId)).catch((error) => {
      console.error('[p2p-offers] merchant order stats failed:', error.message);
      return new Map();
    }),
    walletService.fundedSellAds(all).catch((error) => {
      console.error('[p2p-offers] escrow check failed:', error.message);
      return new Set();
    })
  ]);
  // an ad its seller cannot fill stays listed, marked so that buyers are not sent into it
  const fillable = all.map((offer) => fitAdToCapacity(offer, capacity) || { ...offer, unavailable: true });
  return { all, fillable, stats, funded };
}

// Keeps the two lists everybody opens ready before they are asked for.
function warmOfferBooks() {
  if (!repos || !walletService) return;
  ['buy', 'sell'].forEach((side) => {
    offerBooks.refresh(`${side}|USDT`, () => readOfferBook(side, 'USDT'))
      .catch((error) => console.error('[p2p-offers] warm-up failed:', error.message));
  });
}

app.get('/api/p2p/offers', async (req, res) => {
  const side = String(req.query.side || 'buy').toLowerCase();
  const asset = String(req.query.asset || 'USDT').toUpperCase();
  const payment = String(req.query.payment || '').trim().toLowerCase();
  const advertiser = String(req.query.advertiser || '').trim().toLowerCase();
  const amount = Number(req.query.amount || 0);
  const pageSize = Math.min(Math.max(Number(req.query.limit || 10), 1), 50);
  const pageOffset = Math.max(Number(req.query.offset || 0), 0);

  const normalizedSide = side === 'sell' ? 'sell' : 'buy';

  try {
    const [book, adminRates] = await Promise.all([
      offerBooks.get(`${normalizedSide}|${asset}`, () => readOfferBook(normalizedSide, asset))
        .catch(async (error) => {
          console.error('[p2p-offers] offer book failed:', error.message);
          const all = await repos.listOffers(offerBookQuery(normalizedSide, asset));
          return { all, fillable: all, stats: new Map(), funded: new Set() };
        }),
      repos.getAllAdminP2PRates().catch(() => new Map())
    ]);
    const merchantBadgeLookup = buildApprovedMerchantBadgeLookup();

    // Get blocked user IDs for the logged-in user (website cookie or app token)
    let blockedSet = new Set();
    try {
      const viewerId = await getOptionalP2PViewerId(req);
      if (viewerId) {
        const blocked = await repos.getBlockedUsers(viewerId);
        blockedSet = new Set(blocked.map((b) => b.blockedId));
      }
    } catch (_) { /* non-fatal — skip filter if session check fails */ }

    const notBlocked = (offer) => !blockedSet.has(String(offer.createdByUserId || ''));
    const fillable = book.fillable.filter(notBlocked);

    const filtered = fillable
      .filter((offer) => {
        if (!payment) {
          return true;
        }
        return offer.payments.some((method) => method.toLowerCase().includes(payment));
      })
      .filter((offer) => {
        if (!advertiser) {
          return true;
        }
        return offer.advertiser.toLowerCase().includes(advertiser);
      })
      .filter((offer) => {
        if (!amount || Number.isNaN(amount)) {
          return true;
        }
        return amount >= offer.minLimit && amount <= offer.maxLimit;
      })
      // ads that can be filled first, then lowest price first for both sides
      .sort((a, b) => Number(Boolean(a.unavailable)) - Number(Boolean(b.unavailable)) || a.price - b.price);

    const totalCount = filtered.length;
    const paginated = filtered.slice(pageOffset, pageOffset + pageSize);

    const merchantStats = book.stats;
    const fundedAds = book.funded;
    const enriched = paginated.map((offer) => {
      const userId = String(offer.createdByUserId || '').trim();
      const advertiserName = String(offer.advertiser || '').trim();
      const merchantBadge = resolveApprovedMerchantBadge(
        merchantBadgeLookup,
        userId,
        advertiserName,
        offer.merchantBadge || null
      );
      const merchantBadges = resolveApprovedMerchantBadges(
        merchantBadgeLookup,
        userId,
        advertiserName,
        offer.merchantBadges || (merchantBadge ? [merchantBadge] : null)
      );
      const onlineStatus =
        offer.lastActiveAt && (Date.now() - new Date(offer.lastActiveAt).getTime()) < 300000
          ? 'online'
          : 'offline';

      // Compute baseOrders server-side for offers that don't have it stored
      const _baseCounts = [40, 113, 370, 405, 88, 215, 312, 178];
      const _advStr = advertiserName || userId || String(offer.id || '');
      const _baseIdx = _advStr.split('').reduce(function(a, c) { return a + c.charCodeAt(0); }, 0) % _baseCounts.length;
      const baseOrders = offer.baseOrders != null ? offer.baseOrders : _baseCounts[_baseIdx];

      const stats = merchantStats.get(userId);
      // Admin rates stored in p2p_admin_rates collection take priority over stats.
      const adminRate = adminRates.get(String(offer.id || ''));
      const adminCR = adminRate && adminRate.completionRate != null ? adminRate.completionRate : null;
      const adminOrd = adminRate && adminRate.orders != null ? adminRate.orders : null;
      const adminOverride = adminCR != null || adminOrd != null;

      return {
        ...offer,
        ...(adminOrd != null ? { orders: adminOrd } : stats && !adminOverride ? { orders: stats.completed } : {}),
        ...(adminCR != null ? { completionRate: adminCR } : stats && stats.completionRate !== null && !adminOverride ? { completionRate: stats.completionRate } : {}),
        // which orders completionRate was worked out from; 'none' means there is no rate to show
        rateFor: !stats || stats.completionRate === null || adminOverride ? 'none' : stats.hasEarlierRecord ? 'recent' : 'all',
        noOrderRecord: !stats && !(Number(offer.orders) > 0),
        escrowFunded: fundedAds.has(offer.id),
        merchantBadge,
        merchantBadges,
        baseOrders,
        onlineStatus
      };
    });

    return res.json({
      side: normalizedSide,
      asset,
      total: totalCount,
      offset: pageOffset,
      limit: pageSize,
      hasMore: pageOffset + pageSize < totalCount,
      updatedAt: new Date().toISOString(),
      offers: await getOptionalP2PViewerId(req).then((viewerId) => enriched.map((offer) => toPublicAd(offer, viewerId)))
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching offers.' });
  }
});

// ===== PAYMENT METHODS =====
app.get('/api/p2p/payment-methods', requiresP2PUser, async (req, res) => {
  try {
    const methods = await repos.listPaymentMethods(req.p2pUser.userId);
    return res.json({ methods });
  } catch (e) { return res.status(500).json({ message: 'Server error.' }); }
});

app.post('/api/p2p/payment-methods', requiresP2PUser, async (req, res) => {
  try {
    const { type, nickname, upiId, bankName, accountNumber, ifsc, accountHolder, accountType, bankBranch, details } = req.body;
    if (!type) return res.status(400).json({ message: 'type is required.' });
    const existing = await repos.listPaymentMethods(req.p2pUser.userId);
    if (existing.length >= 20) return res.status(400).json({ message: 'Max 20 payment methods allowed.' });
    const method = await repos.addPaymentMethod(req.p2pUser.userId, { type, nickname, upiId, bankName, accountNumber, ifsc, accountHolder, accountType, bankBranch, details });
    return res.json({ method });
  } catch (e) { return res.status(500).json({ message: 'Server error.' }); }
});

app.patch('/api/p2p/payment-methods/:pmId', requiresP2PUser, async (req, res) => {
  try {
    const updated = await repos.updatePaymentMethod(req.params.pmId, req.p2pUser.userId, req.body);
    if (!updated) return res.status(404).json({ message: 'Payment method not found.' });
    return res.json({ method: updated });
  } catch (e) { return res.status(500).json({ message: 'Server error.' }); }
});

app.delete('/api/p2p/payment-methods/:pmId', requiresP2PUser, async (req, res) => {
  try {
    const deleted = await repos.deletePaymentMethod(req.params.pmId, req.p2pUser.userId);
    if (!deleted) return res.status(404).json({ message: 'Payment method not found.' });
    return res.json({ success: true });
  } catch (e) { return res.status(500).json({ message: 'Server error.' }); }
});
// ===== END PAYMENT METHODS =====

// GET /api/p2p/users/:userId/reputation
app.get('/api/p2p/users/:userId/reputation', async (req, res) => {
  try {
    const rep = await repos.getUserReputation(req.params.userId);
    if (!rep) return res.status(404).json({ message: 'User not found.' });
    return res.json(rep);
  } catch (err) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

app.get('/api/p2p/ads', async (req, res) => {
  const side = String(req.query.side || '').trim().toLowerCase();
  const asset = String(req.query.asset || 'USDT').trim().toUpperCase();
  const normalizedSide = side === 'sell' ? 'sell' : side === 'buy' ? 'buy' : '';

  try {
    const offers = await repos.listOffers({
      side: normalizedSide || undefined,
      asset,
      activeOnly: true,
      merchantDepositLocked: true,
      availableOnly: true,
      excludeDemo: true,
      escrowBackedOnly: true,
      merchantOwnedOnly: true
    });

    const viewerId = await getOptionalP2PViewerId(req);
    return res.json({
      success: true,
      total: offers.length,
      ads: offers.map((offer) => toPublicAd(offer, viewerId))
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching ads.' });
  }
});

// Get single ad by ID
app.get('/api/p2p/ads/:adId', async (req, res) => {
  try {
    const offer = await repos.getOfferById(req.params.adId);
    if (!offer) return res.status(404).json({ message: 'Ad not found.' });
    const viewerId = await getOptionalP2PViewerId(req);
    let shown = offer;
    // the buy page offers only what the seller can deliver; the owner sees the ad as stored
    if (viewerId !== String(offer.createdByUserId || '')) {
      try {
        const capacity = await walletService.sellAdCapacity([offer]);
        shown = fitAdToCapacity(offer, capacity) || { ...offer, availableAmount: 0, available: 0 };
      } catch (error) {
        console.error('[p2p-ad] seller balance check failed:', error.message);
      }
    }
    return res.json({ success: true, ad: toPublicAd(shown, viewerId) });
  } catch (error) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

// Reputation of an ad's owner.
app.get('/api/p2p/ads/:adId/reputation', async (req, res) => {
  try {
    const offer = await repos.getOfferById(req.params.adId);
    const ownerId = String(offer?.createdByUserId || '').trim();
    const reputation = ownerId ? await repos.getUserReputation(ownerId) : null;
    if (!reputation) return res.status(404).json({ message: 'Ad not found.' });
    const stats = (await repos.getMerchantOrderStats([ownerId])).get(ownerId);
    if (stats?.hasEarlierRecord) reputation.completedOrders = stats.completed;
    return res.json(reputation);
  } catch (error) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

// Convenience: mark order paid
app.post('/api/p2p/orders/:orderId/mark-paid', requiresP2PUser, async (req, res) => {
  try {
    const updatedOrder = await walletService.markOrderPaid(req.params.orderId, req.p2pUser, {
      proofImage: readPaymentProof(req.body)
    });
    const normalizedOrder = normalizeOrderState(updatedOrder);
    // sent back to the buyer only; live updates stay light and carry it in the chat
    const paymentProof = getPaymentProof(updatedOrder);
    const normalizedMessages = toClientMessages(updatedOrder.messages || []);
    const participantPayload = {
      order: normalizedOrder,
      orderId: normalizedOrder.id,
      reference: normalizedOrder.reference,
      status: normalizedOrder.status,
      updatedAt: normalizedOrder.updatedAt
    };
    broadcastOrderEvent(updatedOrder.id, 'order_update', { order: normalizedOrder });
    broadcastOrderEvent(updatedOrder.id, 'message_update', { messages: normalizedMessages });
    broadcastParticipantOrderEvent(updatedOrder, 'orders_refresh', participantPayload);
    if (pushService && updatedOrder.sellerUserId) {
      pushService.sendPushToUser(updatedOrder.sellerUserId, {
        title: 'Payment sent',
        body: `Buyer marked payment sent for order #${updatedOrder.reference || updatedOrder.id}. Verify and release.`,
        data: { type: 'order_update', orderId: updatedOrder.id }
      }).catch(() => {});
    }
    // Notify seller to release crypto
    if (p2pEmailService) {
      const sellerParticipant = (updatedOrder.participants || []).find(p => p.role === 'seller');
      if (sellerParticipant?.email) {
        const emailOrder = {
          id: updatedOrder.id,
          cryptoAmount: updatedOrder.cryptoAmount,
          asset: updatedOrder.asset || 'USDT',
          fiatAmount: updatedOrder.fiatAmount,
          fiatCurrency: updatedOrder.fiatCurrency || 'INR',
          createdAt: updatedOrder.createdAt
        };
        p2pEmailService.sendOrderUpdate(sellerParticipant.email, emailOrder, 'payment_sent_seller').catch(() => {});
      }
    }
    return res.json({
      success: true,
      proofSaved: Boolean(paymentProof),
      order: { ...normalizedOrder, paymentProof, messages: normalizedMessages },
      messages: normalizedMessages
    });
  } catch (error) {
    return res.status(500).json({ message: error.message || 'Server error.' });
  }
});

// A seller who presses Release again (the page was slow, or the first answer never arrived) is told what
// has happened to the order instead of getting an error. No money moves twice.
async function releaseBySeller(orderId, user) {
  try {
    return { order: await walletService.releaseOrder(orderId, user), repeated: false };
  } catch (error) {
    if (!['INVALID_ORDER_STATUS', 'ORDER_RELEASE_IN_PROGRESS'].includes(error.code)) throw error;
    const current = await repos.getP2POrderById(orderId).catch(() => null);
    const mine = current && String(current.sellerUserId) === String(user.id);
    if (mine && ['RELEASED', 'COMPLETED'].includes(current.status)) return { order: current, repeated: true };
    if (mine && current.releaseLock && ['PAYMENT_SENT', 'PAID'].includes(current.status)) {
      error.message = 'This release is still being processed. Please wait and refresh the order. You do not need to press Release again.';
    }
    throw error;
  }
}

// Convenience: cancel order
app.post('/api/p2p/orders/:orderId/release', requiresP2PUser, async (req, res) => {
  try {
    const { order: updatedOrder, repeated } = await releaseBySeller(req.params.orderId, req.p2pUser);
    if (repeated) return res.json({ ok: true, alreadyReleased: true, order: normalizeOrderState(updatedOrder) });
    const normalizedOrder = normalizeOrderState(updatedOrder);
    const normalizedMessages = toClientMessages(updatedOrder.messages || []);
    const participantPayload = {
      order: normalizedOrder,
      orderId: normalizedOrder.id,
      reference: normalizedOrder.reference,
      status: normalizedOrder.status,
      updatedAt: normalizedOrder.updatedAt
    };
    broadcastOrderEvent(updatedOrder.id, 'order_update', { order: normalizedOrder });
    broadcastOrderEvent(updatedOrder.id, 'message_update', { messages: normalizedMessages });
    broadcastParticipantOrderEvent(updatedOrder, 'orders_refresh', participantPayload);
    if (pushService && updatedOrder.buyerUserId) {
      pushService.sendPushToUser(updatedOrder.buyerUserId, {
        title: 'Crypto released',
        body: `${updatedOrder.cryptoAmount || ''} ${updatedOrder.asset || 'USDT'} has been credited to your wallet.`,
        data: { type: 'order_update', orderId: updatedOrder.id }
      }).catch(() => {});
    }
    return res.json({ ok: true, order: normalizedOrder });
  } catch (e) {
    return res.status(400).json({ message: e.message || 'Failed to release order' });
  }
});

app.post('/api/p2p/orders/:orderId/cancel', requiresP2PUser, async (req, res) => {
  try {
    const updatedOrder = await walletService.cancelOrder(req.params.orderId, req.p2pUser, 'CANCELLED', {
      reason: readCancelReason(req.body)
    });
    const normalizedOrder = normalizeOrderState(updatedOrder);
    const normalizedMessages = toClientMessages(updatedOrder.messages || []);
    const participantPayload = {
      order: normalizedOrder,
      orderId: normalizedOrder.id,
      reference: normalizedOrder.reference,
      status: normalizedOrder.status,
      updatedAt: normalizedOrder.updatedAt
    };
    broadcastOrderEvent(updatedOrder.id, 'order_update', { order: normalizedOrder });
    broadcastOrderEvent(updatedOrder.id, 'message_update', { messages: normalizedMessages });
    broadcastParticipantOrderEvent(updatedOrder, 'orders_refresh', participantPayload);
    if (pushService) {
      const actingUserId = String(req.p2pUser.id);
      const otherUserId = actingUserId === String(updatedOrder.buyerUserId) ? updatedOrder.sellerUserId : updatedOrder.buyerUserId;
      if (otherUserId) {
        pushService.sendPushToUser(otherUserId, {
          title: 'Order cancelled',
          body: `Order #${updatedOrder.reference || updatedOrder.id} was cancelled.`,
          data: { type: 'order_update', orderId: updatedOrder.id }
        }).catch(() => {});
      }
    }
    return res.json({ success: true, order: { ...normalizedOrder, messages: normalizedMessages }, messages: normalizedMessages });
  } catch (error) {
    return res.status(500).json({ message: error.message || 'Server error.' });
  }
});

// One ad post per user at a time: two requests together would both pass the
// one-ad-per-side check and lock the USDT twice.
const adPostsInFlight = new Set();

async function createP2PAdController(req, res) {
  const key = String(req.p2pUser.id || '').trim();
  if (adPostsInFlight.has(key)) {
    return res.status(409).json({
      message: 'Your ad is already being posted. Please wait.',
      code: 'AD_POST_IN_PROGRESS'
    });
  }
  adPostsInFlight.add(key);
  try {
    return await postP2PAd(req, res);
  } finally {
    adPostsInFlight.delete(key);
  }
}

async function postP2PAd(req, res) {
  try {
    const userId = String(req.p2pUser.id || '').trim();
    const username = String(req.p2pUser.username || '').trim();
    const merchantAccess = await getMerchantAccessState({
      userId: req.p2pUser.id,
      username: req.p2pUser.username,
      email: req.p2pUser.email
    });

    if (merchantAccess.depositLocked < MERCHANT_ACTIVATION_DEPOSIT) {
      return res.status(403).json({
        message: `You need to lock at least ${MERCHANT_ACTIVATION_DEPOSIT} USDT as security deposit to post ads.`,
        code: 'SECURITY_DEPOSIT_REQUIRED',
        required: MERCHANT_ACTIVATION_DEPOSIT,
        current: merchantAccess.depositLocked
      });
    }

    if (!merchantAccess.canPostAds) {
      return res.status(403).json({
        message: 'Merchant approval is pending. Please wait for admin approval before posting ads.',
        code: 'MERCHANT_APPROVAL_REQUIRED'
      });
    }

    // Balance check: user must have USDT balance > 0
    try {
      const wallet = await walletService.getWallet(userId);
      const available = Number(wallet?.availableBalance ?? wallet?.balance ?? 0);
      if (available <= 0) {
        return res.status(400).json({ message: 'Insufficient balance. Please deposit USDT before posting an ad.' });
      }
    } catch (_) {}

    // Must have at least one payment method
    const cols = getCollections();
    try {
      const userPms = await repos.listPaymentMethods(userId);
      if (!userPms || userPms.length === 0) {
        return res.status(400).json({ message: 'Add a payment method before posting an ad.' });
      }
    } catch (_) {}

    // Enforce 1 buy + 1 sell limit per merchant.
    // NOTE: requestedType here is the merchant's own posted ad type (BUY/SELL),
    // which is the *opposite* of the stored `side` field on an offer document
    // (`side` is inverted to represent the viewing buyer's tab, e.g. a SELL ad
    // is stored with side:'buy' so buyers seeking to buy see it under the Buy
    // tab). Must compare against `adType`/`type`, not `side`, or this check
    // silently matches the wrong existing ad and blocks/permits the wrong side.
    const requestedType = String(req.body.type || req.body.adType || req.body.side || '').toLowerCase();
    if (!requestedType || !['buy', 'sell'].includes(requestedType)) {
      return res.status(400).json({ message: 'Ad type must be buy or sell.' });
    }

    // Per-user admin toggles — sellRestricted/buyRestricted, set from the admin
    // Users table. Existing live ads are untouched either way — this only
    // blocks posting a *new* one of the restricted type.
    if (requestedType === 'sell' || requestedType === 'buy') {
      try {
        const profile = await cols.adminUserProfiles.findOne({ userId });
        if (requestedType === 'sell' && profile?.sellRestricted === true) {
          return res.status(403).json({
            message: 'You cannot post sell ads right now. Contact support if you believe this is a mistake.',
            code: 'SELL_RESTRICTED'
          });
        }
        if (requestedType === 'buy' && profile?.buyRestricted === true) {
          return res.status(403).json({
            message: 'You cannot post buy ads right now. Contact support if you believe this is a mistake.',
            code: 'BUY_RESTRICTED'
          });
        }
      } catch (_) {}
    }

    const existingOfType = await cols.p2pOffers.countDocuments({
      // Usernames repeat (john@a.com, john@b.com), so a name only counts for ads with no owner id.
      $or: [{ createdByUserId: userId }, { advertiser: username, createdByUserId: { $in: [null, ''] } }],
      adType: requestedType,
      status: { $ne: 'DELETED' }
    });
    if (existingOfType >= 1) {
      return res.status(400).json({ message: `You already have an active ${requestedType} ad. Delete it first before posting a new one.` });
    }

    const savedOffer = await walletService.createEscrowAd({
      actor: req.p2pUser,
      offerId: await createOfferId(),
      payload: req.body || {}
    });

    // Mark seller as online immediately so buyers see Online status right away
    try { await repos.updateLastActive(userId, req.p2pUser.username); } catch (_) {}

    // If this merchant already has an approved badge, stamp it on the new offer immediately
    try {
      const cols = getCollections();
      const userId = String(req.p2pUser.id || '').trim();
      const username = String(req.p2pUser.username || '').trim();
      let approvedBadge = null;
      for (const [, app] of merchantApplications) {
        if (app.status === 'approved' && app.assignedBadge) {
          if ((userId && String(app.userId) === userId) || (username && app.username === username)) {
            approvedBadge = app.assignedBadge;
            break;
          }
        }
      }
      if (approvedBadge && savedOffer?.id) {
        await cols.p2pOffers.updateOne({ id: savedOffer.id }, { $set: { merchantBadge: approvedBadge } });
      }
    } catch (_) {}

    return res.status(201).json({
      message: 'Ad created successfully.',
      offer: savedOffer
    });
  } catch (error) {
    const knownStatus = Number(error?.status || 0);
    const knownCode = String(error?.code || '').trim().toUpperCase();
    const knownMessage = String(error?.message || '');
    if (
      knownCode.includes('INSUFFICIENT') ||
      knownMessage.toLowerCase().includes('insufficient')
    ) {
      return res.status(400).json({
        message: 'Insufficient USDT balance',
        code: 'INSUFFICIENT_USDT_BALANCE'
      });
    }
    if (knownStatus >= 400 && knownStatus < 500) {
      return res.status(knownStatus).json({
        message: knownMessage || 'Request validation failed.',
        code: knownCode || 'P2P_AD_CREATE_FAILED'
      });
    }

    const validationLikeMessage = knownMessage.toLowerCase();
    if (
      validationLikeMessage.includes('must') ||
      validationLikeMessage.includes('invalid') ||
      validationLikeMessage.includes('add at least one payment method')
    ) {
      return res.status(400).json({
        message: String(error.message || 'Invalid ad payload.')
      });
    }

    return res.status(500).json({ message: 'Server error while creating ad.' });
  }
}

// Backward compatible + new secure endpoint.
app.post('/api/p2p/offers', requiresP2PUser, createP2PAdController);
app.post('/api/p2p/ads', requiresP2PUser, createP2PAdController);

// GET my ads
app.get('/api/p2p/my-ads', requiresP2PUser, async (req, res) => {
  try {
    const userId = req.p2pUser.userId;
    const allOffers = await repos.listOffers({ excludeDemo: true });
    const mine = allOffers.filter(o => o.createdByUserId === userId && o.status !== 'DELETED');
    // tell the owner when buyers cannot take a sell ad for lack of USDT
    let offers = mine;
    try {
      const capacity = await walletService.sellAdCapacity(mine);
      offers = mine.map((o) => (fitAdToCapacity(o, capacity) ? o : {
        ...o,
        hiddenFromBuyers: true,
        usdtNeeded: Math.max(0, Math.ceil((Number(o.minLimit || 0) / Number(o.price || 1) - capacity.get(o.id)) * 100) / 100)
      }));
    } catch (error) {
      console.error('[p2p-my-ads] seller balance check failed:', error.message);
    }
    return res.json({ offers });
  } catch (err) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

// PATCH /api/p2p/offers/:offerId — edit price/limits/payments/status(pause/resume)
app.patch('/api/p2p/offers/:offerId', requiresP2PUser, async (req, res) => {
  try {
    const userId = req.p2pUser.userId;
    const { offerId } = req.params;
    const offer = await repos.getOfferById(offerId);
    if (!offer) return res.status(404).json({ message: 'Offer not found.' });
    if (offer.createdByUserId !== userId) return res.status(403).json({ message: 'Not your ad.' });

    const { price, minLimit, maxLimit, payments, status, remark, totalAmount, releaseTime } = req.body;
    // Validate status transitions
    if (status && !['ACTIVE', 'PAUSED'].includes(status)) {
      return res.status(400).json({ message: 'Status must be ACTIVE or PAUSED.' });
    }

    // Changing how much USDT this ad offers moves real escrow (see resizeAd).
    if (totalAmount !== undefined && totalAmount !== null && totalAmount !== '') {
      const newAmount = Number(totalAmount);
      if (!Number.isFinite(newAmount) || newAmount <= 0) {
        return res.status(400).json({ message: 'Total amount must be a positive number.' });
      }
      // Older clients send the ad's first total back unchanged with every edit.
      const echoed = req.body.amountIsRemaining !== true && newAmount === Number(offer.totalAmount ?? offer.escrowLockedAmount);
      if (!echoed) {
        try {
          await walletService.resizeAd(userId, offerId, newAmount);
        } catch (error) {
          if (error.code === 'INSUFFICIENT_BALANCE') {
            const wallet = await walletService.getWallet(userId).catch(() => null);
            return res.status(400).json({ message: `Insufficient USDT balance — you only have ${Number(wallet?.availableBalance ?? wallet?.balance ?? 0)} USDT available to add.` });
          }
          if (error.status && error.status < 500) return res.status(error.status).json({ message: error.message });
          throw error;
        }
      }
    }

    const updated = await repos.updateOffer(offerId, userId, { price, minLimit, maxLimit, payments, status, remark, releaseTime });
    if (!updated) return res.status(404).json({ message: 'Update failed.' });
    return res.json({ offer: updated });
  } catch (err) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

// DELETE /api/p2p/offers/:offerId
app.delete('/api/p2p/offers/:offerId', requiresP2PUser, async (req, res) => {
  try {
    const userId = req.p2pUser.userId;
    const { offerId } = req.params;
    const offer = await repos.getOfferById(offerId);
    if (!offer) return res.status(404).json({ message: 'Offer not found.' });
    if (offer.createdByUserId !== userId) return res.status(403).json({ message: 'Not your ad.' });
    // Check no active orders on this offer
    const activeOrders = await repos.listP2PLiveOrders({ asset: offer.asset, side: offer.side });
    const hasActive = activeOrders.some(o => (o.adId === offerId || o.offerId === offerId) && ['CREATED','PAYMENT_SENT','DISPUTED'].includes(o.status));
    if (hasActive) return res.status(409).json({ message: 'Cannot delete ad with active orders.' });
    // Marks the ad deleted and returns the USDT it still holds.
    try {
      await walletService.closeAd(userId, offerId);
    } catch (error) {
      if (error.code === 'AD_NOT_AVAILABLE') return res.status(404).json({ message: 'Delete failed.' });
      console.error('[p2p-offer-delete] failed to close ad', offerId, error.message);
      return res.status(500).json({ message: 'Server error.' });
    }

    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

// ── Security Deposit: lock USDT as security deposit (200 USDT min to post ads, 500 for badge) ──
app.post('/api/p2p/security-deposit', requiresP2PUser, async (req, res) => {
  try {
    const merchantAccess = await getMerchantAccessState({
      userId: req.p2pUser.id,
      username: req.p2pUser.username,
      email: req.p2pUser.email
    });
    const currentDeposit = Number(merchantAccess.depositLocked || 0);
    const lockAmount = Number(req.body?.amount) || 0;
    if (!Number.isFinite(lockAmount) || lockAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid security deposit amount.' });
    }
    if (currentDeposit + lockAmount < MERCHANT_ACTIVATION_DEPOSIT) {
      return res.status(400).json({
        success: false,
        message: `Lock at least ${MERCHANT_ACTIVATION_DEPOSIT} USDT total to continue.`,
        required: MERCHANT_ACTIVATION_DEPOSIT,
        current: currentDeposit
      });
    }
    const activation = await walletService.activateMerchant({
      actor: req.p2pUser,
      depositAmount: lockAmount
    });
    return res.json({
      success: true,
      message: `${lockAmount} USDT locked as security deposit.`,
      securityDeposit: activation.merchant?.depositLocked || lockAmount,
      wallet: activation.wallet,
      canApplyMerchant: (activation.merchant?.depositLocked || 0) >= MERCHANT_ACTIVATION_DEPOSIT,
      canPostAds: false
    });
  } catch (error) {
    const knownStatus = Number(error?.status || 0);
    if (knownStatus >= 400 && knownStatus < 500) {
      return res.status(knownStatus).json({ success: false, message: String(error.message || 'Failed.'), code: String(error.code || '') });
    }
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
});

// ── Security Deposit: get current deposit status ──
app.get('/api/p2p/security-deposit', requiresP2PUser, async (req, res) => {
  try {
    const merchantAccess = await getMerchantAccessState({
      userId: req.p2pUser.id,
      username: req.p2pUser.username,
      email: req.p2pUser.email
    });
    return res.json({
      success: true,
      securityDeposit: merchantAccess.depositLocked,
      canApplyMerchant: merchantAccess.canApplyMerchant,
      canPostAds: merchantAccess.canPostAds,
      badgeEligible: merchantAccess.badgeEligible
    });
  } catch (_) {
    return res.json({ success: true, securityDeposit: 0, canApplyMerchant: false, canPostAds: false, badgeEligible: false });
  }
});

app.post('/api/merchant/activate', requiresP2PUser, async (req, res) => {
  try {
    const activation = await walletService.activateMerchant({
      actor: req.p2pUser,
      depositAmount: MERCHANT_ACTIVATION_DEPOSIT
    });

    return res.json({
      success: true,
      message: `Security deposit locked successfully. Submit your merchant application for admin approval.`,
      merchant: activation.merchant,
      wallet: activation.wallet,
      canApplyMerchant: true,
      canPostAds: false
    });
  } catch (error) {
    const knownStatus = Number(error?.status || 0);
    if (knownStatus >= 400 && knownStatus < 500) {
      return res.status(knownStatus).json({
        success: false,
        message: String(error.message || 'Merchant activation failed.'),
        code: String(error.code || 'MERCHANT_ACTIVATION_FAILED')
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Server error while activating merchant.'
    });
  }
});

// ── Merchant Application: User submits application ──
app.post('/api/merchant/apply', requiresP2PUser, async (req, res) => {
  try {
    const { photoBase64, currency, socialAccounts } = req.body || {};
    const userId = req.p2pUser.id;
    const username = req.p2pUser.username;
    const email = req.p2pUser.email;

    // Validate required fields
    if (!photoBase64) return res.status(400).json({ success: false, message: 'ID photo is required.' });
    if (!currency) return res.status(400).json({ success: false, message: 'Please select a currency.' });
    const social = socialAccounts || {};
    if (!social.twitter && !social.telegram && !social.instagram) {
      return res.status(400).json({ success: false, message: 'At least one social media account is required.' });
    }

    const merchantAccess = await getMerchantAccessState({
      userId,
      username,
      email
    });
    if (merchantAccess.depositLocked < MERCHANT_ACTIVATION_DEPOSIT) {
      return res.status(400).json({
        success: false,
        message: `Lock ${MERCHANT_ACTIVATION_DEPOSIT} USDT security deposit before applying.`
      });
    }
    if (merchantAccess.status === 'approved') {
      return res.status(400).json({ success: false, message: 'Your merchant account is already approved.' });
    }

    // Check if already applied
    for (const [, app] of merchantApplications) {
      if (app.userId === userId && app.status === 'pending') {
        return res.status(400).json({ success: false, message: 'You already have a pending merchant application.' });
      }
    }

    const id = `MRC-${String(merchantAppCounter++).padStart(5, '0')}`;
    const application = {
      id,
      userId,
      username,
      email,
      photoBase64: photoBase64 || '',   // base64 data URL of ID photo
      currency: currency || '',          // preferred fiat currency
      socialAccounts: {                  // social media handles
        twitter: social.twitter || '',
        telegram: social.telegram || '',
        instagram: social.instagram || ''
      },
      status: 'pending', // pending | approved | rejected
      assignedBadge: null, // 1 = Verified, 2 = Pro, 3 = Elite
      submittedAt: new Date().toISOString(),
      reviewedAt: null
    };
    merchantApplications.set(id, application);
    await saveMerchantApp(application);

    return res.json({ success: true, message: 'Application submitted! Admin will review within 2-5 business days.', applicationId: id });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error while submitting application.' });
  }
});

// ── Admin: P2P Release Escrow (direct) ────────────────────────────────────────
// Tell both sides' open screens that support changed an order.
function broadcastAdminOrderChange(order) {
  try {
    const normalizedOrder = normalizeOrderState(order);
    broadcastOrderEvent(order.id, 'order_update', { order: normalizedOrder });
    broadcastOrderEvent(order.id, 'message_update', { messages: toClientMessages(order.messages || []) });
    broadcastParticipantOrderEvent(order, 'orders_refresh', { order: normalizedOrder, orderId: order.id, status: order.status });
  } catch (_) { /* live updates are best effort */ }
}

app.post('/api/admin/p2p/orders/:orderId/admin-release', requiresAdminSession, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || '').trim();
    const label = req.adminAuth?.adminEmail || process.env.ADMIN_EMAIL || 'admin';
    // Same guarded release the seller uses: takes the escrow from the seller, pays the buyer once.
    const order = await walletService.releaseOrder(orderId, null, { admin: { label, finalStatus: 'RELEASED' } });
    broadcastAdminOrderChange(order);
    return res.json({ message: 'Escrow released.', order });
  } catch (err) {
    console.error('[admin-release]', err && err.message);
    return res.status(err?.status || 500).json({ message: err?.message || 'Server error.' });
  }
});

// ── Admin: cancel an order (typically a disputed one) and return escrow to the seller's ad ──
app.post('/api/admin/p2p/orders/:orderId/admin-cancel', requiresAdminSession, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || '').trim();
    const adminLabel = req.adminAuth?.adminEmail || process.env.ADMIN_EMAIL || 'admin';
    const order = await walletService.cancelOrder(orderId, { isSystem: true, username: adminLabel }, 'CANCELLED');
    const { p2pOrders } = getCollections();
    const now = Date.now();
    await p2pOrders.updateOne({ id: orderId }, {
      $set: { disputeStatus: 'RESOLVED', disputeWinner: 'seller', resolvedAt: now, resolvedByAdmin: adminLabel },
      $push: { messages: { id: 'msg_' + now + '_admincancel', sender: 'system', senderRole: 'system',
        text: 'Order cancelled by support — escrow returned to the seller.', createdAt: now } }
    });
    try { broadcastOrderEvent(orderId, 'order_update', { order: normalizeOrderState(order) }); } catch (_) {}
    return res.json({ message: 'Escrow returned to seller.', order });
  } catch (err) {
    console.error('[admin-cancel]', err && err.message);
    return res.status(err?.status || 500).json({ message: err?.message || 'Server error.' });
  }
});

// ── Admin: P2P Dispute — Admin Reply ──────────────────────────────────────────
app.post('/api/admin/p2p/orders/:orderId/admin-reply', requiresAdminSession, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || '').trim();
    const message = String(req.body?.message || '').trim();
    if (!message) return res.status(400).json({ message: 'Message is required.' });
    const { p2pOrders } = getCollections();
    const order = await p2pOrders.findOne({ id: orderId });
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    const now = Date.now();
    const msg = {
      id: 'msg_' + now + '_admin',
      sender: 'admin:' + (req.adminAuth?.adminEmail || process.env.ADMIN_EMAIL || 'admin'),
      senderRole: 'admin',
      text: message,
      createdAt: now
    };
    await p2pOrders.updateOne({ id: orderId }, { $push: { messages: msg }, $set: { updatedAt: now } });
    const updated = await p2pOrders.findOne({ id: orderId });
    return res.json({ message: 'Reply sent.', order: updated });
  } catch (err) {
    console.error('[admin-reply]', err);
    return res.status(500).json({ message: err.message || 'Server error.' });
  }
});

// ── Merchant Application: Admin list all ──
app.get('/api/admin/merchant-applications', requiresAdminSession, (req, res) => {
  // photos are megabytes together and shown one at a time: see the photo route below
  const list = Array.from(merchantApplications.values())
    .sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt))
    .map(({ photoBase64, ...application }) => ({ ...application, hasPhoto: Boolean(photoBase64) }));
  return res.json({ success: true, applications: list });
});

app.get('/api/admin/merchant-applications/:appId/photo', requiresAdminSession, (req, res) => {
  const stored = String(merchantApplications.get(String(req.params.appId || ''))?.photoBase64 || '');
  const photo = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(stored);
  if (!photo) return res.status(404).json({ message: 'No photo for this application.' });
  res.set('Cache-Control', 'private, max-age=300');
  res.set('X-Content-Type-Options', 'nosniff');
  return res.type(photo[1].toLowerCase()).send(Buffer.from(photo[2], 'base64'));
});

// ── Admin: Fix security deposits for all approved merchants ──
app.post('/api/admin/merchant-applications/fix-deposits', requiresAdminSession, async (req, res) => {
  try {
    const cols = getCollections();
    let fixed = 0, skipped = 0;
    for (const [, app] of merchantApplications) {
      if (app.status !== 'approved') { skipped++; continue; }
      const email = String(app.email || '').trim().toLowerCase();
      if (!email) { skipped++; continue; }
      const cred = await cols.p2pCredentials.findOne({ email });
      const current = Number(cred?.merchant?.depositLocked || 0);
      const target = _getBadgesArray(app).length > 0 ? MERCHANT_BADGE_MIN_DEPOSIT : MERCHANT_ACTIVATION_DEPOSIT;
      if (current >= target) { skipped++; continue; }
      await cols.p2pCredentials.updateOne(
        { email },
        { $set: { 'merchant.depositLocked': target, 'merchant.isMerchant': true, 'merchant.activatedAt': new Date() } },
        { upsert: true }
      );
      fixed++;
    }
    return res.json({ success: true, fixed, skipped });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ── Admin: Cap all merchant wallet balances to a max amount ──
app.post('/api/admin/wallets/cap-merchant-balances', requiresAdminSession, async (req, res) => {
  try {
    const capAmount = Math.max(0, Number(req.body.capAmount || 500));
    const { wallets, p2pCredentials } = getCollections();
    // Get all merchant userIds
    const merchants = await p2pCredentials.find({ isMerchant: true }, { projection: { userId: 1, email: 1 } }).toArray();
    let capped = 0, skipped = 0;
    for (const m of merchants) {
      const uid = String(m.userId || '').trim();
      if (!uid) { skipped++; continue; }
      const wallet = await wallets.findOne({ userId: uid });
      if (!wallet) { skipped++; continue; }
      const current = Number(wallet.availableBalance || wallet.balance || 0);
      if (current <= capAmount) { skipped++; continue; }
      const diff = current - capAmount;
      await wallets.updateOne(
        { userId: uid },
        { $set: { availableBalance: capAmount, balance: capAmount, updatedAt: new Date() },
          $inc: { totalDeducted: diff } }
      );
      capped++;
    }
    return res.json({ success: true, capped, skipped, capAmount });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ── Merchant Application: Admin assign badge ──
app.post('/api/admin/merchant-applications/:id/badge', requiresAdminSession, async (req, res) => {
  try {
    const { id } = req.params;
    const { badge, action } = req.body; // badge: 1|2|3, action: 'approve'|'reject'

    let app = merchantApplications.get(id);
    if (!app) {
      // Fallback: load from MongoDB if not in memory (e.g. server restarted mid-session)
      try {
        const collections = getCollections();
        const doc = await collections.merchantApplications.findOne({ id });
        if (doc) { merchantApplications.set(id, doc); app = doc; }
      } catch (_) {}
    }
    if (!app) return res.status(404).json({ success: false, message: 'Application not found.' });

    if (action === 'reject') {
      app.status = 'rejected';
      app.assignedBadge = null;
      app.reviewedAt = new Date().toISOString();
      merchantApplications.set(id, app);
      await saveMerchantApp(app);
      // Remove badge from all offers for this merchant
      try {
        const cols = getCollections();
        const matchQ = { $or: [] };
        if (app.userId) matchQ.$or.push({ createdByUserId: String(app.userId) });
        if (app.username) matchQ.$or.push({ advertiser: app.username });
        if (matchQ.$or.length) {
          await cols.p2pOffers.updateMany(matchQ, { $unset: { merchantBadge: '' } });
        }
      } catch (_) {}
      return res.json({ success: true, message: 'Application rejected.' });
    }

    const badgeRaw = String(badge ?? '').trim();
    if (action === 'approve' && !badgeRaw) {
      app.status = 'approved';
      app.assignedBadge = null;
      app.reviewedAt = new Date().toISOString();
      merchantApplications.set(id, app);
      await saveMerchantApp(app);
      try {
        const cols = getCollections();
        const matchQ = { $or: [] };
        if (app.userId) matchQ.$or.push({ createdByUserId: String(app.userId) });
        if (app.username) matchQ.$or.push({ advertiser: app.username });
        if (matchQ.$or.length) {
          await cols.p2pOffers.updateMany(matchQ, { $unset: { merchantBadge: '' } });
        }
      } catch (_) {}
      return res.json({ success: true, message: `${app.username} approved as merchant without badge.`, application: app });
    }

    const badgeNum = Number(badge);
    if (![1, 2, 3, 4].includes(badgeNum)) {
      return res.status(400).json({ success: false, message: 'Badge must be 1, 2, 3, or 4.' });
    }

    app.status = 'approved';
    const _prevBadges = _getBadgesArray(app);
    if (!_prevBadges.includes(badgeNum)) _prevBadges.push(badgeNum);
    app.assignedBadges = _prevBadges;
    app.assignedBadge = _prevBadges[_prevBadges.length - 1];
    app.reviewedAt = new Date().toISOString();
    merchantApplications.set(id, app);
    await saveMerchantApp(app);

    // Stamp badges onto all of this merchant's offer documents so buyers always see them
    try {
      const cols = getCollections();
      const matchQ = { $or: [] };
      if (app.userId) matchQ.$or.push({ createdByUserId: String(app.userId) });
      if (app.username) matchQ.$or.push({ advertiser: app.username });
      if (matchQ.$or.length) {
        await cols.p2pOffers.updateMany(matchQ, { $set: { merchantBadge: badgeNum, merchantBadges: _prevBadges } });
      }
    } catch (_) {}

    // Ensure security deposit reflects badge eligibility (min 500 USDT)
    try {
      const userEmail = app.email || '';
      if (userEmail) {
        const cols = getCollections();
        const cred = await cols.p2pCredentials.findOne({ email: userEmail });
        const currentDep = Number(cred?.merchant?.depositLocked || 0);
        if (currentDep < MERCHANT_BADGE_MIN_DEPOSIT) {
          await cols.p2pCredentials.updateOne(
            { email: userEmail },
            { $set: { 'merchant.depositLocked': MERCHANT_BADGE_MIN_DEPOSIT, 'merchant.activatedAt': new Date() } }
          );
        }
      }
    } catch (_) {}

    return res.json({ success: true, message: `Badge ${badgeNum} assigned to ${app.username}.`, application: app });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
});

// ── Admin: Direct merchant badge assign/revoke for any user ──
app.post('/api/admin/users/:userId/merchant-badge', requiresAdminSession, async (req, res) => {
  try {
    const targetUserId = String(req.params.userId || '').trim();
    const { badge, action } = req.body; // badge: 1|2|3, action: 'assign'|'revoke'

    if (!targetUserId) return res.status(400).json({ success: false, message: 'userId required.' });

    // Look up user to get username/email
    let username = targetUserId;
    let email = '';
    try {
      const cols = getCollections();
      const userDoc = await cols.users.findOne({ userId: targetUserId });
      if (userDoc) { username = userDoc.username || userDoc.email || targetUserId; email = userDoc.email || ''; }
    } catch (_) {}

    if (action === 'revoke') {
      // Mark any approved applications for this user as rejected
      for (const [appId, app] of merchantApplications) {
        if (String(app.userId) === targetUserId && app.status === 'approved') {
          app.status = 'rejected';
          app.assignedBadge = null;
          app.reviewedAt = new Date().toISOString();
          merchantApplications.set(appId, app);
          await saveMerchantApp(app);
        }
      }
      // Remove badge from all their offers
      try {
        const cols = getCollections();
        await cols.p2pOffers.updateMany(
          { $or: [{ createdByUserId: targetUserId }, { advertiser: username }] },
          { $unset: { merchantBadge: '' } }
        );
      } catch (_) {}
      return res.json({ success: true, message: `Merchant badge revoked for ${username}.` });
    }

    // Assign badge
    const badgeNum = Number(badge);
    if (![1, 2, 3, 4].includes(badgeNum)) return res.status(400).json({ success: false, message: 'Badge must be 1, 2, 3, or 4.' });

    // Find existing application or create a direct-assign record
    let existingApp = null;
    for (const [, app] of merchantApplications) {
      if (String(app.userId) === targetUserId && app.status === 'approved') { existingApp = app; break; }
    }
    if (!existingApp) {
      for (const [, app] of merchantApplications) {
        if (String(app.userId) === targetUserId) { existingApp = app; break; }
      }
    }

    if (existingApp) {
      existingApp.status = 'approved';
      const _prevB = _getBadgesArray(existingApp);
      if (!_prevB.includes(badgeNum)) _prevB.push(badgeNum);
      existingApp.assignedBadges = _prevB;
      existingApp.assignedBadge = _prevB[_prevB.length - 1];
      existingApp.reviewedAt = new Date().toISOString();
      merchantApplications.set(existingApp.id, existingApp);
      await saveMerchantApp(existingApp);
    } else {
      // Create a direct-assign record (no user-submitted application needed)
      const id = `MRC-DIRECT-${String(merchantAppCounter++).padStart(5, '0')}`;
      const newApp = {
        id, userId: targetUserId, username, email,
        photoBase64: '', currency: 'USDT', socialAccounts: {},
        status: 'approved', assignedBadge: badgeNum, assignedBadges: [badgeNum],
        submittedAt: new Date().toISOString(), reviewedAt: new Date().toISOString(),
        directAssign: true
      };
      merchantApplications.set(id, newApp);
      await saveMerchantApp(newApp);
    }

    // Stamp badges on all their offers
    const _allBadges = existingApp ? _getBadgesArray(existingApp) : [badgeNum];
    try {
      const cols = getCollections();
      await cols.p2pOffers.updateMany(
        { $or: [{ createdByUserId: targetUserId }, { advertiser: username }] },
        { $set: { merchantBadge: badgeNum, merchantBadges: _allBadges } }
      );
    } catch (_) {}

    // Also ensure security deposit reflects badge eligibility (min 500 USDT)
    try {
      const cols = getCollections();
      // Look up user email from adminUserProfiles (keyed by userId)
      let userEmailForDep = email || '';
      if (!userEmailForDep) {
        const profile = await cols.adminUserProfiles.findOne({ userId: targetUserId });
        userEmailForDep = profile?.email || '';
      }
      if (userEmailForDep) {
        const cred = await cols.p2pCredentials.findOne({ email: userEmailForDep });
        const currentDep = Number(cred?.merchant?.depositLocked || 0);
        if (currentDep < MERCHANT_BADGE_MIN_DEPOSIT) {
          await cols.p2pCredentials.updateOne(
            { email: userEmailForDep },
            { $set: { 'merchant.depositLocked': MERCHANT_BADGE_MIN_DEPOSIT, 'merchant.activatedAt': new Date() } }
          );
        }
      }
    } catch (_) {}

    return res.json({ success: true, message: `Badge ${badgeNum} assigned to ${username}.`, badge: badgeNum });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
});

// ── Admin: re-sync a user's current username onto their ads, merchant badge and orders ──
app.post('/api/admin/users/:userId/sync-username', requiresAdminSession, async (req, res) => {
  const targetUserId = String(req.params.userId || '').trim();
  if (!targetUserId) return res.status(400).json({ success: false, message: 'userId required.' });
  try {
    const cols = getCollections();
    let cred = await cols.p2pCredentials.findOne({ userId: targetUserId });
    if (!cred) {
      const profile = await cols.adminUserProfiles.findOne({ userId: targetUserId });
      const email = String(profile?.email || '').trim().toLowerCase();
      cred = email ? await cols.p2pCredentials.findOne({ email }) : null;
    }
    let username = String(cred?.username || '').trim();
    if (!username) {
      const w = await cols.wallets.findOne({ userId: targetUserId });
      username = String(w?.username || '').trim();
    }
    if (!username) return res.status(404).json({ success: false, message: 'No username found for this user.' });

    const r1 = await cols.p2pOffers.updateMany({ createdByUserId: targetUserId }, { $set: { advertiser: username, createdByUsername: username } });
    const r2 = await cols.merchantApplications.updateMany({ userId: targetUserId }, { $set: { username } });
    const r3 = await cols.p2pOrders.updateMany({ buyerUserId: targetUserId }, { $set: { buyerUsername: username } });
    const r4 = await cols.p2pOrders.updateMany({ sellerUserId: targetUserId }, { $set: { sellerUsername: username } });
    for (const [, app] of merchantApplications) {
      if (app && String(app.userId) === targetUserId) app.username = username;
    }
    return res.json({
      success: true,
      message: `Synced username "${username}" across offers, merchant badge & orders.`,
      username,
      offers: r1.modifiedCount || 0,
      merchantApps: r2.modifiedCount || 0,
      ordersAsBuyer: r3.modifiedCount || 0,
      ordersAsSeller: r4.modifiedCount || 0
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: String(err?.message || 'Server error while syncing username.') });
  }
});

// ── Admin: Manually unlock a user's locked balance back to available ──
// Safety-valve for cases where a withdrawal reject/cancel didn't release the
// lock automatically (e.g. wallet doc conflict) and the user can't see funds
// that are rightfully theirs.
app.post('/api/admin/users/:userId/unlock-locked', requiresAdminSession, async (req, res) => {
  const targetUserId = String(req.params.userId || '').trim();
  if (!targetUserId) return res.status(400).json({ success: false, message: 'userId required.' });
  try {
    const cols = getCollections();
    const wallet = await cols.wallets.findOne({ userId: targetUserId });
    if (!wallet) return res.status(404).json({ success: false, message: 'Wallet not found for this user.' });

    const result = await walletService.unlockFreeLocked(targetUserId, {
      type: 'refund',
      username: wallet.username || '',
      referenceId: `admin_unlock_${targetUserId}_${Date.now()}`,
      metadata: { reason: 'admin_unlock_locked_balance', by: 'Admin' }
    });

    const updated = await cols.wallets.findOne({ userId: targetUserId });
    return res.json({
      success: true,
      message: `Unlocked ${result.unlocked} USDT to available balance.` +
        (result.stillLocked > 0 ? ` ${result.stillLocked} USDT stays locked for the security deposit, ads, open orders or withdrawals.` : ''),
      unlocked: result.unlocked,
      availableBalance: Number(updated?.availableBalance ?? updated?.balance ?? 0),
      lockedBalance: Number(updated?.p2pLocked ?? updated?.lockedBalance ?? 0)
    });
  } catch (err) {
    const status = Number(err?.status) >= 400 && Number(err?.status) < 500 ? Number(err.status) : 500;
    return res.status(status).json({ success: false, message: String(err?.message || 'Server error while unlocking balance.') });
  }
});

// ── Admin: Restrict/allow a specific user from cancelling their own P2P orders ──
// Per-user admin override, enforced in walletService.cancelOrder() via
// adminUserProfiles.cancelDisabled.
app.post('/api/admin/users/:userId/cancel-restriction', requiresAdminSession, async (req, res) => {
  const targetUserId = String(req.params.userId || '').trim();
  const disabled = req.body?.disabled === true;
  if (!targetUserId) return res.status(400).json({ success: false, message: 'userId required.' });
  try {
    const cols = getCollections();
    await cols.adminUserProfiles.updateOne(
      { userId: targetUserId },
      { $set: { cancelDisabled: disabled, updatedAt: new Date() } },
      { upsert: true }
    );
    return res.json({
      success: true,
      message: disabled ? 'User can no longer cancel their own orders.' : 'User can cancel their own orders again.',
      cancelDisabled: disabled
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: String(err?.message || 'Server error while updating cancel restriction.') });
  }
});

// ── Admin: Restrict/allow a specific user from posting new P2P sell ads ──
app.post('/api/admin/users/:userId/sell-restriction', requiresAdminSession, async (req, res) => {
  const targetUserId = String(req.params.userId || '').trim();
  const disabled = req.body?.disabled === true;
  if (!targetUserId) return res.status(400).json({ success: false, message: 'userId required.' });
  try {
    const cols = getCollections();
    await cols.adminUserProfiles.updateOne(
      { userId: targetUserId },
      { $set: { sellRestricted: disabled, sellRestrictedReason: disabled ? 'admin_manual' : '', updatedAt: new Date() } },
      { upsert: true }
    );
    return res.json({
      success: true,
      message: disabled ? 'User can no longer post P2P sell ads.' : 'User can post P2P sell ads again.',
      sellRestricted: disabled
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: String(err?.message || 'Server error while updating sell restriction.') });
  }
});

// Existing pending/approved withdrawals are untouched; only new submissions are blocked.
app.post('/api/admin/users/:userId/withdrawal-restriction', requiresAdminSession, async (req, res) => {
  const targetUserId = String(req.params.userId || '').trim();
  const disabled = req.body?.disabled === true;
  if (!targetUserId) return res.status(400).json({ success: false, message: 'userId required.' });
  try {
    const cols = getCollections();
    await cols.adminUserProfiles.updateOne(
      { userId: targetUserId },
      { $set: { withdrawalBanned: disabled, updatedAt: new Date() } },
      { upsert: true }
    );
    return res.json({
      success: true,
      message: disabled ? 'User can no longer submit withdrawals.' : 'User can submit withdrawals again.',
      withdrawalBanned: disabled
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: String(err?.message || 'Server error while updating withdrawal restriction.') });
  }
});

// ── Admin: Restrict/allow a specific user from posting new P2P buy ads or
// taking someone else's sell ad (i.e. buying) ──
app.post('/api/admin/users/:userId/buy-restriction', requiresAdminSession, async (req, res) => {
  const targetUserId = String(req.params.userId || '').trim();
  const disabled = req.body?.disabled === true;
  if (!targetUserId) return res.status(400).json({ success: false, message: 'userId required.' });
  try {
    const cols = getCollections();
    await cols.adminUserProfiles.updateOne(
      { userId: targetUserId },
      { $set: { buyRestricted: disabled, updatedAt: new Date() } },
      { upsert: true }
    );
    return res.json({
      success: true,
      message: disabled ? 'User can no longer buy on P2P.' : 'User can buy on P2P again.',
      buyRestricted: disabled
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: String(err?.message || 'Server error while updating buy restriction.') });
  }
});

// ── Admin: Get merchant badge status + P2P stats for a specific user ──
// The application that speaks for a user: an approved one first, then the newest.
function bestMerchantApplication(targetUserId) {
  let best = null;
  for (const [, app] of merchantApplications) {
    if (String(app.userId) !== targetUserId) continue;
    if (!best) { best = app; continue; }
    if (app.status === 'approved' && best.status !== 'approved') { best = app; continue; }
    if (app.status !== 'approved' && best.status === 'approved') continue;
    const t1 = app.reviewedAt ? new Date(app.reviewedAt).getTime() : new Date(app.submittedAt || 0).getTime();
    const t2 = best.reviewedAt ? new Date(best.reviewedAt).getTime() : new Date(best.submittedAt || 0).getTime();
    if (t1 > t2) best = app;
  }
  return best;
}

// Badges for a whole page of users in one request, from the applications already in memory.
app.get('/api/admin/merchant-badges', requiresAdminSession, (req, res) => {
  const ids = String(req.query.ids || '').split(',').map((id) => id.trim()).filter(Boolean).slice(0, 200);
  const badges = {};
  for (const id of ids) {
    const best = bestMerchantApplication(id);
    if (best && best.status === 'approved' && best.assignedBadge) badges[id] = best.assignedBadge;
  }
  return res.json({ badges });
});

app.get('/api/admin/users/:userId/merchant-badge', requiresAdminSession, async (req, res) => {
  const targetUserId = String(req.params.userId || '').trim();
  const best = bestMerchantApplication(targetUserId);

  // Fetch P2P stats + security deposit for admin context
  let securityDeposit = 0, totalOrders = 0, completedOrders = 0, completionRate = 0;
  try {
    const cols = getCollections();
    // Security deposit from p2pCredentials
    const [cred, orders] = await Promise.all([
      cols.p2pCredentials.findOne({ $or: [{ userId: targetUserId }, { id: targetUserId }] }),
      // Order stats
      cols.p2pOrders.find({ $or: [{ sellerUserId: targetUserId }, { buyerUserId: targetUserId }] },
        { projection: { _id: 0, status: 1 } }).toArray()
    ]);
    if (cred) securityDeposit = Number(cred?.merchant?.depositLocked || 0) || 0;
    totalOrders = orders.length;
    completedOrders = orders.filter(o => ['RELEASED', 'COMPLETED'].includes(String(o.status || '').toUpperCase())).length;
    completionRate = totalOrders > 0 ? Math.round((completedOrders / totalOrders) * 100) : 0;
  } catch (_) {}

  const stats = { securityDeposit, totalOrders, completedOrders, completionRate, badgeEligible: securityDeposit >= MERCHANT_BADGE_MIN_DEPOSIT };
  if (best) return res.json({ success: true, found: true, status: best.status, badge: best.assignedBadge || null, badges: _getBadgesArray(best), applicationId: best.id, stats });
  return res.json({ success: true, found: false, status: null, badge: null, badges: [], stats });
});

// ── Merchant Application: User checks their status ──
app.get('/api/merchant/application-status', requiresP2PUser, async (req, res) => {
  const merchantAccess = await getMerchantAccessState({
    userId: req.p2pUser.id,
    username: req.p2pUser.username,
    email: req.p2pUser.email
  });
  const best = merchantAccess.application;
  const hasRealApplication = Boolean(best && !isLegacyDepositActivationApproval(best));
  return res.json({
    success: true,
    found: hasRealApplication,
    status: merchantAccess.status,
    badge: merchantAccess.badge,
    badges: merchantAccess.badges || [],
    applicationId: hasRealApplication ? best?.id || null : null,
    canApplyMerchant: merchantAccess.canApplyMerchant,
    canPostAds: merchantAccess.canPostAds,
    merchantActivated: merchantAccess.merchantActivated,
    depositLocked: merchantAccess.depositLocked,
    badgeEligible: merchantAccess.badgeEligible,
    activationDepositRequired: MERCHANT_ACTIVATION_DEPOSIT,
    badgeReviewDepositRequired: MERCHANT_BADGE_MIN_DEPOSIT
  });
});

// Returns only the current user's own active orders (for mobile Active tab)
app.get('/api/p2p/orders/my-active', requiresP2PUser, async (req, res) => {
  try {
    const userId = req.p2pUser.id;
    const username = req.p2pUser.username;
    const orders = await repos.listMyActiveOrders(userId);
    const activeOrders = orders.map((order) => {
      const normalized = normalizeOrderState(order);
      return { ...normalized, isParticipant: true, paymentMethod: order.paymentMethod, myRole: resolveMyRole(order, req.p2pUser) };
    });
    console.log(`[my-active] user=${username} id=${userId} active_orders=${activeOrders.length}`);
    return res.json({ orders: activeOrders });
  } catch (error) {
    console.error('[my-active] error:', error);
    return res.status(500).json({ message: 'Server error fetching active orders.' });
  }
});

app.get('/api/p2p/orders/bootstrap', requiresP2PUser, async (req, res) => {
  const activeLimit = Math.min(Math.max(Number(req.query.activeLimit || 50), 1), 100);
  const historyLimit = Math.min(Math.max(Number(req.query.historyLimit || 50), 1), 100);
  try {
    const userId = req.p2pUser.id;
    const username = req.p2pUser.username;
    const result = await repos.listP2POrderHistory(userId, {
      limit: historyLimit,
      offset: 0,
      username,
      email: req.p2pUser.email
    });
    const normalizedHistory = result.orders.map((order) => ({
      ...normalizeOrderState(order),
      myRole: resolveMyRole(order, req.p2pUser)
    }));
    const activeOrders = normalizedHistory
      .filter((order) => ['CREATED', 'PENDING', 'PAID', 'PAYMENT_SENT', 'DISPUTED'].includes(String(order.status || '').toUpperCase()))
      .slice(0, activeLimit);

    return res.json({
      activeOrders,
      historyOrders: normalizedHistory,
      orders: normalizedHistory
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error fetching bootstrap orders.' });
  }
});

app.get('/api/p2p/orders/live', requiresP2PUser, async (req, res) => {
  const side = String(req.query.side || '').trim().toLowerCase();
  const asset = String(req.query.asset || '').trim().toUpperCase();

  try {
    const liveOrders = (await repos.listP2PLiveOrders({ side: side || undefined, asset: asset || undefined, limit: 20 }))
      .map((order) => normalizeOrderState(order))
      .map((order) => ({
        id: order.id,
        reference: order.reference,
        side: order.side,
        asset: order.asset,
        status: order.status,
        advertiser: order.advertiser,
        amountInr: order.amountInr,
        price: order.price,
        participantsLabel: order.participantsLabel,
        isParticipant: order.participants.some((participant) => participant.id === req.p2pUser.id),
        updatedAt: order.updatedAt,
        remainingSeconds: order.remainingSeconds
      }));

    return res.json({
      total: liveOrders.length,
      orders: liveOrders
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching live orders.' });
  }
});

app.get('/api/p2p/orders/history', requiresP2PUser, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit || 10), 1), 50);
  const offset = Math.max(Number(req.query.offset || 0), 0);
  try {
    const result = await repos.listP2POrderHistory(req.p2pUser.id, {
      limit,
      offset,
      username: req.p2pUser.username,
      email: req.p2pUser.email
    });
    const orders = result.orders.map((o) => ({ ...normalizeOrderState(o), myRole: resolveMyRole(o, req.p2pUser) }));
    return res.json({ total: result.total, hasMore: result.hasMore, offset, limit, orders });
  } catch (error) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

app.get('/api/p2p/orders/by-reference/:reference', requiresP2PUser, async (req, res) => {
  const reference = String(req.params.reference || '').trim();

  try {
    const orderByReference = await findOrderByReference(reference);

    if (!orderByReference) {
      return res.status(404).json({ message: 'Order not found for this reference.' });
    }

    if (!isParticipant(orderByReference, req.p2pUser.id, req.p2pUser)) {
      return res.status(403).json({ message: 'Only buyer and seller can access this order.' });
    }

    return res.json({
      order: normalizeOrderState(orderByReference)
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching order by reference.' });
  }
});

app.post('/api/p2p/orders/:orderId/join', requiresP2PUser, async (req, res) => {
  try {
    const order = await repos.getP2POrderById(req.params.orderId);

    if (!order) {
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (!isParticipant(order, req.p2pUser.id, req.p2pUser)) {
      return res.status(403).json({ message: 'Only buyer and seller can access this order.' });
    }

    return res.json({
      message: 'Order opened.',
      order: normalizeOrderState(order)
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while opening order.' });
  }
});

app.get('/api/p2p/orders/:orderId', requiresP2PUser, async (req, res) => {
  try {
    const order = await repos.getP2POrderForView(req.params.orderId);

    if (!order) {
      return res.status(404).json({ message: 'Order not found.' });
    }

    if (!isParticipant(order, req.p2pUser.id, req.p2pUser)) {
      return res.status(403).json({ message: 'Only buyer and seller can access this order.' });
    }

    const myRole = resolveMyRole(order, req.p2pUser) || 'buyer';

    // Shown only to the two sides, and only while the order is still open. Orders created before
    // the account was stored on them look it up from the seller's saved methods.
    let sellerPaymentDetails = null;
    if (['CREATED', 'PENDING', 'PAID', 'PAYMENT_SENT', 'DISPUTED'].includes(order.status)) {
      sellerPaymentDetails = order.sellerPaymentDetails || null;
      const sellerId = String(order.sellerUserId || order.sellerId || '').trim();
      if (!sellerPaymentDetails && sellerId) {
        sellerPaymentDetails = pickSellerPaymentDetails(await repos.listPaymentMethods(sellerId), order.paymentMethod);
      }
    }

    const view = {
      ...normalizeOrderState(order),
      paymentProof: getPaymentProof(order),
      myRole,
      sellerPaymentDetails,
      sellerTerms: order.sellerTerms || '',
      sellerQrCode: order.sellerQrCode || '',
      messages: toClientMessages(order.messages || []),
      // when the other side last had this chat on screen, for the read ticks
      peerSeenAt: Number(order.chatSeen?.[myRole === 'buyer' ? 'seller' : 'buyer'] || 0),
      myRating: ['COMPLETED', 'RELEASED'].includes(order.status) ? await getMyP2PRating(order.id, req.p2pUser.id) : null
    };
    // A page that watches an order sends back the tag it last got. While nothing but the clock has
    // changed it gets a few bytes instead of the whole order with its chat photos.
    const tag = crypto.createHash('sha1').update(JSON.stringify({ ...view, remainingSeconds: 0 })).digest('base64url');
    if (String(req.query.known || '') === tag) {
      return res.json({ unchanged: true, tag, remainingSeconds: view.remainingSeconds });
    }
    return res.json({ order: view, tag });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching order.' });
  }
});

app.post('/api/p2p/orders/:orderId/appeal', requiresP2PUser, async (req, res) => {
  const appealType = String(req.body.reason || req.body.appealType || '').trim();
  const appealReason = String(req.body.description || req.body.appealReason || '').trim();
  const appealImages = (Array.isArray(req.body.images)
    ? req.body.images.slice(0, 3)
    : Array.isArray(req.body.appealImages)
      ? req.body.appealImages.slice(0, 3)
      : []
  ).map(sanitizeStoredImageUrl).filter(Boolean);

  if (!appealType) {
    return res.status(400).json({ message: 'Appeal reason is required.' });
  }
  if (appealReason.length < 10) {
    return res.status(400).json({ message: 'Describe your issue in at least 10 characters.' });
  }

  try {
    const updatedOrder = await walletService.setOrderDisputed(req.params.orderId, req.p2pUser, {
      reason: appealReason,
      appealType,
      appealReason,
      appealImages
    });

    const normalizedOrder = normalizeOrderState(updatedOrder);
    const normalizedMessages = toClientMessages(updatedOrder.messages || []);
    const participantPayload = {
      order: normalizedOrder,
      orderId: normalizedOrder.id,
      reference: normalizedOrder.reference,
      status: normalizedOrder.status,
      updatedAt: normalizedOrder.updatedAt
    };

    broadcastOrderEvent(updatedOrder.id, 'order_update', { order: normalizedOrder });
    broadcastOrderEvent(updatedOrder.id, 'message_update', { messages: normalizedMessages });
    broadcastParticipantOrderEvent(updatedOrder, 'orders_refresh', participantPayload);

    if (pushService) {
      const actingUserId = String(req.p2pUser.id);
      const otherUserId = actingUserId === String(updatedOrder.buyerUserId) ? updatedOrder.sellerUserId : updatedOrder.buyerUserId;
      if (otherUserId) {
        pushService.sendPushToUser(otherUserId, {
          title: 'Dispute filed',
          body: `An appeal was filed on order #${updatedOrder.reference || updatedOrder.id}. Support is reviewing.`,
          data: { type: 'order_update', orderId: updatedOrder.id }
        }).catch(() => {});
      }
    }

    // Notify admin via SSE immediately (real-time popup in admin dashboard)
    const raisedByUser = req.p2pUser.username || req.p2pUser.email;
    broadcastAdminSupportEvent({
      type: 'dispute',
      orderId: updatedOrder.id,
      reference: updatedOrder.reference || updatedOrder.id,
      agentName: raisedByUser,
      email: req.p2pUser.email || '',
      subject: `Dispute filed on order #${updatedOrder.reference || updatedOrder.id}`,
      message: String(appealReason).slice(0, 100),
      appealType
    });

    if (p2pEmailService) {
      setImmediate(async () => {
        try {
          const [sellerCred, buyerCred] = await Promise.all([
            repos.getP2PCredentialByUserId(updatedOrder.sellerUserId),
            repos.getP2PCredentialByUserId(updatedOrder.buyerUserId)
          ]);
          const adminEmail = String(process.env.ADMIN_EMAIL || '').trim();
          if (adminEmail) await p2pEmailService.sendDisputeRaised(adminEmail, updatedOrder, raisedByUser);
          if (sellerCred?.email) await p2pEmailService.sendDisputeRaised(sellerCred.email, updatedOrder, raisedByUser);
          if (buyerCred?.email && buyerCred.email !== sellerCred?.email) {
            await p2pEmailService.sendDisputeRaised(buyerCred.email, updatedOrder, raisedByUser);
          }
        } catch (emailErr) {
          console.warn('[p2p-email] appeal notification failed:', emailErr.message);
        }
      });
    }

    return res.json({
      message: 'Appeal submitted. Redirecting to dispute orders.',
      order: normalizedOrder
    });
  } catch (error) {
    console.error('Appeal error:', error.message);
    return res.status(error.status || 500).json({
      message: error.message || 'Failed to submit appeal.'
    });
  }
});

app.post('/api/p2p/orders/:orderId/cancel-appeal', requiresP2PUser, async (req, res) => {
  try {
    const { p2pOrders } = getCollections();
    const order = await p2pOrders.findOne({ id: req.params.orderId });
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (order.status !== 'DISPUTED') return res.status(400).json({ message: 'Order is not under appeal.' });
    const myId = req.p2pUser.id;
    const myUsername = String(req.p2pUser.username || '').trim().toLowerCase();
    const myEmail = String(req.p2pUser.email || '').trim().toLowerCase();
    // Usernames can repeat between accounts: a name only counts for an old appeal that stored
    // neither an id nor an email, and only from one of the two sides of the order.
    const ownerId = String(order.appealedByUserId || '').trim();
    const ownerEmail = String(order.appealedByEmail || '').trim().toLowerCase();
    const ownerName = String(order.appealedByUsername || order.disputedBy || '').trim().toLowerCase();
    const isAppealOwner = ownerId || ownerEmail
      ? Boolean((ownerId && ownerId === myId) || (ownerEmail && ownerEmail === myEmail))
      : Boolean(myUsername && ownerName === myUsername && isParticipant(order, myId, req.p2pUser));
    if (!isAppealOwner) {
      return res.status(403).json({ message: 'Only the user who raised the appeal can cancel it.' });
    }
    const revertStatus = order.preDisputeStatus || 'PAYMENT_SENT';
    const now = Date.now();
    await p2pOrders.updateOne(
      { id: req.params.orderId, status: 'DISPUTED' },
      {
        $set: { status: revertStatus, updatedAt: now, disputeStatus: 'CANCELLED' },
        $push: {
          messages: {
            id: `msg_${now}_cancel_appeal`,
            sender: 'system',
            senderRole: 'system',
            text: 'Appeal cancelled by ' + (order.appealedByRole || 'user') + '. Order has resumed.',
            createdAt: now
          }
        }
      }
    );
    const updatedOrder = await p2pOrders.findOne({ id: req.params.orderId });
    const normalizedOrder = normalizeOrderState(updatedOrder);
    const normalizedMessages = toClientMessages(updatedOrder.messages || []);
    broadcastOrderEvent(updatedOrder.id, 'order_update', { order: normalizedOrder });
    broadcastOrderEvent(updatedOrder.id, 'message_update', { messages: normalizedMessages });
    broadcastParticipantOrderEvent(updatedOrder, 'orders_refresh', { order: normalizedOrder, status: normalizedOrder.status });
    return res.json({ message: 'Appeal cancelled. Order resumed.', order: normalizedOrder });
  } catch (err) {
    console.error('[cancel-appeal]', err);
    return res.status(500).json({ message: err.message || 'Failed to cancel appeal.' });
  }
});

async function getMyP2PRating(orderId, raterId) {
  const row = await getCollections().p2pRatings.findOne({ orderId, raterId });
  return row ? { stars: row.stars, comment: row.comment || '', createdAt: new Date(row.createdAt).toISOString() } : null;
}

// Sent by a chat screen while it is visible. Kept apart from the order fetch, which lists and
// order pages also call. updatedAt is left alone so it does not collide with order mutations.
app.post('/api/p2p/orders/:orderId/seen', requiresP2PUser, async (req, res) => {
  try {
    const order = await repos.getP2POrderSummary(req.params.orderId);
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    const role = resolveMyRole(order, req.p2pUser);
    if (role !== 'buyer' && role !== 'seller') {
      return res.status(403).json({ message: 'Only buyer and seller can access this order.' });
    }
    await getCollections().p2pOrders.updateOne({ id: order.id }, { $max: { [`chatSeen.${role}`]: Date.now() } });
    return res.json({ success: true });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while marking messages seen.' });
  }
});

// Reviews the other traders left on this user's orders. Carries no account ids, emails or order ids.
async function listReviewsReceived(userId, onlyCompleted = false) {
  const { p2pOrders, p2pRatings } = getCollections();
  const orders = await p2pOrders.find(
    {
      $or: [{ sellerUserId: userId }, { sellerId: userId }, { buyerUserId: userId }, { buyerId: userId }],
      ...(onlyCompleted ? { status: { $in: ['COMPLETED', 'RELEASED'] } } : {})
    },
    { projection: { _id: 0, id: 1, paymentMethod: 1, buyerUserId: 1, buyerId: 1, buyerUsername: 1, sellerUsername: 1 } }
  ).sort({ createdAt: -1 }).limit(500).toArray();
  const byId = new Map(orders.map((order) => [order.id, order]));
  if (!byId.size) return [];
  const ratings = await p2pRatings.find({ orderId: { $in: [...byId.keys()] }, raterId: { $ne: userId } }).sort({ createdAt: -1 }).toArray();
  return ratings.map((rating) => {
    const order = byId.get(rating.orderId);
    const iBought = (order.buyerUserId || order.buyerId) === userId;
    // a username can be an email address; only the part before the @ is shown
    const name = String((iBought ? order.sellerUsername : order.buyerUsername) || 'Trader').split('@')[0];
    return {
      name: rating.anonymous ? 'Anonymous User' : name,
      paymentMethod: rating.anonymous ? '' : order.paymentMethod || '',
      stars: rating.stars,
      comment: rating.comment || '',
      createdAt: new Date(rating.createdAt).toISOString()
    };
  });
}

// Sent by the app while it is on screen; requiresP2PUser records the activity.
app.post('/api/p2p/presence', requiresP2PUser, (req, res) => res.json({ success: true }));

// The app knows a merchant by one of their ads (ads carry no account id) or by an order's other side.
async function findTraderId({ adId, userId }) {
  if (userId) return String(userId).trim();
  const offer = adId ? await repos.getOfferById(String(adId)) : null;
  return String(offer?.createdByUserId || '').trim();
}

function traderRelations() {
  const { p2pFollows, p2pUserReports, p2pBlockedUsers } = getCollections();
  return { follows: p2pFollows, reports: p2pUserReports, blocks: p2pBlockedUsers };
}

app.get('/api/p2p/trader', requiresP2PUser, async (req, res) => {
  try {
    const traderId = await findTraderId(req.query);
    if (!traderId) return res.status(404).json({ message: 'Trader not found.' });
    const me = req.p2pUser.id;
    return res.json({
      following: Boolean(await traderRelations().follows.findOne({ userId: me, traderId })),
      blocked: await repos.isBlockedBy(me, traderId),
      self: me === traderId
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

app.post('/api/p2p/trader/:action', requiresP2PUser, async (req, res) => {
  const action = req.params.action;
  if (!['follow', 'unfollow', 'block', 'unblock', 'report'].includes(action)) {
    return res.status(404).json({ message: 'Unknown action.' });
  }
  try {
    const traderId = await findTraderId(req.body);
    if (!traderId) return res.status(404).json({ message: 'Trader not found.' });
    const me = req.p2pUser.id;
    if (traderId === me) return res.status(400).json({ message: 'This is your own account.' });
    const name = String(req.body.name || '').trim().slice(0, 60);
    const { follows, reports, blocks } = traderRelations();

    if (action === 'follow') {
      await follows.updateOne({ userId: me, traderId }, { $set: { userId: me, traderId, name, createdAt: new Date() } }, { upsert: true });
    } else if (action === 'unfollow') {
      await follows.deleteOne({ userId: me, traderId });
    } else if (action === 'block') {
      await repos.blockUser(me, traderId);
      // kept so the blacklist can show who this is
      await blocks.updateOne({ blockerId: String(me), blockedId: traderId }, { $set: { name } });
    } else if (action === 'unblock') {
      await repos.unblockUser(me, traderId);
    } else {
      const reason = String(req.body.reason || '').trim().slice(0, 100);
      const details = String(req.body.details || '').trim().slice(0, 500);
      if (!reason || details.length < 10) {
        return res.status(400).json({ message: 'Pick a reason and describe it in at least 10 characters.' });
      }
      const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      if (await reports.countDocuments({ reporterId: me, createdAt: { $gt: dayAgo } }) >= 10) {
        return res.status(429).json({ message: 'Too many reports today. Please contact support.' });
      }
      await reports.insertOne({ reporterId: me, reporterName: req.p2pUser.username, traderId, name, reason, details, status: 'OPEN', createdAt: new Date() });
      // support reads tickets, so the report arrives as one
      if (adminStore && typeof adminStore.createSupportTicket === 'function') {
        const text = `${req.p2pUser.username} reported ${name || 'a trader'} (${traderId}).\nReason: ${reason}\n${details}`;
        const email = req.p2pUser.email || '';
        const subject = `[P2P report] ${name || traderId}: ${reason}`.slice(0, 80);
        await adminStore.createSupportTicket({
          id: `tkt_${crypto.randomBytes(16).toString('hex')}`,
          userId: email || me,
          subject,
          status: 'OPEN',
          priority: 'HIGH',
          assignedTo: '',
          email,
          name: req.p2pUser.username,
          messages: [{ id: `tmsg_${Date.now()}`, sender: 'user', senderName: req.p2pUser.username, text, createdAt: new Date() }],
          createdAt: new Date(),
          updatedAt: new Date()
        });
        broadcastAdminSupportEvent({ subject, agentName: req.p2pUser.username, email, message: text.slice(0, 100) });
      }
    }
    return res.json({ success: true });
  } catch (error) {
    return res.status(500).json({ message: 'Server error. Please try again.' });
  }
});

app.get('/api/p2p/following', requiresP2PUser, async (req, res) => {
  try {
    const rows = await traderRelations().follows.find({ userId: req.p2pUser.id }).sort({ createdAt: -1 }).limit(200).toArray();
    return res.json({ following: rows.map((row) => ({ id: row.traderId, name: row.name || 'Trader' })) });
  } catch (error) {
    return res.status(500).json({ message: 'Server error.' });
  }
});

app.get('/api/p2p/my-reviews', requiresP2PUser, async (req, res) => {
  try {
    return res.json({ reviews: await listReviewsReceived(req.p2pUser.id) });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while loading reviews.' });
  }
});

// A merchant's public reviews, looked up by one of their ads like their rating is.
app.get('/api/p2p/ads/:adId/reviews', async (req, res) => {
  try {
    const offer = await repos.getOfferById(req.params.adId);
    const ownerId = String(offer?.createdByUserId || '').trim();
    if (!ownerId) return res.status(404).json({ message: 'Ad not found.' });
    return res.json({ reviews: await listReviewsReceived(ownerId, true) });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while loading reviews.' });
  }
});

app.post('/api/p2p/orders/:orderId/rate', requiresP2PUser, async (req, res) => {
  try {
    const order = await repos.getP2POrderSummary(req.params.orderId);
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (!isParticipant(order, req.p2pUser.id, req.p2pUser)) {
      return res.status(403).json({ message: 'Only participants can rate this order.' });
    }

    const stars = Number(req.body.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
      return res.status(400).json({ message: 'Stars must be between 1 and 5.' });
    }
    const comment = String(req.body.comment || '').trim().slice(0, 500);
    const anonymous = req.body.anonymous === true;

    const { p2pRatings } = getCollections();
    await p2pRatings.updateOne(
      { orderId: req.params.orderId, raterId: req.p2pUser.id },
      { $set: { orderId: req.params.orderId, raterId: req.p2pUser.id, stars, comment, anonymous, createdAt: new Date() } },
      { upsert: true }
    );

    return res.json({ success: true, message: 'Rating submitted.' });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while submitting rating.' });
  }
});

// POST /api/p2p/block/:userId — block a counterparty
app.post('/api/p2p/block/:userId', requiresP2PUser, async (req, res) => {
  try {
    const blockerId = req.p2pUser.userId || req.p2pUser.id;
    const blockedId = String(req.params.userId || '').trim();
    if (!blockedId) return res.status(400).json({ message: 'userId is required.' });
    if (blockerId === blockedId) return res.status(400).json({ message: 'Cannot block yourself.' });
    await repos.blockUser(blockerId, blockedId);
    return res.json({ success: true, message: 'User blocked.' });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while blocking user.' });
  }
});

// DELETE /api/p2p/block/:userId — unblock a user
app.delete('/api/p2p/block/:userId', requiresP2PUser, async (req, res) => {
  try {
    const blockerId = req.p2pUser.userId || req.p2pUser.id;
    const blockedId = String(req.params.userId || '').trim();
    if (!blockedId) return res.status(400).json({ message: 'userId is required.' });
    await repos.unblockUser(blockerId, blockedId);
    return res.json({ success: true, message: 'User unblocked.' });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while unblocking user.' });
  }
});

// GET /api/p2p/blocked-users — list users blocked by current user
app.get('/api/p2p/blocked-users', requiresP2PUser, async (req, res) => {
  try {
    const blockerId = req.p2pUser.userId || req.p2pUser.id;
    const blocked = await repos.getBlockedUsers(blockerId);
    return res.json({ success: true, blockedUsers: blocked.map((b) => b.blockedId), names: blocked.map((b) => b.name || '') });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching blocked users.' });
  }
});

app.post('/api/p2p/orders/:orderId/status', requiresP2PUser, async (req, res) => {
  const action = String(req.body.action || '').trim().toLowerCase();

  try {

    let updatedOrder = null;
    if (action === 'cancel') {
      updatedOrder = await walletService.cancelOrder(req.params.orderId, req.p2pUser, 'CANCELLED', {
        reason: readCancelReason(req.body)
      });
    } else if (action === 'mark_paid') {
      updatedOrder = await walletService.markOrderPaid(req.params.orderId, req.p2pUser, {
        proofImage: readPaymentProof(req.body)
      });
    } else if (action === 'release') {
      const released = await releaseBySeller(req.params.orderId, req.p2pUser);
      if (released.repeated) return res.json({ success: true, alreadyReleased: true, order: normalizeOrderState(released.order) });
      updatedOrder = released.order;
    } else if (action === 'dispute') {
      const appealType = String(req.body.appealType || '').trim();
      const appealReason = String(req.body.appealReason || '').trim();
      const disputeReason = String(req.body.reason || appealReason || appealType || '').trim();
      updatedOrder = await walletService.setOrderDisputed(req.params.orderId, req.p2pUser, {
        reason: disputeReason,
        appealType,
        appealReason,
        appealImages: Array.isArray(req.body.appealImages) ? req.body.appealImages.slice(0, 3) : []
      });
    } else {
      return res.status(400).json({ message: 'Invalid action.' });
    }

    const normalizedOrder = normalizeOrderState(updatedOrder);
    const normalizedMessages = toClientMessages(updatedOrder.messages || []);
    const participantPayload = {
      order: normalizedOrder,
      orderId: normalizedOrder.id,
      reference: normalizedOrder.reference,
      status: normalizedOrder.status,
      updatedAt: normalizedOrder.updatedAt
    };

    broadcastOrderEvent(updatedOrder.id, 'order_update', { order: normalizedOrder });
    broadcastOrderEvent(updatedOrder.id, 'message_update', { messages: normalizedMessages });
    broadcastParticipantOrderEvent(updatedOrder, 'orders_refresh', participantPayload);

    // Real-time admin SSE for disputes
    if (action === 'dispute') {
      const raisedBy = req.p2pUser.username || req.p2pUser.email;
      broadcastAdminSupportEvent({
        type: 'dispute',
        orderId: updatedOrder.id,
        reference: updatedOrder.reference || updatedOrder.id,
        agentName: raisedBy,
        email: req.p2pUser.email || '',
        subject: `Dispute filed on order #${updatedOrder.reference || updatedOrder.id}`,
        message: String(req.body.appealReason || req.body.reason || '').slice(0, 100),
        appealType: String(req.body.appealType || '').trim()
      });
    }

    // Send email notifications (non-blocking)
    if (p2pEmailService) {
      setImmediate(async () => {
        try {
          const [sellerCred, buyerCred] = await Promise.all([
            repos.getP2PCredentialByUserId(updatedOrder.sellerUserId),
            repos.getP2PCredentialByUserId(updatedOrder.buyerUserId)
          ]);
          const sellerEmail = sellerCred?.email;
          const buyerEmail = buyerCred?.email;
          if (action === 'mark_paid') {
            // Buyer paid — notify seller to release
            if (sellerEmail) await p2pEmailService.sendOrderPaid(sellerEmail, updatedOrder);
          } else if (action === 'release') {
            // Seller released — notify buyer (USDT received) and seller (confirmation)
            if (buyerEmail) await p2pEmailService.sendOrderReleased(buyerEmail, updatedOrder);
            if (sellerEmail && sellerEmail !== buyerEmail) await p2pEmailService.sendOrderReleased(sellerEmail, updatedOrder);
          } else if (action === 'cancel') {
            if (sellerEmail) await p2pEmailService.sendOrderCancelled(sellerEmail, updatedOrder);
            if (buyerEmail && buyerEmail !== sellerEmail) await p2pEmailService.sendOrderCancelled(buyerEmail, updatedOrder);
          } else if (action === 'dispute') {
            // Notify admin + both parties
            const adminEmail = String(process.env.ADMIN_EMAIL || '').trim();
            const raisedBy = req.p2pUser.username || req.p2pUser.email;
            if (adminEmail) await p2pEmailService.sendDisputeRaised(adminEmail, updatedOrder, raisedBy);
            if (sellerEmail) await p2pEmailService.sendDisputeRaised(sellerEmail, updatedOrder, raisedBy);
            if (buyerEmail && buyerEmail !== sellerEmail) await p2pEmailService.sendDisputeRaised(buyerEmail, updatedOrder, raisedBy);
          }
        } catch (emailErr) {
          console.warn('[p2p-email] notification failed:', emailErr.message);
        }
      });
    }

    return res.json({
      message: 'Order updated.',
      order: { ...normalizedOrder, messages: normalizedMessages },
      messages: normalizedMessages
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    return res.status(500).json({ message: 'Server error while updating order status.' });
  }
});

app.get('/api/p2p/orders/:orderId/messages', requiresP2PUser, async (req, res) => {
  try {
    const order = await repos.getP2POrderForView(req.params.orderId);

    if (!order) {
      return res.status(404).json({ message: 'Order not found.' });
    }

    if (!isParticipant(order, req.p2pUser.id, req.p2pUser)) {
      return res.status(403).json({ message: 'Only buyer and seller can access this order.' });
    }

    return res.json({
      messages: toClientMessages(order.messages)
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching messages.' });
  }
});

app.post('/api/p2p/orders/:orderId/messages', requiresP2PUser, async (req, res) => {
  const text = String(req.body.text || '').trim();
  const imageBase64 = sanitizeStoredImageUrl(req.body.imageBase64) || null;

  if (!text && !imageBase64) {
    return res.status(400).json({ message: 'Message text or image is required.' });
  }

  try {
    const mutation = await withOrderMutation(req.params.orderId, (next) => {
      if (!isParticipant(next, req.p2pUser.id, req.p2pUser)) {
        return { error: 'not_participant' };
      }

      // buyer and seller can keep talking after the order has ended
      const now = Date.now();
      const senderRole = next.buyerId === req.p2pUser.id ? 'buyer' : 'seller';
      const msgObj = {
        id: `msg_${now}_${Math.floor(Math.random() * 1000)}`,
        sender: req.p2pUser.username,
        senderRole,
        text: text || '',
        createdAt: now
      };
      if (imageBase64) msgObj.imageBase64 = imageBase64;
      next.messages.push(msgObj);
      next.updatedAt = now;
      return {};
    });

    if (mutation.error === 'not_found') {
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (mutation.error === 'not_participant') {
      return res.status(403).json({ message: 'Only buyer and seller can access this order.' });
    }
    if (mutation.error === 'conflict') {
      return res.status(409).json({ message: 'Order was updated by another user. Try again.' });
    }

    const normalizedMessages = toClientMessages(mutation.order.messages);
    broadcastOrderEvent(mutation.order.id, 'message_update', { messages: normalizedMessages });
    if (pushService) {
      const buyerId = mutation.order.buyerId || mutation.order.buyerUserId;
      const sellerId = mutation.order.sellerId || mutation.order.sellerUserId;
      const actingUserId = String(req.p2pUser.id);
      const otherUserId = actingUserId === String(buyerId) ? sellerId : buyerId;
      if (otherUserId && (text || imageBase64)) {
        pushService.sendPushToUser(otherUserId, {
          title: req.p2pUser.username || 'New message',
          body: text ? text.slice(0, 120) : 'Sent an image',
          data: { type: 'chat_message', orderId: mutation.order.id }
        }).catch(() => {});
      }
    }

    return res.status(201).json({
      message: 'Message sent.',
      messages: normalizedMessages
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while sending message.' });
  }
});

app.get('/api/p2p/orders/:orderId/stream', requiresP2PUser, async (req, res) => {
  try {
    const order = await repos.getP2POrderSummary(req.params.orderId);

    if (!order) {
      return res.status(404).json({ message: 'Order not found.' });
    }

    if (!isParticipant(order, req.p2pUser.id, req.p2pUser)) {
      return res.status(403).json({ message: 'Only buyer and seller can access this order.' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const streams = getOrderStreams(order.id);
    streams.add(res);

    res.write(`event: connected\ndata: ${JSON.stringify({ message: 'stream-connected' })}\n\n`);

    req.on('close', () => {
      streams.delete(res);
      if (streams.size === 0) {
        p2pOrderStreams.delete(order.id);
      }
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while opening stream.' });
  }
});

// Per-user SSE: notifies seller when a new order arrives for their ad
app.get('/api/p2p/me/stream', requiresP2PUser, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const userId = req.p2pUser.id;
  const streams = getUserStreams(userId);
  streams.add(res);
  res.write(`event: connected\ndata: ${JSON.stringify({ message: 'user-stream-connected' })}\n\n`);
  // Keepalive ping every 20s
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch(e) {} }, 20000);
  req.on('close', () => {
    clearInterval(ping);
    streams.delete(res);
    if (streams.size === 0) p2pUserStreams.delete(userId);
  });
});

// ── Admin Support SSE — live notify ──────────────────────────────────────────
app.get('/api/admin/support/live-notify', requiresAdminSession, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  adminSupportSseClients.add(res);
  res.write(': connected\n\n');
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch(e) {} }, 20000);
  req.on('close', () => { clearInterval(ping); adminSupportSseClients.delete(res); });
});

// ── Admin: Withdrawal live-notify SSE ─────────────────────────────────────────
app.get('/api/admin/withdrawal/live-notify', requiresAdminSession, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  adminWithdrawalSseClients.add(res);
  res.write(': connected\n\n');
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch(e) {} }, 20000);
  req.on('close', () => { clearInterval(ping); adminWithdrawalSseClients.delete(res); });
});

// ── Admin: New user live-notify SSE ───────────────────────────────────────────
app.get('/api/admin/user/live-notify', requiresAdminSession, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  adminUserSseClients.add(res);
  res.write(': connected\n\n');
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch(e) {} }, 20000);
  req.on('close', () => { clearInterval(ping); adminUserSseClients.delete(res); });
});

// ── Admin: New deposit live-notify SSE ────────────────────────────────────────
app.get('/api/admin/deposit/live-notify', requiresAdminSession, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  adminDepositSseClients.add(res);
  res.write(': connected\n\n');
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch(e) {} }, 20000);
  req.on('close', () => { clearInterval(ping); adminDepositSseClients.delete(res); });
});

// ── Admin: KYC submission live-notify SSE ─────────────────────────────────────
app.get('/api/admin/kyc/live-notify', requiresAdminSession, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  adminKycSseClients.add(res);
  res.write(': connected\n\n');
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch(e) {} }, 20000);
  req.on('close', () => { clearInterval(ping); adminKycSseClients.delete(res); });
});

// ── Admin: KYC document image (binary) ────────────────────────────────────────
app.get('/api/admin/users/:userId/kyc/image/:type', requiresAdminSession, async (req, res) => {
  const userId = String(req.params.userId || '').trim();
  const type = String(req.params.type || '').trim();
  if (!userId || !['aadhaar', 'aadhaar-back', 'selfie', 'video', 'address'].includes(type)) {
    return res.status(400).json({ message: 'Invalid request' });
  }
  try {
    if (!adminStore) return res.status(503).json({ message: 'Store not ready' });
    const data = await adminStore.getKycDocuments(userId, { only: type });
    const raw = type === 'aadhaar' ? data.aadhaarFront
              : type === 'address' ? data.addressImage
              : type === 'aadhaar-back' ? data.aadhaarBack
              : type === 'video' ? data.livenessVideo
              : data.selfie;
    if (!raw) return res.status(404).json({ message: 'Image not found' });
    const match = String(raw).match(/^data:([^;]+);base64,(.+)$/s);
    if (match) {
      const mimeType = match[1] || 'image/jpeg';
      const buffer = Buffer.from(match[2], 'base64');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      return res.send(buffer);
    }
    res.setHeader('Content-Type', 'text/plain');
    return res.send(raw);
  } catch (err) {
    return res.status(500).json({ message: 'Failed to load image: ' + (err.message || 'Unknown') });
  }
});

// ── Admin: List all withdrawal requests ───────────────────────────────────────
app.get('/api/admin/wallet/withdrawals', requiresAdminSession, async (req, res) => {
  try {
    if (!isDbConnected()) return res.json({ total: 0, withdrawals: [] });
    const statusFilter = String(req.query.status || '').toLowerCase();
    const limit = Math.min(Math.max(Number(req.query.limit || 50), 1), 200);
    const { withdrawalRequests, p2pCredentials } = getCollections();
    const query = {};
    if (statusFilter) query.status = statusFilter;
    const rows = await withdrawalRequests
      .find(query)
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    // Enrich records missing email — look up credential by userId
    const missingEmail = rows.filter(r => !r.email && r.userId);
    let credMap = {};
    if (missingEmail.length > 0) {
      const userIds = [...new Set(missingEmail.map(r => r.userId))];
      const creds = await p2pCredentials.find({ userId: { $in: userIds } }, { projection: { userId: 1, email: 1, username: 1 } }).toArray();
      for (const c of creds) credMap[c.userId] = c;
    }

    const withdrawals = rows.map((r) => {
      const cred = credMap[r.userId] || {};
      const email = r.email || cred.email || null;
      const rawUsername = r.username || cred.username || r.userId || '';
      // derive display name from email if username looks like a userId
      const derivedName = email ? email.split('@')[0].replace(/[^a-z0-9_]/gi, '_').slice(0, 20) : rawUsername;
      const displayName = (rawUsername && !rawUsername.startsWith('usr_')) ? rawUsername : derivedName;
      return {
        requestId: r.requestId || String(r._id),
        id: r.requestId || String(r._id),
        userId: r.userId,
        name: displayName,
        username: r.userId,
        email: email,
        amount: r.amount,
        currency: r.currency || 'USDT',
        coin: r.currency || 'USDT',
        network: (r.metadata && r.metadata.network) || r.network || null,
        address: r.address || r.toAddress || null,
        fee: (r.metadata && r.metadata.fee) || r.fee || 0,
        status: (r.status || 'PENDING').toUpperCase(),
        createdAt: r.createdAt,
        processedAt: r.processedAt || null,
        reason: (r.metadata && r.metadata.reason) || null
      };
    });
    return res.json({ total: withdrawals.length, withdrawals });
  } catch (error) {
    return res.status(500).json({ message: 'Server error while fetching withdrawals.' });
  }
});

// ── Admin: Approve or reject a withdrawal request ─────────────────────────────
app.post('/api/admin/wallet/withdrawals/:requestId/review', requiresAdminSession, async (req, res) => {
  const requestId = String(req.params.requestId || '').trim();
  if (!requestId) return res.status(400).json({ message: 'requestId is required.' });
  const { decision, reason } = req.body || {};
  const normalizedDecision = String(decision || '').toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(normalizedDecision)) {
    return res.status(400).json({ message: 'decision must be APPROVED or REJECTED.' });
  }
  try {
    const targetStatus = normalizedDecision === 'APPROVED' ? 'approved' : 'rejected';
    const withdrawal = await walletService.processWithdrawalRequest(requestId, targetStatus, {
      isAdmin: true,
      userId: 'admin',
      username: 'Admin',
      reason: String(reason || (normalizedDecision === 'APPROVED' ? 'Approved by admin' : 'Rejected by admin')).trim()
    });
    broadcastAdminWithdrawalEvent({
      type: 'withdrawal_reviewed',
      requestId,
      decision: normalizedDecision,
      status: withdrawal.status
    });

    // Send withdrawal success email if approved
    if (normalizedDecision === 'APPROVED' && !withdrawal.unchanged) {
      try {
        const emailService = req.app.get('authEmailService');
        if (emailService && withdrawal.userId) {
          const cols = getCollections();
          const cred = await cols.p2pCredentials.findOne({
            $or: [{ userId: withdrawal.userId }, { id: withdrawal.userId }]
          }).catch(() => null);
          const userEmail = cred?.email;
          if (userEmail) {
            emailService.sendWithdrawalSuccessEmail(userEmail, {
              amount: withdrawal.amount,
              asset: withdrawal.currency || 'USDT',
              address: withdrawal.address,
              transactionId: withdrawal.requestId,
              processedAt: withdrawal.processedAt || new Date().toISOString()
            }).catch(() => {});
          }
        }
      } catch (_) {}
    }

    return res.json({
      message: withdrawal.unchanged
        ? `Withdrawal was already ${withdrawal.status}. The balance was not changed.`
        : normalizedDecision === 'APPROVED'
          ? 'Withdrawal approved successfully.'
          : 'Withdrawal rejected. Funds returned to user.',
      withdrawal
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return res.status(500).json({ message: String(error.message || 'Server error while reviewing withdrawal.') });
  }
});


// ── Admin: Correct the destination address of a still-PENDING withdrawal ──────
app.patch('/api/admin/wallet/withdrawals/:requestId/address', requiresAdminSession, async (req, res) => {
  const requestId = String(req.params.requestId || '').trim();
  if (!requestId) return res.status(400).json({ message: 'requestId is required.' });
  try {
    const result = await walletService.updateWithdrawalRequestAddress(requestId, req.body?.address);
    if (adminStore && typeof adminStore.writeAuditLog === 'function' && req.adminAuth) {
      await adminStore.writeAuditLog({
        adminId: req.adminAuth.adminId,
        adminEmail: req.adminAuth.adminEmail,
        adminRole: req.adminAuth.adminRole,
        module: 'wallet',
        action: 'edit_withdrawal_address',
        entityType: 'withdrawal',
        entityId: requestId,
        status: 'SUCCESS',
        meta: { previousAddress: result.previousAddress, newAddress: result.newAddress },
        ip: req.adminAuth.ip,
        userAgent: req.adminAuth.userAgent
      }).catch(() => {});
    }
    return res.json({ message: 'Withdrawal address updated.', withdrawal: result.request });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return res.status(500).json({ message: String(error.message || 'Server error while updating address.') });
  }
});

// ── Admin: Review deposit request (approve / reject) ──────────────────────────
app.post('/api/admin/wallet/deposits/:depositId/review', requiresAdminSession, async (req, res) => {
  if (!adminStore) return res.status(503).json({ message: 'Store not ready' });
  const depositId = String(req.params.depositId || '').trim();
  if (!depositId) return res.status(400).json({ message: 'depositId is required.' });
  const { decision, reason } = req.body || {};
  const normalizedDecision = String(decision || '').toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(normalizedDecision)) {
    return res.status(400).json({ message: 'decision must be APPROVED or REJECTED.' });
  }
  if (normalizedDecision === 'APPROVED' && !walletService) {
    return res.status(503).json({ message: 'Wallet service not ready' });
  }
  try {
    const deposit = await adminStore.reviewDeposit(
      depositId,
      normalizedDecision === 'APPROVED' ? 'COMPLETED' : 'REJECTED',
      String(reason || (normalizedDecision === 'APPROVED' ? 'Approved by admin' : 'Rejected by admin')).trim(),
      { id: 'admin', role: 'admin' }
    );

    // Credit wallet if approved. Approving again (double click, second admin, retry after an
    // error) reaches this too, so the credit itself is keyed and can only be written once.
    let credited = false;
    if (normalizedDecision === 'APPROVED' && deposit.creditRequired === true) {
      const txHash = String(deposit.txHash || '').trim();
      const credit = await walletService.creditAvailable(deposit.userId, Number(deposit.amount || 0), {
        type: 'deposit',
        currency: 'USDT', // reviewDeposit lets nothing else through
        referenceId: deposit.id,
        onceKey: txHash.length >= 32 ? `deposit_tx:${txHash}` : `deposit:${deposit.id}`,
        metadata: { source: 'admin_deposit_approval' }
      });
      credited = !credit?.alreadyApplied;

      // One-time first-deposit bonus: deposit >= DEPOSIT_BONUS_THRESHOLD_USDT unlocks a
      // single DEPOSIT_BONUS_AMOUNT_USDT credit per user, ever. Amount is compared in
      // USDT terms only (non-USDT deposits don't currently qualify — no FX conversion here).
      try {
        const depositCoin = String(deposit.coin || 'USDT').toUpperCase().replace(/^DEPOSIT\s+/, '');
        const depositAmount = Number(deposit.amount || 0);
        if (depositCoin === 'USDT' && depositAmount >= DEPOSIT_BONUS_THRESHOLD_USDT) {
          const cols = getCollections();
          // findOne-then-insertOne is a check-then-act race: two deposits for the
          // same user approved within milliseconds of each other (e.g. an admin
          // approving a backlog, or two automated confirmations landing close
          // together) could both pass the "no existing claim" check before either
          // insert lands, paying the one-time bonus more than once. An upsert
          // keyed on userId is atomic at the database level — only one caller can
          // ever be the one that actually inserts, decided by upsertedCount.
          const claimResult = await cols.depositBonusClaims.updateOne(
            { userId: deposit.userId },
            {
              $setOnInsert: {
                userId: deposit.userId,
                depositId: deposit.id,
                bonusAmount: DEPOSIT_BONUS_AMOUNT_USDT,
                currency: 'USDT',
                createdAt: new Date().toISOString()
              }
            },
            { upsert: true }
          );
          if (claimResult.upsertedCount === 1) {
            await walletService.creditAvailable(deposit.userId, DEPOSIT_BONUS_AMOUNT_USDT, {
              type: 'bonus',
              currency: 'USDT',
              referenceId: `deposit_bonus_${deposit.id}`,
              metadata: { source: 'first_deposit_bonus', triggeringDepositId: deposit.id }
            });
          }
        }
      } catch (bonusError) {
        console.error('[deposit-bonus] failed to grant deposit bonus:', bonusError.message);
      }
    }

    // Send deposit success email
    if (credited) {
      try {
        const emailService = req.app.get('authEmailService');
        const userEmail = deposit.email;
        if (emailService && userEmail) {
          emailService.sendDepositSuccessEmail(userEmail, {
            amount: deposit.amount,
            asset: deposit.coin || 'USDT',
            txId: deposit.txHash || deposit.id,
            processedAt: new Date().toISOString()
          }).catch(() => {});
        }
      } catch (_) {}
    }

    return res.json({
      message: normalizedDecision !== 'APPROVED'
        ? 'Deposit request rejected.'
        : credited
          ? 'Deposit approved and credited to user wallet.'
          : 'This deposit was already approved. The balance was not changed.',
      credited,
      deposit
    });
  } catch (error) {
    return res.status(error.status || 500).json({ message: String(error.message || 'Server error while reviewing deposit.') });
  }
});

// ── Admin: List deposit requests ──────────────────────────────────────────────
app.get('/api/admin/wallet/deposits', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.json({ deposits: [], total: 0 });
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
    const status = String(req.query.status || '').toUpperCase() || undefined;
    const result = await adminStore.listDeposits({ page, limit, status });
    return res.json(result);
  } catch (error) {
    return res.status(500).json({ message: String(error.message || 'Server error while listing deposits.') });
  }
});

// ── Public Support Chat — user submits message ────────────────────────────────
app.post('/api/support/chat', async (req, res) => {
  try {
    const { message, topic } = req.body || {};
    // Prefer the verified session identity over the client-supplied form
    // fields when the caller happens to be logged in, so a real account's
    // ticket shows their actual name/email in the admin panel instead of
    // falling back to "guest"/"User". Support itself stays open to
    // logged-out visitors — this is a best-effort upgrade, not a gate.
    let email = req.body?.email;
    let name = req.body?.name;
    try {
      const sessionUser = await getP2PUserFromRequest(req, res);
      if (sessionUser) {
        email = sessionUser.email || email;
        name = sessionUser.username || name;
      }
    } catch (_) {}
    // SECURITY: strict whole-string validation (see isValidSupportImage) — not just a
    // startsWith('data:image/') prefix check — to close a stored-XSS attribute-breakout.
    if (req.body?.image !== undefined && req.body?.image !== null && req.body.image !== '' && !isValidSupportImage(req.body.image)) {
      return res.status(400).json({ message: 'Invalid image data.' });
    }
    const hasImage = isValidSupportImage(req.body?.image);
    const image = req.body?.image;
    if ((!message || !String(message).trim()) && !hasImage) {
      return res.status(400).json({ message: 'Message is required.' });
    }
    const ticketData = {
      // Guest tickets are looked up by this ID with no login, so it doubles
      // as a bearer token — needs real entropy, not Math.random() + a
      // guessable timestamp.
      id: `tkt_${crypto.randomBytes(16).toString('hex')}`,
      userId: email || 'guest',
      subject: topic ? `[${topic}] ${String(message || '📷 Photo').slice(0, 60)}` : String(message || '📷 Photo').slice(0, 80),
      status: 'OPEN',
      priority: 'MEDIUM',
      assignedTo: '',
      email: email || '',
      name: name || 'User',
      messages: [{
        id: `tmsg_${Date.now()}`,
        sender: 'user',
        senderName: name || 'User',
        text: message ? String(message).trim() : '',
        image: hasImage ? image : undefined,
        createdAt: new Date()
      }],
      createdAt: new Date(),
      updatedAt: new Date()
    };
    // Save to DB if adminStore is ready
    let savedId = ticketData.id;
    if (adminStore && typeof adminStore.createSupportTicket === 'function') {
      const saved = await adminStore.createSupportTicket(ticketData);
      if (saved && saved.id) savedId = saved.id;
    }
    // Notify admin via SSE
    broadcastAdminSupportEvent({
      ticketId: savedId,
      subject: ticketData.subject,
      agentName: name || 'User',
      email: email || 'guest',
      message: String(message || '').trim().slice(0, 100)
    });
    return res.json({ success: true, ticketId: savedId, message: 'Support request submitted.' });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to submit support request.' });
  }
});

// ── User typing ping — admin panel shows three-dots while user types ──────────
app.post('/api/support/ticket/:ticketId/typing', (req, res) => {
  try {
    const ticketId = String(req.params.ticketId || '').trim();
    if (!app.locals.supportTypingState) app.locals.supportTypingState = new Map();
    if (ticketId) {
      app.locals.supportTypingState.set(ticketId, Date.now());
      // Light cleanup so the map doesn't grow forever
      if (app.locals.supportTypingState.size > 2000) {
        const cutoff = Date.now() - 30000;
        for (const [k, ts] of app.locals.supportTypingState) {
          if (ts < cutoff) app.locals.supportTypingState.delete(k);
        }
      }
    }
    return res.json({ ok: true });
  } catch (_) {
    return res.json({ ok: false });
  }
});

// ── Support widget heartbeat (keeps map fresh; harmless no-op record) ─────────
app.post('/api/support/ticket/:ticketId/heartbeat', (req, res) => {
  return res.json({ ok: true });
});

// ── User marks admin messages as read ──────────────────────────────────────────
app.post('/api/support/ticket/:ticketId/read', async (req, res) => {
  try {
    const { ticketId } = req.params;
    if (adminStore && typeof adminStore.markTicketReadByUser === 'function') {
      await adminStore.markTicketReadByUser(String(ticketId).trim());
    }
    return res.json({ ok: true });
  } catch (e) {
    return res.json({ ok: true });
  }
});

// ── Public: get ticket messages (user polling for admin replies) ──────────────
app.get('/api/support/ticket/:ticketId/messages', async (req, res) => {
  const ticketCheck = supportTicketLookupLimiter(`support_ticket:${getRequestIp(req)}`);
  if (!ticketCheck.allowed) {
    res.setHeader('Retry-After', String(ticketCheck.retryAfterSeconds));
    return res.status(429).json({ message: 'Too many requests. Please try again later.' });
  }
  try {
    const { ticketId } = req.params;
    if (!ticketId) return res.status(400).json({ message: 'ticketId required' });
    if (!adminStore || typeof adminStore.getSupportTicket !== 'function') {
      return res.status(503).json({ message: 'Support service unavailable' });
    }
    const ticket = await adminStore.getSupportTicket(String(ticketId).trim());
    // Place in the queue while nobody has answered: unanswered open tickets of the
    // last 24 hours raised before this one, plus one.
    let queuePosition;
    try {
      const answered = (ticket.messages || []).some(m => m.sender !== 'user');
      if (!answered && ticket.status === 'OPEN' && ticket.createdAt) {
        const created = new Date(ticket.createdAt);
        const { getCollections } = require('./lib/db');
        const ahead = await getCollections().adminSupportTickets.countDocuments({
          status: 'OPEN',
          createdAt: { $gte: new Date(created.getTime() - 24 * 60 * 60 * 1000), $lt: created },
          messages: { $not: { $elemMatch: { sender: { $ne: 'user' } } } }
        });
        queuePosition = ahead + 1;
      }
    } catch (_) { /* the chat works without a queue number */ }
    // Return messages array and current status
    return res.json({
      ticketId: ticket.id,
      status: ticket.status,
      queuePosition,
      messages: (ticket.messages || []).map(m => {
        const isUser = m.sender === 'user';
        return {
          id: m.id,
          sender: isUser ? 'user' : 'admin',
          senderName: m.senderName || (isUser ? 'You' : 'Support Agent'),
          text: m.text,
          image: m.image,
          createdAt: m.createdAt
        };
      })
    });
  } catch (err) {
    if (err && err.status === 404) return res.status(404).json({ message: 'Ticket not found' });
    return res.status(500).json({ message: 'Could not fetch messages' });
  }
});

// ── Public: user sends a reply on an existing ticket ─────────────────────────
app.post('/api/support/ticket/:ticketId/user-reply', async (req, res) => {
  const ticketReplyCheck = supportTicketLookupLimiter(`support_ticket:${getRequestIp(req)}`);
  if (!ticketReplyCheck.allowed) {
    res.setHeader('Retry-After', String(ticketReplyCheck.retryAfterSeconds));
    return res.status(429).json({ message: 'Too many requests. Please try again later.' });
  }
  try {
    const { ticketId } = req.params;
    const { message, name, image } = req.body || {};
    // SECURITY: strict whole-string validation (see isValidSupportImage) — not just a
    // startsWith('data:image/') prefix check — to close a stored-XSS attribute-breakout.
    if (image !== undefined && image !== null && image !== '' && !isValidSupportImage(image)) {
      return res.status(400).json({ message: 'Invalid image data.' });
    }
    const hasImage = isValidSupportImage(image);
    if (!ticketId || ((!message || !String(message).trim()) && !hasImage)) {
      return res.status(400).json({ message: 'ticketId and message required' });
    }
    if (!adminStore || typeof adminStore.getSupportTicket !== 'function') {
      return res.status(503).json({ message: 'Support service unavailable' });
    }
    const ticket = await adminStore.getSupportTicket(String(ticketId).trim());
    const newMsg = {
      id: `tmsg_${Date.now()}_${Math.random().toString(36).slice(2,6)}`,
      sender: 'user',
      senderName: name || ticket.name || 'User',
      text: message ? String(message).trim() : '',
      image: hasImage ? image : undefined,
      createdAt: new Date()
    };
    // Push message to ticket's messages array in DB
    const { getCollections } = require('./lib/db');
    const cols = getCollections ? getCollections() : null;
    const adminSupportTickets = cols ? cols.adminSupportTickets : null;
    if (adminSupportTickets) {
      await adminSupportTickets.updateOne(
        { id: String(ticketId).trim() },
        {
          $push: { messages: newMsg },
          $set: { updatedAt: new Date(), status: 'OPEN' }
        }
      );
    }
    // Notify admin via SSE that user replied
    broadcastAdminSupportEvent({
      type: 'user_reply',
      ticketId: ticket.id,
      subject: ticket.subject,
      agentName: name || ticket.name || 'User',
      message: newMsg.text.slice(0, 100)
    });
    return res.json({ success: true, messageId: newMsg.id });
  } catch (err) {
    if (err && err.status === 404) return res.status(404).json({ message: 'Ticket not found' });
    return res.status(500).json({ message: 'Could not send reply' });
  }
});

/* ═══════════════════════════════════════════════════════════════
   ADMIN API ROUTES — all panels in admin-dashboard.js
   ═══════════════════════════════════════════════════════════════ */

// ── Auth ─────────────────────────────────────────────────────────
app.get('/api/admin/auth/me', requiresAdminSession, async (req, res) => {
  try {
    const admin = req.adminUser || {};
    return res.json({
      admin: {
        id: admin.id || 'admin_legacy',
        username: admin.username || ADMIN_SEED_USERNAME,
        email: admin.email || ADMIN_SEED_EMAIL,
        role: admin.role || ADMIN_SEED_ROLE || 'SUPER_ADMIN'
      }
    });
  } catch (e) { return res.status(500).json({ message: 'Failed to get admin info' }); }
});

app.post('/api/admin/auth/logout', requiresAdminSession, async (req, res) => {
  try {
    const cookies = parseCookies(req);
    const accessToken = String(cookies[ADMIN_ACCESS_COOKIE_NAME] || '').trim();
    if (accessToken && adminStore) await adminStore.verifyAdminAccessToken(accessToken).catch(() => {});
    res.clearCookie(ADMIN_ACCESS_COOKIE_NAME);
    res.clearCookie(SESSION_COOKIE_NAME);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Logout failed' }); }
});

// ── Dashboard Overview ────────────────────────────────────────────
app.get('/api/admin/dashboard/overview', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.json({ totalUsers: 0, activeOrders: 0, pendingKyc: 0, pendingWithdrawals: 0, totalVolume: 0, revenue: 0 });
    const [usersPayload, depositsPayload, withdrawalsPayload, kycPayload] = await Promise.allSettled([
      adminStore.listUsers({ limit: 1 }),
      adminStore.listDeposits({ limit: 1, status: 'pending' }),
      adminStore.listWithdrawals({ limit: 1, status: 'PENDING' }),
      adminStore.listUsers({ kycStatus: 'PENDING_REVIEW', limit: 1 })
    ]);
    const totalUsers = usersPayload.status === 'fulfilled' ? (usersPayload.value?.total || 0) : 0;
    const pendingDeposits = depositsPayload.status === 'fulfilled' ? (depositsPayload.value?.total || 0) : 0;
    const pendingWithdrawals = withdrawalsPayload.status === 'fulfilled' ? (withdrawalsPayload.value?.total || 0) : 0;
    const pendingKyc = kycPayload.status === 'fulfilled' ? (kycPayload.value?.total || 0) : 0;
    return res.json({
      totalUsers, pendingKyc, pendingDeposits, pendingWithdrawals,
      activeOrders: 0, totalVolume: 0, revenue: 0,
      systemHealth: { status: 'ok', uptime: process.uptime() },
      updatedAt: new Date().toISOString()
    });
  } catch (e) { return res.status(500).json({ message: 'Failed to load overview', error: e.message }); }
});

// ── Users ─────────────────────────────────────────────────────────
app.get('/api/admin/users', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.json({ users: [], total: 0, page: 1, limit: 20 });
    const { email, search, page = 1, limit = 20, kyc, kycStatus, status } = req.query;
    const result = await adminStore.listUsers({ email: email || search, page: Number(page), limit: Number(limit), kycStatus: kycStatus || kyc, status });
    return res.json(result);
  } catch (e) { return res.status(500).json({ message: 'Failed to list users', error: e.message }); }
});

app.get('/api/admin/users/:userId', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.status(404).json({ message: 'User not found' });
    const user = await adminStore.getUserById(req.params.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });
    return res.json({ user });
  } catch (e) { return res.status(500).json({ message: 'Failed to get user', error: e.message }); }
});

app.get('/api/admin/users/:userId/kyc', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.json({ kyc: null });
    const kyc = await adminStore.getUserKyc(req.params.userId);
    return res.json({ kyc });
  } catch (e) { return res.status(500).json({ message: 'Failed to get KYC', error: e.message }); }
});

app.get('/api/admin/users/:userId/kyc/documents', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.json({});
    const data = await adminStore.getKycDocuments(req.params.userId, { only: 'none' });
    // Return metadata + availability flags (binary images served via /kyc/image/:type)
    return res.json({
      userId: data.userId,
      status: data.status,
      fullName: data.fullName,
      dob: data.dob,
      aadhaarLast4: data.aadhaarLast4,
      aadhaarMasked: data.aadhaarMasked,
      submittedAt: data.submittedAt,
      requestId: data.requestId,
      firstName: data.firstName,
      lastName: data.lastName,
      rejectionReason: data.rejectionReason,
      faceMatch: data.faceMatch,
      hasAadhaarFront: !!data.hasAadhaarFront,
      hasAadhaarBack: !!data.hasAadhaarBack,
      hasSelfie: !!data.hasSelfie,
      hasVideo: !!data.hasVideo,
      details: data.details,
      hasAddress: !!data.hasAddress,
      address: data.address,
    });
  } catch (e) { return res.status(500).json({ message: 'Failed to get KYC documents', error: e.message }); }
});

app.post('/api/admin/users/:userId/kyc/review', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.status(503).json({ message: 'Store not ready' });
    const { decision, remarks } = req.body;
    if (!decision) return res.status(400).json({ message: 'decision required (approved|rejected)' });
    const result = await adminStore.reviewKyc(req.params.userId, decision, remarks || '');
    return res.json({ ok: true, kyc: result });
  } catch (e) { return res.status(500).json({ message: 'KYC review failed', error: e.message }); }
});

app.patch('/api/admin/users/:userId/status', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.status(503).json({ message: 'Store not ready' });
    const { status } = req.body;
    if (!status) return res.status(400).json({ message: 'status required' });
    const user = await adminStore.updateUserStatus(req.params.userId, { status });
    return res.json({ ok: true, user });
  } catch (e) { return res.status(500).json({ message: 'Failed to update status', error: e.message }); }
});

// ── Admin: Manual deposit to user wallet ────────────────────────────────────
app.post('/api/admin/users/:userId/deposit', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || !walletService) return res.status(503).json({ message: 'Store not ready' });
    const { amount, coin = 'USDT', note = 'Admin manual deposit' } = req.body;
    const depositAmount = Math.abs(Number(amount));
    if (!depositAmount || !Number.isFinite(depositAmount)) {
      return res.status(400).json({ message: 'Valid amount required' });
    }
    const userId = String(req.params.userId || '').trim();
    if (String(coin || 'USDT').trim().toUpperCase() !== 'USDT') {
      return res.status(400).json({ message: 'The wallet holds USDT only. Convert the amount to USDT first.' });
    }
    await walletService.ensureWallet(userId, { username: userId });
    const wallet = await walletService.adminAdjustBalance(userId, depositAmount, note, {
      type: 'admin_deposit',
      currency: String(coin).toUpperCase(),
      referenceId: `adep_${Date.now()}`,
      metadata: { source: 'admin_manual_deposit', adminNote: note }
    });
    return res.json({ ok: true, balance: wallet.availableBalance, message: `Deposited ${depositAmount} ${coin} to user wallet.` });
  } catch (e) { return res.status(500).json({ message: 'Deposit failed', error: e.message }); }
});

app.post('/api/admin/users/:userId/adjust-balance', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.status(503).json({ message: 'Store not ready' });
    const { amount, reason, coin = 'USDT', type } = req.body;
    if (amount == null) return res.status(400).json({ message: 'amount required' });
    if (String(coin || 'USDT').trim().toUpperCase() !== 'USDT') {
      return res.status(400).json({ message: 'The wallet holds USDT only. Convert the amount to USDT first.' });
    }
    const isDebit = type === 'debit' || type === 'SUBTRACT' || type === 'subtract' || Number(amount) < 0;
    const adjustAmount = isDebit ? -Math.abs(Number(amount)) : Math.abs(Number(amount));
    const result = await adminStore.adjustUserBalance(req.params.userId, adjustAmount, reason || 'admin adjustment', coin);
    return res.json({ ok: true, result });
  } catch (e) { return res.status(500).json({ message: 'Balance adjustment failed', error: e.message }); }
});

app.post('/api/admin/users/:userId/reset-password', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.status(503).json({ message: 'Store not ready' });
    const { newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) return res.status(400).json({ message: 'newPassword required (min 6 chars)' });
    await adminStore.resetUserPassword(req.params.userId, newPassword);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Password reset failed', error: e.message }); }
});

app.get('/api/admin/users/:userId/login-history', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listLoginHistory !== 'function') return res.json({ history: [] });
    const history = await adminStore.listLoginHistory(req.params.userId, { limit: 20 }).catch(() => []);
    return res.json({ history: Array.isArray(history) ? history : [] });
  } catch (e) { return res.json({ history: [] }); }
});

app.get('/api/admin/users/:userId/devices', requiresAdminSession, async (req, res) => {
  return res.json({ devices: [] });
});

app.post('/api/admin/users/:userId/force-logout', requiresAdminSession, async (req, res) => {
  return res.json({ ok: true });
});

// ── Wallet ────────────────────────────────────────────────────────
app.get('/api/admin/wallet/overview', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore) return res.json({ totalBalance: 0, totalDeposits: 0, totalWithdrawals: 0 });
    const overview = await adminStore.getWalletOverview();
    return res.json(overview || {});
  } catch (e) { return res.status(500).json({ message: 'Failed to get wallet overview', error: e.message }); }
});

app.get('/api/admin/wallet/hot-balances', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listHotWalletBalances !== 'function') return res.json({ balances: [] });
    const balances = await adminStore.listHotWalletBalances().catch(() => []);
    return res.json({ balances: Array.isArray(balances) ? balances : [] });
  } catch (e) { return res.json({ balances: [] }); }
});

app.get('/api/admin/wallet/config/:coin', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.getCoinWalletConfig !== 'function') return res.json({ config: {} });
    const config = await adminStore.getCoinWalletConfig(req.params.coin).catch(() => ({}));
    return res.json({ config: config || {} });
  } catch (e) { return res.json({ config: {} }); }
});

app.post('/api/admin/wallet/config/:coin', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.setCoinWithdrawalConfig !== 'function') return res.json({ ok: true });
    await adminStore.setCoinWithdrawalConfig(req.params.coin, req.body);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Failed to update wallet config', error: e.message }); }
});

// ── P2P Admin ─────────────────────────────────────────────────────
app.get('/api/admin/p2p/ads', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listP2PAds !== 'function') return res.json({ ads: [], total: 0 });
    const { limit = 30, page = 1, status } = req.query;
    const result = await adminStore.listP2PAds({ limit: Number(limit), page: Number(page), status });
    return res.json(result || { ads: [], total: 0 });
  } catch (e) { return res.status(500).json({ message: 'Failed to list P2P ads', error: e.message }); }
});

app.get('/api/admin/p2p/trades', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listP2PTrades !== 'function') return res.json({ trades: [], total: 0 });
    const { limit = 50, page = 1, status } = req.query;
    const result = await adminStore.listP2PTrades({ limit: Number(limit), page: Number(page), status });
    return res.json(result || { trades: [], total: 0 });
  } catch (e) { return res.status(500).json({ message: 'Failed to list P2P trades', error: e.message }); }
});

// Admin: list of P2P orders (the dashboard falls back to this path when /trades is unavailable)
app.get('/api/admin/p2p/orders', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listP2PTrades !== 'function') return res.json({ orders: [], trades: [], total: 0 });
    const { limit = 50, page = 1, status } = req.query;
    const result = await adminStore.listP2PTrades({ limit: Number(limit), page: Number(page), status });
    return res.json({ ...(result || {}), orders: (result && result.trades) || [] });
  } catch (e) { return res.status(500).json({ message: 'Failed to list P2P orders', error: e.message }); }
});

// Admin: read one order's buyer/seller chat (admin chat viewer)
async function adminOrderChatHandler(req, res) {
  try {
    if (!adminStore || typeof adminStore.getP2POrderChat !== 'function') return res.json({ messages: [], chatMessages: [] });
    const chat = await adminStore.getP2POrderChat(req.params.orderId);
    if (!chat) return res.status(404).json({ message: 'Order not found.' });
    return res.json(chat);
  } catch (e) { return res.status(500).json({ message: 'Failed to load chat', error: e.message }); }
}
app.get('/api/admin/p2p/trades/:orderId/chat', requiresAdminSession, adminOrderChatHandler);
app.get('/api/admin/p2p/orders/:orderId/messages', requiresAdminSession, adminOrderChatHandler);

app.get('/api/admin/p2p/disputes', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listP2PDisputes !== 'function') return res.json({ disputes: [], total: 0 });
    const { limit = 20, page = 1 } = req.query;
    const result = await adminStore.listP2PDisputes({ limit: Number(limit), page: Number(page) });
    return res.json(result || { disputes: [], total: 0 });
  } catch (e) { return res.status(500).json({ message: 'Failed to list disputes', error: e.message }); }
});

app.get('/api/admin/p2p/settings', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.getP2PSettings !== 'function') return res.json({ settings: {} });
    const settings = await adminStore.getP2PSettings();
    return res.json({ settings: settings || {} });
  } catch (e) { return res.json({ settings: {} }); }
});

app.post('/api/admin/p2p/settings', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.updateP2PSettings !== 'function') return res.json({ ok: true });
    await adminStore.updateP2PSettings(req.body);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Failed to update P2P settings', error: e.message }); }
});

app.post('/api/admin/p2p/ads/:offerId/review', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.reviewP2PAd !== 'function') return res.json({ ok: true });
    const { decision, reason } = req.body;
    const actor = { id: req.adminUser?.id, username: req.adminUser?.username };
    await adminStore.reviewP2PAd(req.params.offerId, decision, reason, actor);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Failed to review ad', error: e.message }); }
});

app.post('/api/admin/p2p/orders/:orderId/release', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.manualReleaseEscrow !== 'function') return res.json({ ok: true });
    const actor = { id: req.adminUser?.id, username: req.adminUser?.username };
    await adminStore.manualReleaseEscrow(req.params.orderId, actor);
    return res.json({ ok: true });
  } catch (e) { return res.status(e?.status || 500).json({ message: e?.message || 'Failed to release escrow', error: e.message }); }
});

app.post('/api/admin/p2p/orders/:orderId/freeze', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.freezeEscrow !== 'function') return res.json({ ok: true });
    const actor = { id: req.adminUser?.id, username: req.adminUser?.username };
    await adminStore.freezeEscrow(req.params.orderId, actor);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Failed to freeze escrow', error: e.message }); }
});

// ── Admin: Resolve Dispute (with winner) ─────────────────────────
app.post('/api/admin/p2p/orders/:orderId/resolve-dispute', requiresAdminSession, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || '').trim();
    const winner = String(req.body.winner || '').trim().toLowerCase(); // 'buyer' or 'seller'
    const resolution = String(req.body.resolution || '').trim();
    if (!['buyer', 'seller'].includes(winner)) {
      return res.status(400).json({ message: 'winner must be "buyer" or "seller".' });
    }
    const { p2pOrders } = getCollections();
    const order = await p2pOrders.findOne({ id: orderId });
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (order.status !== 'DISPUTED') return res.status(400).json({ message: 'Order is not under dispute.' });

    const label = req.adminAuth?.adminEmail || process.env.ADMIN_EMAIL || 'admin';
    const winnerLabel = winner === 'buyer'
      ? (order.buyerUsername || 'Buyer')
      : (order.sellerUsername || 'Seller');
    const resolvedMsg = resolution
      ? `Dispute resolved in favor of ${winnerLabel}. Admin note: ${resolution}`
      : `Dispute resolved in favor of ${winnerLabel}.`;

    const resolved = winner === 'buyer'
      ? await walletService.releaseOrder(orderId, null, { admin: { label, note: resolution, finalStatus: 'RESOLVED', message: resolvedMsg } })
      : await walletService.resolveDisputeForSeller(orderId, { label, note: resolution, message: resolvedMsg });
    broadcastAdminOrderChange(resolved);

    return res.json({ ok: true, winner, message: `Dispute resolved. ${winnerLabel} wins.` });
  } catch (e) {
    console.error('[resolve-dispute]', e && e.message);
    return res.status(e?.status || 500).json({ message: 'Failed to resolve dispute: ' + (e.message || 'Unknown') });
  }
});

// Support Tickets admin endpoints (list/get/reply/status/assign) are
// registered by registerAdminRoutes() -> admin/routes/admin-routes.js, which
// mounts admin/controllers/admin-controller.js's versions at /api/admin. A
// duplicate, buggier set used to be registered directly on `app` here (this
// comment marks where) — being registered earlier, Express matched those
// first and shadowed the real ones, so e.g. GET .../tickets/:ticketId
// returned `{ ticket }` (wrapped) while the admin dashboard's JS reads the
// ticket fields off the response directly, showing "Unknown User" / no
// messages regardless of what was actually in the ticket.

// ── Revenue ───────────────────────────────────────────────────────
app.get('/api/admin/revenue/summary', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.getRevenueSummary !== 'function') return res.json({ summary: {} });
    const summary = await adminStore.getRevenueSummary();
    return res.json(summary || { summary: {} });
  } catch (e) { return res.json({ summary: {}, breakdown: [] }); }
});

// ── Spot Trading ──────────────────────────────────────────────────
app.get('/api/admin/spot/pairs', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listSpotPairs !== 'function') return res.json({ pairs: [] });
    const pairs = await adminStore.listSpotPairs().catch(() => []);
    return res.json({ pairs: Array.isArray(pairs) ? pairs : [] });
  } catch (e) { return res.json({ pairs: [] }); }
});

app.patch('/api/admin/spot/pairs/:symbol', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.updateSpotPair !== 'function') return res.json({ ok: true });
    await adminStore.updateSpotPair(req.params.symbol, req.body);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Failed to update spot pair', error: e.message }); }
});

// ── Risk ──────────────────────────────────────────────────────────
app.get('/api/admin/risk/config', requiresAdminSession, async (req, res) => res.json({ config: {} }));
app.post('/api/admin/risk/config', requiresAdminSession, async (req, res) => res.json({ ok: true }));
app.get('/api/admin/risk/blocked-ips', requiresAdminSession, async (req, res) => res.json({ blockedIPs: [] }));
app.get('/api/admin/risk/suspicious', requiresAdminSession, async (req, res) => res.json({ alerts: [] }));
app.post('/api/admin/risk/block-ip', requiresAdminSession, async (req, res) => res.json({ ok: true }));
app.delete('/api/admin/risk/block-ip/:id', requiresAdminSession, async (req, res) => res.json({ ok: true }));

// ── Features / Flags ──────────────────────────────────────────────
app.get('/api/admin/features', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listComplianceFlags !== 'function') return res.json({ flags: [] });
    const result = await adminStore.listComplianceFlags({ limit: 50 }).catch(() => ({ flags: [] }));
    return res.json({ flags: result?.flags || [] });
  } catch (e) { return res.json({ flags: [] }); }
});

app.get('/api/admin/features/network-status', requiresAdminSession, async (req, res) => {
  return res.json({ networks: { TRC20: { depositEnabled: true, withdrawalEnabled: true }, ERC20: { depositEnabled: false, withdrawalEnabled: false } } });
});

app.post('/api/admin/features/:key', requiresAdminSession, async (req, res) => res.json({ ok: true }));
app.post('/api/admin/features/network/:network/deposit', requiresAdminSession, async (req, res) => res.json({ ok: true }));
app.post('/api/admin/features/network/:network/withdrawal', requiresAdminSession, async (req, res) => res.json({ ok: true }));

// ── Notifications ─────────────────────────────────────────────────
app.get('/api/admin/notifications', requiresAdminSession, async (req, res) => res.json({ notifications: [] }));
app.post('/api/admin/notifications', requiresAdminSession, async (req, res) => res.json({ ok: true }));
app.post('/api/admin/notifications/broadcast', requiresAdminSession, async (req, res) => res.json({ ok: true }));

// ── Blockchain ────────────────────────────────────────────────────
app.get('/api/admin/blockchain/stats', requiresAdminSession, async (req, res) => res.json({ stats: { network: 'TRC20', status: 'manual', autoScanner: false } }));
app.get('/api/admin/blockchain/scanner-status', requiresAdminSession, async (req, res) => res.json({ scanners: [] }));
app.get('/api/admin/blockchain/withdrawal-queue', requiresAdminSession, async (req, res) => res.json({ queue: [] }));
app.get('/api/admin/blockchain/transactions', requiresAdminSession, async (req, res) => res.json({ transactions: [] }));
app.post('/api/admin/blockchain/withdrawal-queue/:id/prioritize', requiresAdminSession, async (req, res) => res.json({ ok: true }));
app.post('/api/admin/blockchain/transactions/:id/retry', requiresAdminSession, async (req, res) => res.json({ ok: true }));

// ── Compliance ────────────────────────────────────────────────────
app.get('/api/admin/compliance/flags', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listComplianceFlags !== 'function') return res.json({ flags: [], total: 0 });
    const { limit = 40 } = req.query;
    const result = await adminStore.listComplianceFlags({ limit: Number(limit) }).catch(() => ({ flags: [], total: 0 }));
    return res.json(result || { flags: [], total: 0 });
  } catch (e) { return res.json({ flags: [], total: 0 }); }
});

app.post('/api/admin/compliance/flags', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.createComplianceFlag !== 'function') return res.json({ ok: true });
    const actor = { id: req.adminUser?.id, username: req.adminUser?.username };
    await adminStore.createComplianceFlag(req.body, actor);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Failed to create flag', error: e.message }); }
});

// ── Platform Settings ─────────────────────────────────────────────
app.get('/api/admin/settings/platform', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.getPlatformSettings !== 'function') return res.json({ settings: {} });
    const settings = await adminStore.getPlatformSettings();
    return res.json({ settings: settings || {} });
  } catch (e) { return res.json({ settings: {} }); }
});

app.post('/api/admin/settings/platform', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.updatePlatformSettings !== 'function') return res.json({ ok: true });
    const actorId = req.adminUser?.id || 'admin';
    await adminStore.updatePlatformSettings(req.body, actorId);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Failed to update settings', error: e.message }); }
});

// ── Monitoring ────────────────────────────────────────────────────
app.get('/api/admin/monitoring/overview', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.getMonitoringOverview !== 'function') return res.json({ overview: {} });
    const overview = await adminStore.getMonitoringOverview();
    return res.json(overview || { apiRequestsLast10Min: 0, errorsLast10Min: 0 });
  } catch (e) { return res.json({ overview: {} }); }
});

app.get('/api/admin/monitoring/api-logs', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listApiLogs !== 'function') return res.json({ logs: [] });
    const { limit = 30 } = req.query;
    const result = await adminStore.listApiLogs({ limit: Number(limit) }).catch(() => ({ logs: [] }));
    return res.json(result || { logs: [] });
  } catch (e) { return res.json({ logs: [] }); }
});

// ── Audit Logs ────────────────────────────────────────────────────
app.get('/api/admin/audit/logs', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listAuditLogs !== 'function') return res.json({ logs: [] });
    const { limit = 40 } = req.query;
    const result = await adminStore.listAuditLogs({ limit: Number(limit) }).catch(() => ({ logs: [] }));
    return res.json(result || { logs: [] });
  } catch (e) { return res.json({ logs: [] }); }
});

// ── Admins Management ─────────────────────────────────────────────
app.get('/api/admin/admins', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.listAdmins !== 'function') return res.json({ admins: [] });
    const admins = await adminStore.listAdmins().catch(() => []);
    return res.json({ admins: Array.isArray(admins) ? admins.map(a => ({ id: a.id, username: a.username, email: a.email, role: a.role, status: a.status, createdAt: a.createdAt })) : [] });
  } catch (e) { return res.json({ admins: [] }); }
});

app.post('/api/admin/admins', requiresAdminSession, async (req, res) => {
  try {
    if (!adminStore || typeof adminStore.seedAdminUser !== 'function') return res.status(503).json({ message: 'Not supported' });
    const { username, email, password, role } = req.body;
    if (!username || !email || !password) return res.status(400).json({ message: 'username, email, password required' });
    await adminStore.seedAdminUser({ username, email, password, role: role || 'moderator' });
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ message: 'Failed to create admin', error: e.message }); }
});

app.patch('/api/admin/admins/:adminId/status', requiresAdminSession, async (req, res) => {
  return res.json({ ok: true });
});

// The admin panel intentionally does NOT live at /admin, /admin/login,
// /admin-login, or /bitegit-admin anymore — those were guessable and are now
// dead paths (the catch-all route below just serves the public homepage for
// them, and the static-file block above stops admin-*.html being fetched by
// filename). It lives at ADMIN_PANEL_SECRET_PATH instead. Keep this value out
// of source control in real deployments (move it to an env var); it is
// hardcoded here only because it replaces a previously fully-guessable path.
const ADMIN_PANEL_SECRET_PATH = process.env.ADMIN_PANEL_SECRET_PATH || 'bcx-portal-10fd3834d3c6';

app.get(`/${ADMIN_PANEL_SECRET_PATH}/login`, (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'admin-login.html'));
});

app.get(`/${ADMIN_PANEL_SECRET_PATH}`, async (req, res) => {
  try {
    const cookies = parseCookies(req);
    const legacySessionToken = String(cookies[SESSION_COOKIE_NAME] || '').trim();
    const hasLegacySession = legacySessionToken ? await isSessionValid(legacySessionToken) : false;

    if (!hasLegacySession && adminAuthMiddleware) {
      const accessToken = String(cookies[ADMIN_ACCESS_COOKIE_NAME] || '').trim();
      if (!accessToken) {
        return res.redirect(`/${ADMIN_PANEL_SECRET_PATH}/login`);
      }

      try {
        await adminStore.verifyAdminAccessToken(accessToken);
      } catch (error) {
        return res.redirect(`/${ADMIN_PANEL_SECRET_PATH}/login`);
      }
    } else if (!hasLegacySession && !adminAuthMiddleware) {
      return res.redirect(`/${ADMIN_PANEL_SECRET_PATH}/login`);
    }

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.sendFile(path.join(__dirname, 'public', 'admin-dashboard.html'));
  } catch (error) {
    return res.redirect(`/${ADMIN_PANEL_SECRET_PATH}/login`);
  }
});

app.get(`/${ADMIN_PANEL_SECRET_PATH}/app-config`, requiresAdminSession, (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'admin-app-config.html'));
});

// The page where the admin teaches Bitco AI its answers.
app.get(`/${ADMIN_PANEL_SECRET_PATH}/support-answers`, requiresAdminSession, (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'admin-support-answers.html'));
});

app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.get('/markets', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'market.html'));
});
app.get('/assets', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'assets', 'index.html'));
});
app.get('/chart', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'chart.html'));
});
app.get('/aboutUs', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'about.html'));
});
app.get('/about', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'about.html'));
});
// .html → clean URL redirects for these pages are registered up front,
// before express.static (see HTML_TO_CLEAN_URL near the top of this file) —
// a redirect route placed after express.static never fires, because static
// already matches and serves the raw file first.
const CLEAN_STATIC_PAGES = {
  '/how-to-buy': 'how_to_buy.html',
  '/app-download': 'app_download.html',
  '/referral': 'referral.html',
  '/finance': 'finance.html',
  '/credit-card': 'credit_card.html',
  '/affiliate': 'affiliate.html',
  '/futures-overview': 'futures_overview.html',
  '/gate-markets': 'gate-markets.html',
  '/gate-home': 'gate-home.html',
  '/gate-trade': 'gate-trade.html',
  '/terms': 'terms.html',
  '/privacy': 'privacy.html',
  '/app-home': 'app.html'
};
Object.entries(CLEAN_STATIC_PAGES).forEach(([cleanPath, fileName]) => {
  app.get(cleanPath, (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.sendFile(path.join(__dirname, 'public', fileName));
  });
});

// The old sign-in page: its links now open the current log in and sign up pages.
app.get('/auth', (req, res) => {
  const target = req.query.mode === 'signup' || req.query.mode === 'register' ? '/signup' : '/login';
  const wanted = String(req.query.redirect || req.query.to || '');
  const redirect = /^\/(?![\/\\])/.test(wanted) ? `?redirect=${encodeURIComponent(wanted)}` : '';
  res.redirect(302, target + redirect);
});
app.get('/login', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'bx', 'login.html'));
});
app.get('/merchant', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'bx', 'merchant.html'));
});
app.get('/signup', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'bx', 'signup.html'));
});
// /p2p is the ad list. Posting ads, My Ads, payment methods and the profile live in
// the full P2P app at /p2p-classic. Old links that carried a query go to the page
// that does that job now, so the old ad list is never shown.
app.get('/p2p', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const query = (key) => (typeof req.query[key] === 'string' ? req.query[key].trim() : '');
  if (query('ad')) return res.redirect(302, `/p2p-order-flow?adId=${encodeURIComponent(query('ad'))}`);
  if (query('tab') === 'myads') return res.redirect(302, '/p2p-classic#ads');
  if (query('redirect').startsWith('/p2p')) return res.redirect(302, `/login?redirect=${encodeURIComponent(query('redirect'))}`);
  return res.sendFile(path.join(__dirname, 'public', 'bx', 'p2p.html'));
});
app.get('/p2p-classic', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'p2p.html'));
});

app.get('/settings', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'settings.html'));
});
app.get('/forgot-password', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'forgot-password.html'));
});
app.get('/reset-password', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'forgot-password.html'));
});
app.get('/p2p-order-flow', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'p2p-order-flow.html'));
});
app.get('/p2p-buy', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'p2p-buy.html'));
});
app.get('/wallet', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'wallet.html'));
});
app.get('/p2p-chat', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'p2p-chat.html'));
});
app.get('/p2p-order-history', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'bx', 'orders.html'));
});
app.get('/p2p-sell-flow', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'p2p-sell-flow.html'));
});
app.get('/p2p-user-center', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'p2p-user-center.html'));
});

app.get('/kyc', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'kyc.html'));
});

app.get('/earn', (req, res) => {
  res.redirect('/');
});

app.get('/rewards', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'rewards.html'));
});

app.get('/p2p-appeal', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'p2p-appeal.html'));
});

app.get('/p2p-ratings', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'p2p-ratings.html'));
});

app.get('/chart', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'chart.html'));
});

app.get('/futures', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  return res.sendFile(path.join(__dirname, 'public', 'tradfi.html'));
});

app.get('/trade', (req, res) => {
  return res.redirect('/trade/spot/BTCUSDT');
});

app.get('/trade/:symbol', (req, res) => {
  const sym = String(req.params.symbol || 'BTCUSDT').trim().toUpperCase();
  if (['SPOT', 'PERP', 'FUTURES'].includes(sym)) {
    return res.redirect('/trade/spot/BTCUSDT');
  }
  return res.redirect('/trade/spot/' + sym);
});

app.get('/trade/:market/:symbol', (req, res) => {
  const market = String(req.params.market || '')
    .trim()
    .toLowerCase();
  if (!['spot', 'perp'].includes(market)) {
    return res.redirect('/trade/spot/BTCUSDT');
  }
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  return res.sendFile(path.join(__dirname, 'public', 'trade.html'));
});

app.get('/healthz', (req, res) => {
  // 503 until boot() finished so Render keeps routing to the previous instance during a
  // deploy instead of sending traffic to a half-started server.
  return res.status(persistenceReady ? 200 : 503).json({
    status: persistenceReady ? 'ok' : 'starting',
    ready: persistenceReady,
    db: isDbConnected() ? 'connected' : 'disconnected'
  });
});

app.get('/api/health', (req, res) => {
  return res.status(200).json({ status: 'OK', service: 'bitegit-backend' });
});

// Keep social feed live even before full boot/module registration completes.
app.get('/api/social/feed', async (req, res, next) => {
  if (socialFeedService) {
    return next();
  }
  try {
    await socialFeedBootstrapInitPromise;
    const authUser = await getP2PUserFromRequest(req).catch(() => null);
    const feed = await socialFeedBootstrapService.getFeed({
      tab: req.query?.tab,
      page: req.query?.page,
      pageSize: req.query?.pageSize,
      authUser
    });
    return res.json({
      success: true,
      source: 'bootstrap-fallback',
      ...feed
    });
  } catch (error) {
    return res.status(503).json({
      success: false,
      message: String(error?.message || 'Social feed temporarily unavailable.'),
      code: 'SOCIAL_FEED_BOOTSTRAP_ERROR'
    });
  }
});

app.get('/api/social/suggested-creators', async (req, res, next) => {
  if (socialFeedService) {
    return next();
  }
  try {
    await socialFeedBootstrapInitPromise;
    const authUser = await getP2PUserFromRequest(req).catch(() => null);
    const items = await socialFeedBootstrapService.getSuggestedCreators({
      limit: req.query?.limit,
      authUser
    });
    return res.json({
      success: true,
      source: 'bootstrap-fallback',
      items
    });
  } catch (error) {
    return res.status(503).json({
      success: false,
      message: String(error?.message || 'Suggested creators temporarily unavailable.'),
      code: 'SOCIAL_CREATOR_BOOTSTRAP_ERROR'
    });
  }
});

app.get('/api/social/copy-traders', async (req, res, next) => {
  if (socialFeedService) {
    return next();
  }
  try {
    await socialFeedBootstrapInitPromise;
    const items = await socialFeedBootstrapService.getCopyTraders({
      limit: req.query?.limit
    });
    return res.json({
      success: true,
      source: 'bootstrap-fallback',
      items
    });
  } catch (error) {
    return res.status(503).json({
      success: false,
      message: String(error?.message || 'Copy traders temporarily unavailable.'),
      code: 'SOCIAL_TRADER_BOOTSTRAP_ERROR'
    });
  }
});

app.post('/api/social/creators/:creatorId/follow', async (req, res, next) => {
  if (socialFeedService) {
    return next();
  }
  try {
    await socialFeedBootstrapInitPromise;
    const authUser = await getP2PUserFromRequest(req).catch(() => null);
    if (!authUser) {
      return res.status(401).json({
        success: false,
        message: 'Login required to follow creators.',
        code: 'AUTH_REQUIRED'
      });
    }
    const result = await socialFeedBootstrapService.followCreator({
      authUser,
      creatorId: req.params.creatorId
    });
    return res.json({
      success: true,
      source: 'bootstrap-fallback',
      ...result
    });
  } catch (error) {
    return res.status(503).json({
      success: false,
      message: String(error?.message || 'Unable to follow creator right now.'),
      code: 'SOCIAL_FOLLOW_BOOTSTRAP_ERROR'
    });
  }
});

if (ENABLE_DEV_TEST_ROUTES) {
  app.get('/api/test/encryption', (req, res) => {
    try {
      const input = String(req.query.text || 'test-message');
      const encrypted = encryptText(input);
      const decrypted = decryptText(encrypted);

      return res.status(200).json({
        status: 'ok',
        input,
        encrypted,
        decrypted
      });
    } catch (error) {
      return res.status(500).json({
        status: 'error',
        message: String(error?.message || 'Encryption test failed')
      });
    }
  });
}

function registerShutdownHandlers() {
  ['SIGINT', 'SIGTERM'].forEach((signal) => {
    process.on(signal, () => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      console.log(`${signal} received, shutting down HTTP server...`);

      if (bootRetryTimer) {
        clearTimeout(bootRetryTimer);
        bootRetryTimer = null;
      }

      if (p2pExpirySweepTimer) {
        clearInterval(p2pExpirySweepTimer);
        p2pExpirySweepTimer = null;
      }

      if (monitoringSweepTimer) {
        clearInterval(monitoringSweepTimer);
        monitoringSweepTimer = null;
      }

      // Render allows 30 s after SIGTERM before it kills the process.
      const forceExitTimer = setTimeout(() => {
        console.log(`Shutdown timeout reached with ${activeWork.count()} write(s) running. Forcing process exit.`);
        process.exit(0);
      }, 28000);
      if (typeof forceExitTimer.unref === 'function') {
        forceExitTimer.unref();
      }

      const finalizeShutdown = async () => {
        const closeTasks = [];

        if (userCenterStore && typeof userCenterStore.close === 'function') {
          closeTasks.push(
            userCenterStore.close().then(() => {
              console.log('[user-center] MySQL store closed.');
            })
          );
        }
        if (socialFeedStore && typeof socialFeedStore.close === 'function') {
          closeTasks.push(
            socialFeedStore.close().then(() => {
              console.log('[social-feed] MySQL store closed.');
            })
          );
        }
        if (otpAuthStore && typeof otpAuthStore.close === 'function') {
          closeTasks.push(
            otpAuthStore.close().then(() => {
              console.log('[auth-otp] MySQL store closed.');
            })
          );
        }

        let mongoClient = null;
        try {
          mongoClient = getMongoClient();
        } catch (error) {
          mongoClient = null;
        }
        if (mongoClient && typeof mongoClient.close === 'function') {
          closeTasks.push(
            mongoClient.close().then(() => {
              console.log('MongoDB client closed.');
            })
          );
        }

        await Promise.allSettled(closeTasks);
        clearTimeout(forceExitTimer);
        console.log('Shutdown complete.');
        process.exit(0);
      };

      if (!httpServer) {
        finalizeShutdown().catch(() => process.exit(0));
        return;
      }

      // No new connections. Live order streams never end by themselves, so what is waited for is the
      // writing: once none is running, the database can be closed.
      httpServer.close();
      activeWork.idle(25000)
        .then((done) => {
          console.log(done ? 'No writes running.' : `${activeWork.count()} write(s) still running after 25 s.`);
          return finalizeShutdown();
        })
        .catch(() => process.exit(0));
    });
  });
}

async function boot() {
  try {
    if (!httpServer) {
      httpServer = app.listen(PORT, '0.0.0.0', () => {
        console.log(`Server running on port ${PORT}`);
      });
      registerShutdownHandlers();
    }

    validateStartupConfig();
    tokenService.ensureJwtSecret();
    const mongoConfig = getMongoConfig();
    console.log(`MongoDB target URI: ${mongoConfig.maskedUri}`);
    console.log('Environment loader: dotenv');

    await connectToMongo();
    const collections = getCollections();
    repos = createRepositories(collections);
    auditLogService = createAuditLogService(collections);
    authEmailService = createAuthEmailService();
    p2pEmailService = createP2PEmailService();
    app.set('authEmailService', authEmailService);
    app.set('p2pEmailService', p2pEmailService);
    logEmailProviderRuntimeEnv();
    walletService = createWalletService(collections, getMongoClient(), {
      hooks: {
        afterOperation: async (payload) => {
          await auditLogService.safeLog({
            userId: String(payload?.userId || '').trim(),
            action: String(payload?.operation || 'wallet_operation_success').trim(),
            ipAddress: '',
            metadata: {
              success: true,
              amount: Number(payload?.amount || 0),
              referenceId: String(payload?.referenceId || '').trim(),
              counterpartyUserId: String(payload?.counterpartyUserId || '').trim(),
              ...((payload?.metadata && typeof payload.metadata === 'object') ? payload.metadata : {})
            }
          });
        },
        onOperationError: async (payload, error) => {
          await auditLogService.safeLog({
            userId: String(payload?.userId || '').trim(),
            action: String(payload?.operation || 'wallet_operation_failed').trim(),
            ipAddress: '',
            metadata: {
              success: false,
              amount: Number(payload?.amount || 0),
              referenceId: String(payload?.referenceId || '').trim(),
              counterpartyUserId: String(payload?.counterpartyUserId || '').trim(),
              errorCode: String(error?.code || 'WALLET_ERROR'),
              errorMessage: String(error?.message || 'Wallet operation failed')
            }
          });
        }
      }
    });
    p2pOrderExpiryService = createP2POrderExpiryService({ walletService });

    // Load merchant applications from MongoDB into in-memory map
    try {
      const savedApps = await collections.merchantApplications.find({}).toArray();
      for (const doc of savedApps) {
        merchantApplications.set(doc.id, doc);
        const num = parseInt(String(doc.id || '').replace('MRC-', ''), 10);
        if (!isNaN(num) && num >= merchantAppCounter) merchantAppCounter = num + 1;
      }
      console.log(`[merchants] loaded ${savedApps.length} applications from MongoDB`);
    } catch (e) {
      console.error('[merchants] failed to load from MongoDB:', e.message);
    }

    // Run expireOrders in background every 30 seconds — NOT on each request
    setInterval(async () => {
      if (shuttingDown) return;
      try { await activeWork.track(walletService.expireOrders()); } catch(e) { /* ignore */ }
    }, 30 * 1000);
    // Run once immediately on boot
    activeWork.track(walletService.expireOrders()).catch(() => {});

    setInterval(warmOfferBooks, 30 * 1000);
    warmOfferBooks();

    authMiddleware = createAuthMiddleware({
      verifyAccessToken: tokenService.verifyAccessToken,
      resolveLegacyUser: async (req) => {
        const legacyUser = await getP2PUserFromRequest(req);
        if (!legacyUser) {
          return null;
        }
        return {
          ...legacyUser,
          role: tokenService.normalizeRole(legacyUser.role || 'USER')
        };
      },
      resolveLegacyAdminSession: async (req) => {
        const cookies = parseCookies(req);
        const legacyToken = cookies[SESSION_COOKIE_NAME];
        return isSessionValid(legacyToken);
      }
    });

    const otpAuthConfig = readAuthOtpConfig();
    const geetestService = createGeetestService(otpAuthConfig.geetest);

    registerAuthRoutes(app, {
      repos,
      walletService,
      authMiddleware,
      tokenService,
      buildP2PUserFromEmail,
      createLegacyP2PUserSession: createP2PUserSession,
      setCookie,
      clearCookie,
      cookieNames: {
        accessToken: P2P_ACCESS_COOKIE_NAME,
        refreshToken: P2P_REFRESH_COOKIE_NAME,
        legacyP2PSession: P2P_USER_COOKIE_NAME
      },
      p2pUserTtlMs: P2P_USER_TTL_MS,
      auditLogService,
      authEmailService,
      collections,
      captchaVerifier: geetestService,
      otpTtlMs: SIGNUP_OTP_TTL_MS,
      enableLegacyOtpEndpoints: false,
      onLoginSuccess: async ({ user, ipAddress, userAgent }) => {
        if (!userCenterService) {
          return;
        }
        await userCenterService.recordLoginEvent(user, {
          ip: ipAddress,
          device: userAgent
        });
      }
    });

    const buildFallbackOtpAuthService = () =>
      createRepoFallbackOtpAuthService({
        repos,
        tokenService,
        geetestService,
        authEmailService,
        buildP2PUserFromEmail,
        otpConfig: otpAuthConfig.otp
      });

    if (otpAuthConfig.mysql && otpAuthConfig.mysql.enabled) {
      try {
        otpAuthStore = createMySqlAuthStore(otpAuthConfig.mysql);
        await otpAuthStore.initialize();
        const otpEmailService = createOtpEmailService(otpAuthConfig.smtp);
        otpAuthService = createOtpAuthService({
          store: otpAuthStore,
          geetestService,
          emailService: otpEmailService,
          tokenService,
          otpConfig: otpAuthConfig.otp
        });
        console.log('[auth-otp] Modular OTP auth enabled with MySQL + Geetest + SMTP');
      } catch (error) {
        otpAuthStore = null;
        otpAuthService = buildFallbackOtpAuthService();
        console.error(
          '[auth-otp] MySQL initialization failed. Falling back to repository OTP auth:',
          error?.message || error
        );
      }
    } else {
      otpAuthService = buildFallbackOtpAuthService();
      console.log('[auth-otp] MySQL config missing; fallback OTP auth enabled with repository store + Geetest + SMTP.');
    }

    registerOtpAuthRoutes(app, {
      otpAuthService,
      setCookie,
      tokenService,
      cookieNames: otpAuthConfig.cookieNames,
      isProduction: IS_PRODUCTION,
      onLoginSuccess: async ({ user, ipAddress, userAgent }) => {
        if (!userCenterService) {
          return;
        }
        await userCenterService.recordLoginEvent(user, {
          ip: ipAddress,
          device: userAgent
        });
      }
    });

    const userCenterConfig = readUserCenterConfig();
    if (userCenterConfig.mysql && userCenterConfig.mysql.enabled) {
      try {
        userCenterStore = createUserCenterStore(userCenterConfig.mysql);
        await userCenterStore.initialize();
        userCenterService = createUserCenterService({
          store: userCenterStore,
          config: userCenterConfig.app
        });
        console.log('[user-center] Modular User Center enabled');
      } catch (error) {
        userCenterStore = null;
        userCenterService = null;
        console.error(
          '[user-center] MySQL initialization failed. User Center APIs will run in degraded mode (503):',
          error?.message || error
        );
      }
    } else {
      console.log('[user-center] MySQL config missing; User Center APIs will return 503.');
    }

    registerUserCenterRoutes(app, {
      requiresP2PUser,
      userCenterService
    });

    const socialFeedConfig = readSocialFeedConfig();
    async function enableSocialFeedFallback(reason) {
      socialFeedStore = createSocialFeedFallbackStore();
      await socialFeedStore.initialize();
      socialFeedService = createSocialFeedService({
        store: socialFeedStore,
        config: socialFeedConfig.app
      });
      console.warn(`[social-feed] ${reason}. Using in-memory fallback store for live feed APIs.`);
    }

    if (socialFeedConfig.mysql && socialFeedConfig.mysql.enabled) {
      try {
        socialFeedStore = createSocialFeedStore(socialFeedConfig.mysql);
        await socialFeedStore.initialize();
        socialFeedService = createSocialFeedService({
          store: socialFeedStore,
          config: socialFeedConfig.app
        });
        console.log('[social-feed] Social feed module enabled');
      } catch (error) {
        console.error(
          '[social-feed] MySQL initialization failed:',
          error?.message || error
        );
        await enableSocialFeedFallback('MySQL store unavailable');
      }
    } else {
      await enableSocialFeedFallback('MySQL config missing');
    }

    registerSocialFeedRoutes(app, {
      socialFeedService,
      requiresP2PUser,
      getP2PUserFromRequest,
      requiresAdminSession
    });

    registerAppMetaRoutes(app, {
      requiresAdminSession,
      getCollections
    });

    registerAppUsageRoutes(app, {
      requiresAdminSession,
      getCollections
    });

    registerSupportAnswerRoutes(app, {
      requiresAdminSession,
      getCollections
    });

    p2pOrderController = createP2POrderController({
      repos,
      walletService,
      orderTtlMs: P2P_ORDER_TTL_MS,
      p2pEmailService,
      broadcastUserEvent
    });
    // Up to 2 active orders per user — e.g. one order stuck in a dispute
    // shouldn't stop them placing another.
    app.post('/api/p2p/orders', requiresP2PUser, async (req, res, next) => {
      // Prevent a buyer from placing a new order once they have 2 already in progress.
      // Uses correct field names (buyerUserId) and excludes expired orders.
      try {
        const userId = String(req.p2pUser?.id || '').trim();
        if (userId) {
          const cols = getCollections();
          const now = Date.now();
          const adId = String(req.body.adId || req.body.offerId || '').trim();
          const [activeCount, offer, profile] = await Promise.all([
            cols.p2pOrders.countDocuments({
              buyerUserId: userId,
              status: { $in: ['CREATED', 'PAYMENT_SENT', 'PAID'] },
              expiresAt: { $gt: now }
            }),
            adId ? cols.p2pOffers.findOne({ id: adId }) : null,
            adId ? cols.adminUserProfiles.findOne({ userId }) : null
          ]);
          if (activeCount >= 2) {
            return res.status(400).json({ success: false, message: 'You already have 2 active orders. Complete or cancel one first.' });
          }

          // Per-user admin toggle, on the *action* side (not just ad posting):
          // taking a SELL ad makes you the buyer, taking a BUY ad makes you
          // the seller in this trade — check the restriction that matches
          // what the current user would actually be doing.
          if (adId) {
            const offerType = String(offer?.type || '').trim().toUpperCase();
            if (offerType === 'SELL' || offerType === 'BUY') {
              if (offerType === 'SELL' && profile?.buyRestricted === true) {
                return res.status(403).json({ success: false, message: 'You cannot buy on P2P right now. Contact support if you believe this is a mistake.', code: 'BUY_RESTRICTED' });
              }
              if (offerType === 'BUY' && profile?.sellRestricted === true) {
                return res.status(403).json({ success: false, message: 'You cannot sell on P2P right now. Contact support if you believe this is a mistake.', code: 'SELL_RESTRICTED' });
              }
            }
          }
        }
      } catch (_) {}
      next();
    });

    registerP2POrderRoutes(app, {
      requiresP2PUser,
      controller: p2pOrderController
    });

    pushService = createPushNotificationService({ getCollections });
    registerPushRoutes(app, {
      requiresP2PUser,
      pushService
    });

    adminStore = createAdminStore({
      collections,
      repos,
      walletService,
      tokenService,
      isDbConnected
    });

    adminAuthMiddleware = createAdminAuthMiddleware({
      adminStore,
      cookieNames: {
        accessToken: ADMIN_ACCESS_COOKIE_NAME,
        refreshToken: ADMIN_REFRESH_COOKIE_NAME
      }
    });

    adminControllers = createAdminControllers({
      adminStore,
      auth: adminAuthMiddleware,
      repos,
      setCookie,
      clearCookie,
      cookieNames: {
        accessToken: ADMIN_ACCESS_COOKIE_NAME,
        refreshToken: ADMIN_REFRESH_COOKIE_NAME
      },
      userCookieNames: {
        accessToken: P2P_ACCESS_COOKIE_NAME,
        refreshToken: P2P_REFRESH_COOKIE_NAME,
        legacyP2PSession: P2P_USER_COOKIE_NAME
      },
      tokenService,
      buildP2PUserFromEmail,
      createLegacyP2PUserSession: createP2PUserSession,
      p2pUserTtlMs: P2P_USER_TTL_MS
    });

    registerAdminRoutes(app, {
      adminStore,
      adminAuthMiddleware,
      adminControllers,
      auditLogService,
      collections
    });

    app.get('/api/site-content/:key', async (req, res) => {
      try {
        const content = await adminStore.getSiteContent(req.params.key);
        res.set('Cache-Control', 'public, max-age=60');
        if (!content) {
          return res.status(404).json({ content: null });
        }
        return res.json({ content });
      } catch (err) {
        return res.status(500).json({ content: null });
      }
    });

    const extendedStore = createAdminExtendedStore({ collections });
    registerAdminExtendedRoutes(app, {
      adminStore,
      extendedStore,
      adminAuthMiddleware
    });

    await repos.ensureIndexes();
    await adminStore.ensureIndexes();
    console.log('MongoDB indexes ensured');

    const migration = await repos.migrateLegacyLeadsJsonOnce(dataFile);
    if (migration.migrated) {
      console.log(`Legacy leads migration completed. Imported ${migration.imported || 0} rows.`);
    } else {
      console.log(`Legacy leads migration skipped (${migration.reason || 'n/a'}).`);
    }

    await repos.ensureSeedOffers([]);

    await adminStore.ensureDefaults();
    const enableDemoSeedData =
      String(process.env.ENABLE_DEMO_SEED_DATA || '')
        .trim()
        .toLowerCase() === 'true';
    if (enableDemoSeedData) {
      await adminStore.ensureDemoSupportTicket();
    }
    const seededAdmin = await adminStore.seedAdminUser({
      username: ADMIN_SEED_USERNAME,
      email: ADMIN_SEED_EMAIL,
      password: ADMIN_PASSWORD,
      role: ADMIN_SEED_ROLE,
      forcePasswordSync:
        String(process.env.ADMIN_FORCE_PASSWORD_SYNC || '')
          .trim()
          .toLowerCase() === 'true',
      forceRoleSync:
        String(process.env.ADMIN_FORCE_ROLE_SYNC || '')
          .trim()
          .toLowerCase() === 'true',
      forceActivate:
        String(process.env.ADMIN_FORCE_ACTIVATE || '')
          .trim()
          .toLowerCase() === 'true'
    });
    if (seededAdmin) {
      console.log(`Admin seed ensured for ${seededAdmin.email} (${seededAdmin.role})`);
    }

    app.use(apiNotFoundHandler);

    app.get('*', (req, res) => {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.sendFile(path.join(__dirname, 'public', 'index.html'));
    });

    app.use(errorHandler);

    if (p2pExpirySweepTimer) {
      clearInterval(p2pExpirySweepTimer);
    }
    p2pExpirySweepTimer = setInterval(async () => {
      try {
        if (shuttingDown) return;
        const result = await activeWork.track(p2pOrderExpiryService.runExpirySweep());
        if (result.cancelledCount > 0) {
          console.log(`Auto-cancelled expired P2P orders: ${result.cancelledCount}`);
        }
      } catch (error) {
        console.error('Failed to run P2P expiry sweep:', error.message);
      }
    }, P2P_EXPIRY_SWEEP_INTERVAL_MS);
    if (typeof p2pExpirySweepTimer.unref === 'function') {
      p2pExpirySweepTimer.unref();
    }

    const monitoringService = createMonitoringService({
      withdrawalRequests: getCollections().withdrawalRequests,
      walletFailures: getCollections().walletFailures,
      alertService: crashAlertService
    });
    if (monitoringSweepTimer) {
      clearInterval(monitoringSweepTimer);
    }
    monitoringSweepTimer = setInterval(async () => {
      try {
        await monitoringService.runMonitoringSweep();
      } catch (error) {
        console.error('Failed to run monitoring sweep:', error.message);
      }
    }, MONITORING_SWEEP_INTERVAL_MS);
    if (typeof monitoringSweepTimer.unref === 'function') {
      monitoringSweepTimer.unref();
    }

    persistenceReady = true;
    console.log(`MongoDB connected to ${mongoConfig.dbName}`);
  } catch (error) {
    console.error('Failed to start server:', error.message);
    if (!IS_PRODUCTION && error.stack) {
      console.error(error.stack);
    }

    if (!persistenceReady && !bootRetryTimer) {
      bootRetryTimer = setTimeout(() => {
        bootRetryTimer = null;
        boot().catch((bootError) => {
          console.error('Boot retry failed:', bootError?.message || bootError);
        });
      }, 15000);
      if (typeof bootRetryTimer.unref === 'function') {
        bootRetryTimer.unref();
      }
      console.log('Will retry startup in 15 seconds...');
    }
  }
}

boot();

