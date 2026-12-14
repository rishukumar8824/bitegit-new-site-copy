const crypto = require('crypto');
const { decryptText, decryptMediaToDataUrl } = require('../../lib/crypto-utils');
const { orderChatCacheFor } = require('../../lib/order-chat-cache');

const ADMIN_ROLES = ['SUPER_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN', 'COMPLIANCE_ADMIN'];
const USER_STATUSES = ['ACTIVE', 'FROZEN', 'BANNED'];
const WITHDRAWAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];
const DEPOSIT_STATUSES = ['PENDING', 'COMPLETED', 'REJECTED'];
const USDT_NETWORKS = ['TRC20', 'ERC20', 'BEP20'];

function toDate(value, fallback = Date.now()) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return new Date(fallback);
  }
  return parsed;
}

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return parsed;
}

function getAvailableBalance(wallet) {
  if (!wallet) {
    return 0;
  }
  if (wallet.availableBalance !== undefined && wallet.availableBalance !== null) {
    return toNumber(wallet.availableBalance, 0);
  }
  return toNumber(wallet.balance, 0);
}

function makeId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function parsePagination(query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

function normalizeAdminRole(role) {
  const normalized = String(role || '').trim().toUpperCase();
  if (ADMIN_ROLES.includes(normalized)) {
    return normalized;
  }
  return 'SUPER_ADMIN';
}

function normalizeUserStatus(status) {
  const normalized = String(status || '').trim().toUpperCase();
  if (USER_STATUSES.includes(normalized)) {
    return normalized;
  }
  return 'ACTIVE';
}

function normalizeWithdrawalStatus(status) {
  const normalized = String(status || '').trim().toUpperCase();
  if (WITHDRAWAL_STATUSES.includes(normalized)) {
    return normalized;
  }
  return 'PENDING';
}

function normalizeDepositDecision(decision) {
  const normalized = String(decision || '').trim().toUpperCase();
  if (['APPROVE', 'APPROVED', 'COMPLETED', 'CONFIRMED', 'CREDITED'].includes(normalized)) {
    return 'COMPLETED';
  }
  if (['REJECT', 'REJECTED', 'FAILED'].includes(normalized)) {
    return 'REJECTED';
  }
  if (DEPOSIT_STATUSES.includes(normalized)) {
    return normalized;
  }
  return '';
}

function normalizeNetwork(rawNetwork) {
  const normalized = String(rawNetwork || '')
    .trim()
    .toUpperCase();
  if (USDT_NETWORKS.includes(normalized)) {
    return normalized;
  }
  return '';
}

function sanitizeAddress(value) {
  const address = String(value || '').trim();
  if (!address) {
    return '';
  }
  if (address.length < 6 || address.length > 256) {
    throw new Error('Address format is invalid');
  }
  return address;
}

function toAdminWithdrawalStatus(status) {
  const normalized = String(status || '').trim().toUpperCase();
  if (['APPROVED', 'SENT', 'COMPLETED', 'SUCCESS'].includes(normalized)) {
    return 'APPROVED';
  }
  if (['REJECTED', 'CANCELLED', 'CANCELED', 'FAILED'].includes(normalized)) {
    return 'REJECTED';
  }
  return 'PENDING';
}

function walletWithdrawalToAdminDoc(row = {}) {
  const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const requestId = String(row.requestId || row.id || '').trim();
  const currency = String(row.currency || row.coin || 'USDT').trim().toUpperCase();
  const address = String(row.address || row.toAddress || row.to || '').trim();

  return {
    id: requestId,
    requestId,
    userId: String(row.userId || '').trim(),
    username: String(row.username || metadata.username || '').trim(),
    coin: currency,
    currency,
    amount: toNumber(row.amount, 0),
    network: normalizeNetwork(row.network || metadata.network) || '',
    address,
    toAddress: address,
    status: toAdminWithdrawalStatus(row.status),
    fee: toNumber(row.fee || metadata.fee, 0),
    source: String(metadata.source || row.source || 'assets_withdrawal').trim(),
    createdAt: row.createdAt ? toDate(row.createdAt) : new Date(),
    updatedAt: row.updatedAt ? toDate(row.updatedAt) : new Date(),
    processedAt: row.processedAt ? toDate(row.processedAt) : null
  };
}

function createEmptyNetworkMap() {
  return USDT_NETWORKS.reduce((acc, network) => {
    acc[network] = '';
    return acc;
  }, {});
}

function createDefaultConfirmationsMap() {
  return {
    TRC20: 20,
    ERC20: 12,
    BEP20: 15
  };
}

function normalizeSupportedNetworks(rawNetworks) {
  if (!Array.isArray(rawNetworks)) {
    return [...USDT_NETWORKS];
  }

  const unique = new Set();
  for (const rawNetwork of rawNetworks) {
    const network = normalizeNetwork(rawNetwork);
    if (network) {
      unique.add(network);
    }
  }

  return Array.from(unique);
}

function normalizeDepositAddresses(rawAddresses = {}) {
  const source = rawAddresses && typeof rawAddresses === 'object' ? rawAddresses : {};
  const output = createEmptyNetworkMap();

  for (const network of USDT_NETWORKS) {
    output[network] = sanitizeAddress(source[network]);
  }

  return output;
}

function normalizeMinDepositConfirmations(rawMap = {}) {
  const source = rawMap && typeof rawMap === 'object' ? rawMap : {};
  const defaults = createDefaultConfirmationsMap();
  const result = { ...defaults };

  for (const network of USDT_NETWORKS) {
    const rawValue = Number(source[network]);
    if (Number.isFinite(rawValue) && rawValue > 0) {
      result[network] = Math.max(1, Math.round(rawValue));
    }
  }

  return result;
}

function normalizeWalletConfigDoc(doc = {}) {
  const coin = String(doc.coin || '').trim().toUpperCase();
  const isUsdt = coin === 'USDT';
  const supportedNetworksRaw = normalizeSupportedNetworks(doc.supportedNetworks);
  const supportedNetworks = isUsdt ? (supportedNetworksRaw.length > 0 ? supportedNetworksRaw : [...USDT_NETWORKS]) : [];
  const depositAddresses = isUsdt ? normalizeDepositAddresses(doc.depositAddresses || {}) : {};
  const minDepositConfirmations = isUsdt ? normalizeMinDepositConfirmations(doc.minDepositConfirmations || {}) : {};

  const defaultNetwork = isUsdt ? normalizeNetwork(doc.defaultNetwork) || supportedNetworks[0] || 'TRC20' : '';

  return {
    coin,
    withdrawalsEnabled: Boolean(doc.withdrawalsEnabled !== false),
    depositsEnabled: Boolean(doc.depositsEnabled !== false),
    networkFee: toNumber(doc.networkFee, 0),
    minWithdrawal: toNumber(doc.minWithdrawal, 0),
    maxWithdrawal: toNumber(doc.maxWithdrawal, 0),
    supportedNetworks,
    defaultNetwork,
    depositAddresses,
    minDepositConfirmations,
    updatedAt: doc.updatedAt || null
  };
}

function buildDefaultWalletConfig(coin) {
  const normalizedCoin = String(coin || '').trim().toUpperCase();
  const isUsdt = normalizedCoin === 'USDT';

  return normalizeWalletConfigDoc({
    coin: normalizedCoin,
    withdrawalsEnabled: true,
    depositsEnabled: true,
    networkFee: isUsdt ? 1 : 0,
    minWithdrawal: isUsdt ? 10 : 0,
    maxWithdrawal: isUsdt ? 100000 : 0,
    supportedNetworks: isUsdt ? USDT_NETWORKS : [],
    defaultNetwork: isUsdt ? 'TRC20' : '',
    depositAddresses: isUsdt ? createEmptyNetworkMap() : {},
    minDepositConfirmations: isUsdt ? createDefaultConfirmationsMap() : {}
  });
}

function makeP2PUserId(email) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const userHash = crypto.createHash('sha1').update(normalizedEmail).digest('hex').slice(0, 16);
  return `usr_${userHash}`;
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim().toLowerCase());
}

function normalizeAdminUsername(rawUsername, fallbackEmail = '') {
  const candidateFromEmail = String(fallbackEmail || '').trim().toLowerCase().split('@')[0] || '';
  const normalized = String(rawUsername || candidateFromEmail || 'admin')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 32);

  if (normalized.length >= 3) {
    return normalized;
  }

  return 'admin';
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeAdmin(admin) {
  if (!admin) {
    return null;
  }
  return {
    id: String(admin.id || '').trim(),
    email: String(admin.email || '').trim().toLowerCase(),
    username: normalizeAdminUsername(admin.username, admin.email),
    role: normalizeAdminRole(admin.role),
    status: String(admin.status || 'ACTIVE').trim().toUpperCase(),
    twoFactorEnabled: Boolean(admin.twoFactor?.enabled),
    createdAt: admin.createdAt ? toDate(admin.createdAt).toISOString() : null,
    updatedAt: admin.updatedAt ? toDate(admin.updatedAt).toISOString() : null,
    lastLoginAt: admin.lastLoginAt ? toDate(admin.lastLoginAt).toISOString() : null
  };
}

function normalizeAdminAppealDetails(rawAppeal = {}) {
  const payload = rawAppeal && typeof rawAppeal === 'object' ? rawAppeal : {};
  const attachments = Array.isArray(payload.attachments)
    ? payload.attachments.map((item, index) => ({
        id: String(item?.id || `appeal_file_${index}`),
        name: String(item?.name || `Attachment ${index + 1}`),
        dataUrl: String(item?.dataUrl || item?.imageUrl || item?.imageBase64 || '').trim(),
        uploadedAt: item?.uploadedAt || null
      }))
    : [];

  return {
    type: String(payload.type || '').trim(),
    reason: String(payload.reason || '').trim(),
    attachments: attachments.filter((item) => item.dataUrl),
    submittedAt: payload.submittedAt || null,
    submittedBy: payload.submittedBy && typeof payload.submittedBy === 'object' ? payload.submittedBy : {},
    orderSnapshot: payload.orderSnapshot && typeof payload.orderSnapshot === 'object' ? payload.orderSnapshot : {}
  };
}

function getDefaultPlatformSettings() {
  return {
    siteName: 'Bitegit Exchange',
    logoUrl: '',
    maintenanceMode: false,
    announcementBanner: '',
    referralCommissionPercent: 10,
    signupBonusUsdt: 0,
    smtpHost: '',
    smtpPort: 587,
    smtpUser: '',
    smtpSecure: false,
    features: {
      spotEnabled: true,
      p2pEnabled: true,
      walletEnabled: true,
      referralsEnabled: true,
      supportEnabled: true
    },
    globalTradingFees: {
      maker: 0.001,
      taker: 0.001
    },
    compliance: {
      requireKycBeforeWithdrawal: false,
      amlRiskThreshold: 75
    }
  };
}

function createAdminStore({ collections, repos, walletService, tokenService, isDbConnected }) {
  const {
    adminUsers,
    adminUserProfiles,
    adminSessionsV2,
    adminRefreshTokens,
    adminAuditLogs,
    adminLoginHistory,
    adminPlatformSettings,
    siteContent,
    adminSupportTickets,
    adminWalletConfig,
    adminHotWallets,
    adminWithdrawals,
    adminDeposits,
    adminSpotPairs,
    adminP2PConfig,
    adminComplianceFlags,
    adminApiLogs,
    adminKycDocuments,
    p2pCredentials,
    p2pKycRequests,
    p2pKycMedia,
    p2pUserSessions,
    wallets,
    withdrawalRequests,
    p2pOffers,
    p2pOrders,
    tradeOrders,
    p2pAdminRates
  } = collections;

  async function ensureIndexes() {
    await Promise.all([
      adminUsers.createIndex({ id: 1 }, { unique: true }),
      adminUsers.createIndex({ email: 1 }, { unique: true }),
      adminUsers.createIndex({ username: 1 }),
      adminUsers.createIndex({ role: 1 }),
      adminSessionsV2.createIndex({ id: 1 }, { unique: true }),
      adminSessionsV2.createIndex({ adminId: 1 }),
      adminSessionsV2.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      adminRefreshTokens.createIndex({ tokenHash: 1 }, { unique: true }),
      adminRefreshTokens.createIndex({ adminId: 1 }, { unique: true }),
      adminRefreshTokens.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      adminLoginHistory.createIndex({ createdAt: -1 }),
      adminAuditLogs.createIndex({ createdAt: -1 }),
      adminAuditLogs.createIndex({ adminId: 1, createdAt: -1 }),
      adminApiLogs.createIndex({ createdAt: -1 }),
      adminUserProfiles.createIndex({ userId: 1 }, { unique: true }),
      adminKycDocuments.createIndex({ userId: 1 }, { unique: true }),
      adminSupportTickets.createIndex({ id: 1 }, { unique: true }),
      adminSupportTickets.createIndex({ status: 1, updatedAt: -1 }),
      adminWalletConfig.createIndex({ coin: 1 }, { unique: true }),
      adminHotWallets.createIndex({ coin: 1 }, { unique: true }),
      adminWithdrawals.createIndex({ id: 1 }, { unique: true }),
      adminWithdrawals.createIndex({ status: 1, createdAt: -1 }),
      adminDeposits.createIndex({ id: 1 }, { unique: true }),
      adminDeposits.createIndex({ createdAt: -1 }),
      // speed only: a failure here must not stop the server from starting
      adminDeposits.createIndex({ userId: 1, createdAt: -1 }).catch((error) => console.warn('[indexes] admin_deposits:', error.message)),
      adminSpotPairs.createIndex({ symbol: 1 }, { unique: true }),
      adminComplianceFlags.createIndex({ id: 1 }, { unique: true }),
      adminComplianceFlags.createIndex({ createdAt: -1 }),
      adminP2PConfig.createIndex({ key: 1 }, { unique: true })
    ]);
  }

  async function ensureDefaults() {
    const settings = getDefaultPlatformSettings();
    await adminPlatformSettings.updateOne(
      { key: 'global' },
      {
        $setOnInsert: {
          key: 'global',
          value: settings,
          updatedBy: 'system',
          updatedAt: new Date()
        }
      },
      { upsert: true }
    );

    const spotPairsCount = await adminSpotPairs.countDocuments({});
    if (spotPairsCount === 0) {
      await adminSpotPairs.insertMany([
        { symbol: 'BTCUSDT', enabled: true, makerFee: 0.001, takerFee: 0.001, pricePrecision: 2, updatedAt: new Date() },
        { symbol: 'ETHUSDT', enabled: true, makerFee: 0.001, takerFee: 0.001, pricePrecision: 2, updatedAt: new Date() },
        { symbol: 'SOLUSDT', enabled: true, makerFee: 0.001, takerFee: 0.001, pricePrecision: 3, updatedAt: new Date() },
        { symbol: 'BNBUSDT', enabled: true, makerFee: 0.001, takerFee: 0.001, pricePrecision: 2, updatedAt: new Date() }
      ]);
    }

    const hotWalletCount = await adminHotWallets.countDocuments({});
    if (hotWalletCount === 0) {
      await adminHotWallets.insertMany([
        { coin: 'USDT', balance: 250000, network: 'TRC20', updatedAt: new Date() },
        { coin: 'BTC', balance: 42.5, network: 'BTC', updatedAt: new Date() },
        { coin: 'ETH', balance: 1330.22, network: 'ERC20', updatedAt: new Date() }
      ]);
    }

    const walletConfigCount = await adminWalletConfig.countDocuments({});
    if (walletConfigCount === 0) {
      await adminWalletConfig.insertMany([
        {
          coin: 'USDT',
          withdrawalsEnabled: true,
          depositsEnabled: true,
          networkFee: 1,
          minWithdrawal: 10,
          maxWithdrawal: 100000,
          supportedNetworks: [...USDT_NETWORKS],
          defaultNetwork: 'TRC20',
          depositAddresses: createEmptyNetworkMap(),
          minDepositConfirmations: createDefaultConfirmationsMap(),
          updatedAt: new Date()
        },
        { coin: 'BTC', withdrawalsEnabled: true, depositsEnabled: true, networkFee: 0.0003, minWithdrawal: 0.001, maxWithdrawal: 50, updatedAt: new Date() },
        { coin: 'ETH', withdrawalsEnabled: true, depositsEnabled: true, networkFee: 0.003, minWithdrawal: 0.01, maxWithdrawal: 500, updatedAt: new Date() }
      ]);
    }

    await adminP2PConfig.updateOne(
      { key: 'global' },
      {
        $setOnInsert: {
          key: 'global',
          value: {
            p2pFeePercent: 0.1,
            minOrderLimit: 100,
            maxOrderLimit: 200000,
            autoExpiryMinutes: 15
          },
          updatedAt: new Date()
        }
      },
      { upsert: true }
    );
  }

  async function seedAdminUser(seed = {}) {
    const requestedEmail = String(seed.email || '').trim().toLowerCase();
    const username = normalizeAdminUsername(seed.username, requestedEmail);
    const email = isValidEmail(requestedEmail) ? requestedEmail : `${username}@admin.local`;
    const password = String(seed.password || '').trim();
    if (!email || !password) {
      return null;
    }

    const role = normalizeAdminRole(seed.role || 'SUPER_ADMIN');
    const now = new Date();
    const forcePasswordSync = seed.forcePasswordSync === true;
    const forceRoleSync = seed.forceRoleSync === true;
    const forceActivate = seed.forceActivate === true;
    const existingByEmail = await adminUsers.findOne({ email });
    const existingByUsername = await adminUsers.findOne({ username });
    const existing = existingByEmail || existingByUsername;

    if (!existing) {
      const newAdmin = {
        id: makeId('adm'),
        email,
        username,
        passwordHash: repos.hashPassword(password),
        role,
        status: 'ACTIVE',
        twoFactor: {
          enabled: false,
          provider: 'totp',
          secret: '',
          lastVerifiedAt: null
        },
        ipWhitelist: [],
        createdAt: now,
        updatedAt: now
      };
      await adminUsers.insertOne(newAdmin);
      return newAdmin;
    }

    const updateFields = {
      updatedAt: now,
      username: normalizeAdminUsername(existing.username || username, existing.email || email)
    };

    if (!existing.email && email) {
      updateFields.email = email;
    }
    if (forcePasswordSync || !existing.passwordHash) {
      updateFields.passwordHash = repos.hashPassword(password);
    }
    if (forceRoleSync || !existing.role) {
      updateFields.role = role;
    }
    if (forceActivate) {
      updateFields.status = 'ACTIVE';
    }

    await adminUsers.updateOne(
      { id: existing.id },
      {
        $set: updateFields
      }
    );

    return getAdminById(existing.id);
  }

  async function getAdminByEmail(email) {
    return adminUsers.findOne({ email: String(email || '').trim().toLowerCase() });
  }

  async function getAdminByIdentifier(identifier) {
    const normalized = String(identifier || '').trim().toLowerCase();
    if (!normalized) {
      return null;
    }

    if (normalized.includes('@')) {
      return getAdminByEmail(normalized);
    }

    const byUsername = await adminUsers.findOne({ username: normalized });
    if (byUsername) {
      return byUsername;
    }

    return adminUsers.findOne({
      email: {
        $regex: `^${escapeRegex(normalized)}(?:@|$)`,
        $options: 'i'
      }
    });
  }

  async function getAdminById(id) {
    return adminUsers.findOne({ id: String(id || '').trim() });
  }

  async function writeLoginHistory(payload) {
    await adminLoginHistory.insertOne({
      id: makeId('alh'),
      ...payload,
      createdAt: new Date()
    });
  }

  async function writeAuditLog(payload) {
    await adminAuditLogs.insertOne({
      id: makeId('adt'),
      status: 'SUCCESS',
      reason: '',
      meta: {},
      ...payload,
      createdAt: new Date()
    });
  }

  async function writeApiLog(payload) {
    await adminApiLogs.insertOne({
      id: makeId('api'),
      ...payload,
      createdAt: new Date()
    });
  }

  async function createAdminSession(admin, loginMeta = {}) {
    const sessionId = makeId('as');
    const sessionTtlMinutes = Math.max(15, Number.parseInt(process.env.ADMIN_SESSION_TTL_MINUTES || '120', 10) || 120);
    const expiresAt = new Date(Date.now() + sessionTtlMinutes * 60 * 1000);

    const tokenPair = tokenService.createTokenPair({
      id: admin.id,
      role: 'ADMIN',
      adminRole: admin.role,
      email: admin.email,
      username: normalizeAdminUsername(admin.username, admin.email),
      scope: 'admin',
      sessionId
    });

    const refreshTokenHash = tokenService.hashRefreshToken(tokenPair.refreshToken);

    await adminSessionsV2.insertOne({
      id: sessionId,
      adminId: admin.id,
      refreshTokenHash,
      ip: String(loginMeta.ip || ''),
      userAgent: String(loginMeta.userAgent || ''),
      expiresAt,
      lastSeenAt: new Date(),
      revokedAt: null,
      createdAt: new Date()
    });

    await adminRefreshTokens.deleteMany({ adminId: admin.id });
    await adminRefreshTokens.insertOne({
      id: makeId('art'),
      adminId: admin.id,
      sessionId,
      tokenHash: refreshTokenHash,
      expiresAt: toDate(tokenPair.refreshTokenExpiresAt),
      createdAt: new Date(),
      updatedAt: new Date()
    });

    await adminUsers.updateOne(
      { id: admin.id },
      {
        $set: {
          lastLoginAt: new Date(),
          updatedAt: new Date()
        }
      }
    );

    return {
      sessionId,
      tokenPair,
      expiresAt
    };
  }

  async function revokeAdminSessionById(sessionId) {
    const id = String(sessionId || '').trim();
    if (!id) {
      return;
    }

    const session = await adminSessionsV2.findOne({ id });
    if (!session) {
      return;
    }

    await adminSessionsV2.updateOne(
      { id },
      {
        $set: {
          revokedAt: new Date(),
          expiresAt: new Date()
        }
      }
    );

    await adminRefreshTokens.deleteMany({ sessionId: id });
  }

  async function verifyAdminAccessToken(accessToken) {
    const decoded = tokenService.verifyAccessToken(accessToken);
    if (String(decoded?.typ || '').trim().toLowerCase() !== 'access') {
      throw new Error('Invalid token type');
    }
    if (String(decoded?.role || '').trim().toUpperCase() !== 'ADMIN') {
      throw new Error('Invalid role');
    }
    if (String(decoded?.scope || '').trim().toLowerCase() !== 'admin') {
      throw new Error('Invalid scope');
    }

    const sessionId = String(decoded?.sessionId || '').trim();
    if (!sessionId) {
      throw new Error('Missing session');
    }

    // asked together: every extra trip to the database is a wait on every admin page
    const tokenAdminId = String(decoded?.sub || '').trim();
    const [session, tokenAdmin] = await Promise.all([
      adminSessionsV2.findOne({ id: sessionId }),
      tokenAdminId ? getAdminById(tokenAdminId) : null
    ]);
    if (!session || session.revokedAt) {
      throw new Error('Session revoked');
    }

    const now = Date.now();
    if (new Date(session.expiresAt).getTime() <= now) {
      await revokeAdminSessionById(session.id);
      throw new Error('Session expired');
    }

    adminSessionsV2.updateOne({ id: session.id }, { $set: { lastSeenAt: new Date() } }).catch(() => {});

    const admin = tokenAdmin && tokenAdmin.id === session.adminId ? tokenAdmin : await getAdminById(session.adminId);
    if (!admin || String(admin.status || '').toUpperCase() !== 'ACTIVE') {
      throw new Error('Admin inactive');
    }

    return {
      admin,
      session,
      decoded
    };
  }

  async function rotateAdminRefreshToken(refreshToken) {
    const decoded = tokenService.verifyRefreshToken(refreshToken);
    if (String(decoded?.role || '').trim().toUpperCase() !== 'ADMIN') {
      throw new Error('Invalid role');
    }
    if (String(decoded?.scope || '').trim().toLowerCase() !== 'admin') {
      throw new Error('Invalid scope');
    }

    const tokenHash = tokenService.hashRefreshToken(refreshToken);
    const tokenRecord = await adminRefreshTokens.findOne({ tokenHash });
    if (!tokenRecord) {
      throw new Error('Refresh token not found');
    }

    if (new Date(tokenRecord.expiresAt).getTime() <= Date.now()) {
      await adminRefreshTokens.deleteOne({ tokenHash });
      throw new Error('Refresh token expired');
    }

    const admin = await getAdminById(tokenRecord.adminId);
    if (!admin || String(admin.status || '').toUpperCase() !== 'ACTIVE') {
      throw new Error('Admin inactive');
    }

    const tokenPair = tokenService.createTokenPair({
      id: admin.id,
      role: 'ADMIN',
      adminRole: admin.role,
      email: admin.email,
      username: normalizeAdminUsername(admin.username, admin.email),
      scope: 'admin',
      sessionId: tokenRecord.sessionId
    });

    const nextHash = tokenService.hashRefreshToken(tokenPair.refreshToken);

    await adminRefreshTokens.updateOne(
      { id: tokenRecord.id },
      {
        $set: {
          tokenHash: nextHash,
          expiresAt: toDate(tokenPair.refreshTokenExpiresAt),
          updatedAt: new Date()
        }
      }
    );

    await adminSessionsV2.updateOne(
      { id: tokenRecord.sessionId },
      {
        $set: {
          refreshTokenHash: nextHash,
          lastSeenAt: new Date()
        }
      }
    );

    return {
      admin,
      tokenPair
    };
  }

  async function revokeAdminRefreshToken(refreshToken) {
    const tokenHash = tokenService.hashRefreshToken(refreshToken);
    const record = await adminRefreshTokens.findOne({ tokenHash });
    if (!record) {
      return;
    }
    await revokeAdminSessionById(record.sessionId);
  }

  async function upsertUserProfile(userId, email, patch = {}) {
    const now = new Date();
    await adminUserProfiles.updateOne(
      { userId: String(userId || '').trim() },
      {
        $set: {
          userId: String(userId || '').trim(),
          email: String(email || '').trim().toLowerCase(),
          status: normalizeUserStatus(patch.status || 'ACTIVE'),
          flags: Array.isArray(patch.flags) ? patch.flags : [],
          updatedAt: now,
          freezeReason: String(patch.freezeReason || ''),
          banReason: String(patch.banReason || ''),
          kycStatus: String(patch.kycStatus || 'PENDING').trim().toUpperCase(),
          kycRemarks: String(patch.kycRemarks || '')
        },
        $setOnInsert: {
          createdAt: now
        }
      },
      { upsert: true }
    );
  }

  async function getUserProfile(userId) {
    return adminUserProfiles.findOne({ userId: String(userId || '').trim() });
  }

  async function listUsers(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const emailQuery = String(params.email || '').trim().toLowerCase();
    const userIdQuery = String(params.userId || params.uid || '').trim().toLowerCase();
    const statusQuery = String(params.status || '').trim().toUpperCase();
    const normalizedStatusFilter = USER_STATUSES.includes(statusQuery) ? statusQuery : '';
    const kycStatusQuery = String(params.kycStatus || '').trim().toUpperCase();

    const query = {};
    if (emailQuery) {
      query.email = { $regex: emailQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    }

    const requiresPostFilter = Boolean(userIdQuery || normalizedStatusFilter || kycStatusQuery);
    const baseCursor = p2pCredentials
      .find(query, { projection: { email: 1, role: 1, updatedAt: 1, createdAt: 1, lastActiveAt: 1, kycStatus: 1 } })
      .sort({ updatedAt: -1 });

    const [credentials, counted] = await Promise.all([
      // one batch: the default of 101 rows made a second trip to the database
      requiresPostFilter ? baseCursor.batchSize(10000).toArray() : baseCursor.skip(skip).limit(limit).toArray(),
      requiresPostFilter ? null : p2pCredentials.countDocuments(query)
    ]);
    const totalBase = requiresPostFilter ? credentials.length : counted;
    const userIds = credentials.map((item) => makeP2PUserId(item.email));

    const [profiles, walletRows] = await Promise.all([
      adminUserProfiles.find({ userId: { $in: userIds } }).toArray(),
      wallets.find({ userId: { $in: userIds } }).toArray()
    ]);

    const profileMap = new Map(profiles.map((item) => [item.userId, item]));
    const walletMap = new Map(walletRows.map((item) => [item.userId, item]));

    // Open P2P orders per user (buyer or seller), so the list can flag users who just placed an
    // order. Best-effort: never let this break the users list.
    const activeOrderMap = new Map();
    try {
      const openStatuses = ['CREATED', 'PENDING', 'PAID', 'PAYMENT_SENT', 'DISPUTED'];
      const countBy = (field) => p2pOrders
        .aggregate(
          [
            { $match: { [field]: { $in: userIds }, status: { $in: openStatuses } } },
            { $group: { _id: '$' + field, n: { $sum: 1 } } }
          ],
          { maxTimeMS: 3000 }
        )
        .toArray();
      const [asBuyer, asSeller] = await Promise.all([countBy('buyerUserId'), countBy('sellerUserId')]);
      for (const row of [...asBuyer, ...asSeller]) {
        activeOrderMap.set(row._id, (activeOrderMap.get(row._id) || 0) + row.n);
      }
    } catch (_) {
      // ignore: badges simply will not show
    }

    let users = credentials.map((item) => {
      const userId = makeP2PUserId(item.email);
      const profile = profileMap.get(userId);
      const wallet = walletMap.get(userId);
      return {
        userId,
        email: item.email,
        role: String(item.role || 'USER').toUpperCase(),
        status: normalizeUserStatus(profile?.status || 'ACTIVE'),
        // p2pCredentials.kycStatus is the real source of truth (set by the actual KYC
        // submit/review flow); adminUserProfiles.kycStatus is a legacy field that only
        // ever gets touched by a manual admin review and otherwise stays unset — using it
        // alone made every not-yet-reviewed user look identically "PENDING" regardless of
        // whether they'd actually submitted documents, so the real PENDING_REVIEW state
        // never surfaced in this list.
        kycStatus: String(item.kycStatus || profile?.kycStatus || 'NOT_SUBMITTED').toUpperCase(),
        cancelDisabled: profile?.cancelDisabled === true,
        sellRestricted: profile?.sellRestricted === true,
        buyRestricted: profile?.buyRestricted === true,
        withdrawalBanned: profile?.withdrawalBanned === true,
        activeOrders: activeOrderMap.get(userId) || 0,
        balance: getAvailableBalance(wallet),
        lockedBalance: toNumber(wallet?.lockedBalance, 0),
        updatedAt: toDate(item.updatedAt || item.createdAt || Date.now()).toISOString(),
        lastActiveAt: item.lastActiveAt ? toDate(item.lastActiveAt).toISOString() : null
      };
    });

    if (normalizedStatusFilter) {
      users = users.filter((user) => user.status === normalizedStatusFilter);
    }
    if (userIdQuery) {
      users = users.filter((user) => String(user.userId || '').toLowerCase().includes(userIdQuery));
    }
    if (kycStatusQuery) {
      users = users.filter((user) => user.kycStatus === kycStatusQuery);
    }

    const total = requiresPostFilter ? users.length : totalBase;
    if (requiresPostFilter) {
      users = users.slice(skip, skip + limit);
    }

    return {
      page,
      limit,
      total,
      users
    };
  }

  // Load a KYC request WITHOUT dragging the multi-MB encrypted media over the wire.
  // Media fields not requested are replaced server-side by '1' (present) / '' (absent), so the
  // existing `!!kycRequest.xxx` flag checks keep working. `keep` = the one media field to return in full.
  const KYC_MEDIA_FIELDS = ['aadhaarFrontImage', 'aadhaarBackImage', 'selfieWithDocumentImage', 'livenessVideo'];
  async function loadKycRequestLight(userId, keep = null) {
    const project = {};
    for (const f of KYC_MEDIA_FIELDS) {
      if (f === keep) continue;
      project[f] = { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$' + f, ''] } }, 0] }, '1', ''] };
    }
    const rows = await p2pKycRequests.aggregate([{ $match: { userId } }, { $limit: 1 }, { $addFields: project }]).toArray();
    return rows[0] || null;
  }

  async function getUserById(userId) {
    const normalizedUserId = String(userId || '').trim();
    if (!normalizedUserId) {
      return null;
    }

    // Find the credential: by the userId stored on it first (indexed, fast), then by email.
    const [profile, byId] = await Promise.all([
      adminUserProfiles.findOne({ userId: normalizedUserId }),
      p2pCredentials.findOne({ userId: normalizedUserId })
    ]);
    let email = String(profile?.email || '').trim().toLowerCase();
    let credential = byId;
    if (!credential && email) credential = await p2pCredentials.findOne({ email });
    if (credential && !email) email = String(credential.email || '').trim().toLowerCase();
    // Last resort: userId is derived from the email, so scan for a match.
    if (!credential) {
      const allCreds = await p2pCredentials.find({}, { projection: { email: 1, role: 1 } }).toArray();
      const matched = allCreds.find(c => makeP2PUserId(String(c.email || '').trim().toLowerCase()) === normalizedUserId);
      if (matched) {
        email = String(matched.email || '').trim().toLowerCase();
        credential = await p2pCredentials.findOne({ _id: matched._id });
      }
    }

    const [wallet, p2pOrderCount, tradeOrderCount, kycRequest, savedMethods] = await Promise.all([
      wallets.findOne({ userId: normalizedUserId }),
      p2pOrders.countDocuments({ $or: [{ buyerUserId: normalizedUserId }, { sellerUserId: normalizedUserId }] }),
      tradeOrders.countDocuments({ userId: normalizedUserId }),
      loadKycRequestLight(normalizedUserId),
      repos && typeof repos.listPaymentMethods === 'function'
        ? repos.listPaymentMethods(normalizedUserId).catch(() => [])
        : []
    ]);

    // p2pCredentials.kycStatus is the real source of truth (same rule as listUsers).
    const kycStatus = String(credential?.kycStatus || profile?.kycStatus || 'NOT_SUBMITTED').toUpperCase();
    const fullName = String(
      kycRequest?.fullName
      || [kycRequest?.firstName, kycRequest?.lastName].filter(Boolean).join(' ')
      || credential?.fullName || credential?.name || ''
    ).trim();
    const iso = (v) => (v ? toDate(v).toISOString() : null);

    const paymentMethods = savedMethods.map((m) => {
      const out = { ...m };
      delete out._id;
      return out;
    });

    return {
      userId: normalizedUserId,
      email,
      status: normalizeUserStatus(profile?.status || 'ACTIVE'),
      kycStatus,
      kycRemarks: String(profile?.kycRemarks || credential?.kycRejectionReason || kycRequest?.rejectionReason || ''),
      role: String(credential?.role || 'USER').toUpperCase(),
      fullName,
      dob: String(kycRequest?.dateOfBirth || ''),
      mobile: String(credential?.phone || credential?.mobile || credential?.phoneNumber || kycRequest?.mobileNumber || ''),
      country: String(credential?.country || ''),
      address: String(credential?.address || ''),
      createdAt: iso(credential?.createdAt),
      lastActiveAt: iso(credential?.lastActiveAt || credential?.lastSeenAt),
      lastLoginAt: iso(credential?.lastLoginAt),
      lastLoginIp: String(credential?.lastLoginIp || credential?.lastIp || ''),
      lastLoginDevice: String(credential?.lastLoginDevice || credential?.lastUserAgent || ''),
      emailVerified: credential?.emailVerified !== false,
      isMerchant: credential?.isMerchant === true,
      merchantLevel: String(credential?.merchantLevel || ''),
      kyc: kycRequest ? {
        status: kycStatus,
        requestId: String(kycRequest.requestId || ''),
        firstName: String(kycRequest.firstName || ''),
        lastName: String(kycRequest.lastName || ''),
        fullName,
        dob: String(kycRequest.dateOfBirth || ''),
        mobileNumber: String(kycRequest.mobileNumber || ''),
        aadhaarMasked: String(kycRequest.aadhaarMasked || ''),
        submittedAt: iso(kycRequest.createdAt),
        hasAadhaarFront: !!kycRequest.aadhaarFrontImage,
        hasAadhaarBack: !!kycRequest.aadhaarBackImage,
        hasSelfie: !!kycRequest.selfieWithDocumentImage,
        hasVideo: !!kycRequest.livenessVideo,
        faceMatch: kycRequest.faceMatch ? {
          passed: !!kycRequest.faceMatch.passed,
          score: kycRequest.faceMatch.score ?? null,
          provider: String(kycRequest.faceMatch.provider || ''),
          reason: String(kycRequest.faceMatch.reason || '')
        } : null,
        rejectionReason: String(kycRequest.rejectionReason || '')
      } : { status: kycStatus },
      paymentMethods,
      wallet: {
        balance: getAvailableBalance(wallet),
        lockedBalance: toNumber(wallet?.lockedBalance, 0)
      },
      stats: {
        p2pOrderCount,
        tradeOrderCount
      },
      flags: Array.isArray(profile?.flags) ? profile.flags : []
    };
  }

  // Admin view of one P2P order's chat (buyer/seller messages), used by the order "Chat" button.
  async function getP2POrderChat(orderId) {
    const id = String(orderId || '').trim();
    if (!id) return null;
    const order = await p2pOrders.findOne({ $or: [{ id }, { orderId: id }, { reference: id }] });
    if (!order) return null;
    const messages = Array.isArray(order.messages) ? order.messages : [];
    return {
      orderId: String(order.id || id),
      status: String(order.status || ''),
      buyerUserId: String(order.buyerUserId || order.buyerId || ''),
      sellerUserId: String(order.sellerUserId || order.sellerId || ''),
      buyerUsername: String(order.buyerUsername || ''),
      sellerUsername: String(order.sellerUsername || ''),
      messages: messages.map((m) => ({ ...m })),
      chatMessages: messages.map((m) => ({ ...m }))
    };
  }

  async function updateUserStatus(userId, payload) {
    const normalizedUserId = String(userId || '').trim();
    const status = normalizeUserStatus(payload.status);
    const reason = String(payload.reason || '').trim();

    const existingProfile = await adminUserProfiles.findOne({ userId: normalizedUserId });
    await upsertUserProfile(normalizedUserId, existingProfile?.email || payload.email || '', {
      status,
      freezeReason: status === 'FROZEN' ? reason : '',
      banReason: status === 'BANNED' ? reason : ''
    });

    return getUserById(normalizedUserId);
  }

  // Direct $set — upsertUserProfile would reset status to ACTIVE.
  async function setUserAccessBlock(userId, kind, blocked) {
    const normalizedUserId = String(userId || '').trim();
    const existing = await adminUserProfiles.findOne({ userId: normalizedUserId });
    const $set = { updatedAt: new Date() };
    if (kind === 'device') {
      $set.deviceBlocked = blocked;
    } else {
      $set.ipBlocked = blocked;
      let blockedIp = '';
      if (blocked) {
        const email = String(existing?.email || '').trim().toLowerCase();
        const credential = email ? await p2pCredentials.findOne({ email }) : null;
        blockedIp = String(credential?.lastLoginIp || '').trim();
        if (!blockedIp) {
          throw new Error('No known login IP for this user.');
        }
      }
      $set.blockedIp = blockedIp;
    }
    await adminUserProfiles.updateOne({ userId: normalizedUserId }, { $set }, { upsert: true });
    if (blocked) {
      await p2pUserSessions.deleteMany({ userId: normalizedUserId });
    }
    return getUserById(normalizedUserId);
  }

  const blockUserDevice = (userId) => setUserAccessBlock(userId, 'device', true);
  const unblockUserDevice = (userId) => setUserAccessBlock(userId, 'device', false);
  const blockUserIp = (userId) => setUserAccessBlock(userId, 'ip', true);
  const unblockUserIp = (userId) => setUserAccessBlock(userId, 'ip', false);

  async function resetUserPassword(userId, newPassword) {
    const normalizedUserId = String(userId || '').trim();
    const profile = await adminUserProfiles.findOne({ userId: normalizedUserId });
    if (!profile?.email) {
      throw new Error('User email not available for password reset');
    }

    await p2pCredentials.updateOne(
      { email: profile.email },
      {
        $set: {
          passwordHash: repos.hashPassword(String(newPassword || '')),
          updatedAt: new Date()
        }
      }
    );

    return { userId: normalizedUserId, email: profile.email };
  }

  async function adjustUserBalance(userId, amount, reason, coin = 'USDT') {
    const normalizedUserId = String(userId || '').trim();
    const normalizedAmount = Number(toNumber(amount, 0).toFixed(8));
    if (!normalizedAmount || !Number.isFinite(normalizedAmount)) {
      throw new Error('Invalid adjustment amount');
    }

    const profile = await adminUserProfiles.findOne({ userId: normalizedUserId });
    await walletService.ensureWallet(normalizedUserId, {
      username: String(profile?.email || normalizedUserId).split('@')[0]
    });

    const updatedWallet = await walletService.adminAdjustBalance(
      normalizedUserId,
      normalizedAmount,
      String(reason || ''),
      {
        type: 'admin_adjustment',
        currency: String(coin || 'USDT').toUpperCase(),
        referenceId: makeId('adj'),
        metadata: {
          source: 'admin_store.adjust_user_balance'
        }
      }
    );

    await adminDeposits.insertOne({
      id: makeId('dep'),
      userId: normalizedUserId,
      coin: String(coin || 'USDT').toUpperCase(),
      amount: normalizedAmount,
      type: 'MANUAL_ADJUSTMENT',
      reason: String(reason || ''),
      status: 'COMPLETED',
      createdAt: new Date(),
      updatedAt: new Date()
    });

    return updatedWallet;
  }

  async function getUserKyc(userId) {
    const normalizedUserId = String(userId || '').trim();
    const profile = await adminUserProfiles.findOne({ userId: normalizedUserId });
    const document = await adminKycDocuments.findOne({ userId: normalizedUserId });
    // Same real-status fallback as getKycDocuments/listUsers below — adminUserProfiles
    // only gets a kycStatus once an admin has reviewed, so a fresh submission needs the
    // actual request record's status or it shows as a generic default forever.
    const kycRequest = await p2pKycRequests.findOne({ userId: normalizedUserId });

    return {
      userId: normalizedUserId,
      kycStatus: String(profile?.kycStatus || kycRequest?.status || 'NOT_SUBMITTED').toUpperCase(),
      remarks: String(profile?.kycRemarks || ''),
      documents: Array.isArray(document?.documents) ? document.documents : []
    };
  }

  // New submissions keep media in p2p_kyc_media (marker '1' on the request); legacy ones
  // still hold the hex-encrypted data URL on the request itself.
  async function readKycMedia(userId, kind, legacyValue) {
    if (!legacyValue) return null;
    if (legacyValue === '1') {
      const row = await p2pKycMedia.findOne({ userId, kind });
      return row && row.data ? decryptMediaToDataUrl(row.data.buffer || row.data) : null;
    }
    return decryptText(legacyValue);
  }

  // Proof-of-address lives as one p2p_kyc_media doc (kind 'address') with its own review fields.
  async function getKycAddressInfo(userId, withImage) {
    const row = !p2pKycMedia ? null : await p2pKycMedia.findOne(
      { userId, kind: 'address' },
      withImage ? undefined : { projection: { data: 0 } }
    );
    if (!row) return { has: false, status: 'none', reason: null, submittedAt: null, reviewedAt: null, image: null };
    const status = ['pending', 'approved', 'rejected'].includes(row.review) ? row.review : 'pending';
    let image = null;
    if (withImage && row.data) {
      try { image = decryptMediaToDataUrl(row.data.buffer || row.data); } catch (_e) { image = null; }
    }
    return {
      has: true,
      status,
      reason: row.reviewReason || null,
      submittedAt: row.updatedAt ? toDate(row.updatedAt).toISOString() : null,
      reviewedAt: row.reviewedAt ? toDate(row.reviewedAt).toISOString() : null,
      image
    };
  }

  async function reviewKycAddress(userId, decision, reason, reviewer) {
    const uid = String(userId || '').trim();
    const dec = String(decision || '').trim().toLowerCase();
    if (!uid) throw Object.assign(new Error('userId is required'), { statusCode: 400 });
    if (!['approved', 'rejected'].includes(dec)) throw Object.assign(new Error('Invalid decision'), { statusCode: 400 });
    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (dec === 'rejected' && !cleanReason) {
      throw Object.assign(new Error('A rejection reason is required.'), { statusCode: 400 });
    }
    const result = await p2pKycMedia.updateOne(
      { userId: uid, kind: 'address', review: 'pending' },
      { $set: { review: dec, reviewReason: dec === 'rejected' ? cleanReason : null, reviewedBy: String(reviewer || '') || null, reviewedAt: new Date() } }
    );
    if (!result.matchedCount) {
      const existing = await getKycAddressInfo(uid, false);
      const msg = existing.has ? 'Address is not pending review.' : 'No address submitted.';
      throw Object.assign(new Error(msg), { statusCode: existing.has ? 409 : 404 });
    }
    const info = await getKycAddressInfo(uid, false);
    return { status: info.status, reason: info.reason, submittedAt: info.submittedAt, reviewedAt: info.reviewedAt };
  }

  function buildKycDetails(req) {
    return {
      firstName: req.firstName || '',
      middleName: req.middleName || '',
      lastName: req.lastName || '',
      nationality: req.nationality || '',
      dob: req.dateOfBirth || '',
      mobileNumber: req.mobileNumber || '',
      docType: req.docType || '',
      issuingCountry: req.issuingCountry || ''
    };
  }

  async function getKycDocuments(userId, opts = {}) {
    const only = opts.only || null; // 'aadhaar' | 'aadhaar-back' | 'selfie' | 'video' | 'none' | null(all)
    const want = (t) => only === null || only === t;
    const normalizedUserId = String(userId || '').trim();
    if (!normalizedUserId) {
      throw new Error('userId is required');
    }

    const profile = await adminUserProfiles.findOne({ userId: normalizedUserId });
    const kycRequest = only === null
      ? await p2pKycRequests.findOne({ userId: normalizedUserId })
      : await loadKycRequestLight(normalizedUserId, (only === 'aadhaar' ? 'aadhaarFrontImage' : only === 'aadhaar-back' ? 'aadhaarBackImage' : only === 'selfie' ? 'selfieWithDocumentImage' : only === 'video' ? 'livenessVideo' : null));

    const addrInfo = (only === null || only === 'address' || only === 'none')
      ? await getKycAddressInfo(normalizedUserId, only === 'address')
      : { has: false, status: 'none', reason: null, submittedAt: null, reviewedAt: null, image: null };
    const addressMeta = { status: addrInfo.status, reason: addrInfo.reason, submittedAt: addrInfo.submittedAt, reviewedAt: addrInfo.reviewedAt };

    if (!kycRequest) {
      return {
        userId: normalizedUserId,
        status: String(profile?.kycStatus || 'PENDING').toUpperCase(),
        aadhaarFront: null,
        aadhaarBack: null,
        selfie: null,
        aadhaarLast4: '',
        aadhaarMasked: '',
        submittedAt: null,
        details: buildKycDetails({}),
        hasAddress: addrInfo.has,
        address: addressMeta,
        addressImage: addrInfo.image
      };
    }

    let aadhaarFront = null;
    let aadhaarBack = null;
    let selfie = null;
    let livenessVideo = null;

    if (want('aadhaar') && kycRequest.aadhaarFrontImage) {
      try {
        aadhaarFront = await readKycMedia(normalizedUserId, 'aadhaarFront', kycRequest.aadhaarFrontImage);
      } catch (_err) {
        aadhaarFront = null;
      }
    }

    if (want('selfie') && kycRequest.selfieWithDocumentImage) {
      try {
        selfie = await readKycMedia(normalizedUserId, 'selfie', kycRequest.selfieWithDocumentImage);
      } catch (_err) {
        selfie = null;
      }
    }

    if (want('aadhaar-back') && kycRequest.aadhaarBackImage) {
      try {
        aadhaarBack = await readKycMedia(normalizedUserId, 'aadhaarBack', kycRequest.aadhaarBackImage);
      } catch (_err) {
        aadhaarBack = null;
      }
    }

    if (want('video') && kycRequest.livenessVideo) {
      try {
        livenessVideo = await readKycMedia(normalizedUserId, 'video', kycRequest.livenessVideo);
      } catch (_err) {
        livenessVideo = null;
      }
    }

    const aadhaarMasked = String(kycRequest.aadhaarMasked || '');
    const aadhaarLast4 = aadhaarMasked.length >= 4 ? aadhaarMasked.slice(-4) : aadhaarMasked;

    // If the user re-submitted after an admin review, the new request is the current state;
    // otherwise the admin's decision (profile) wins, as before.
    const reviewDoc = await adminKycDocuments.findOne({ userId: normalizedUserId });
    const reviewedMs = reviewDoc?.reviewedAt ? toDate(reviewDoc.reviewedAt).getTime() : 0;
    const submittedMs = kycRequest.createdAt ? toDate(kycRequest.createdAt).getTime() : 0;
    const currentStatus = (profile?.kycStatus && reviewedMs >= submittedMs)
      ? profile.kycStatus
      : (kycRequest.status || profile?.kycStatus || 'PENDING');

    return {
      userId: normalizedUserId,
      status: String(currentStatus).toUpperCase(),
      requestId: String(kycRequest.requestId || ''),
      firstName: kycRequest.firstName || '',
      lastName: kycRequest.lastName || '',
      rejectionReason: String(kycRequest.rejectionReason || ''),
      faceMatch: kycRequest.faceMatch ? {
        passed: !!kycRequest.faceMatch.passed,
        score: kycRequest.faceMatch.score ?? null,
        provider: String(kycRequest.faceMatch.provider || ''),
        reason: String(kycRequest.faceMatch.reason || '')
      } : null,
      fullName: kycRequest.fullName || [kycRequest.firstName, kycRequest.lastName].filter(Boolean).join(' ') || '',
      dob: kycRequest.dateOfBirth || '',
      details: buildKycDetails(kycRequest),
      hasAddress: addrInfo.has,
      address: addressMeta,
      addressImage: addrInfo.image,
      aadhaarFront,
      aadhaarBack,
      selfie,
      livenessVideo,
      hasAadhaarFront: !!kycRequest.aadhaarFrontImage,
      hasAadhaarBack: !!kycRequest.aadhaarBackImage,
      hasSelfie: !!kycRequest.selfieWithDocumentImage,
      hasVideo: !!kycRequest.livenessVideo,
      aadhaarLast4,
      aadhaarMasked,
      submittedAt: kycRequest.createdAt ? toDate(kycRequest.createdAt).toISOString() : null
    };
  }

  async function reviewKyc(userId, decision, remarks) {
    const normalizedUserId = String(userId || '').trim();
    const normalizedDecision = String(decision || '').trim().toUpperCase();
    if (!['APPROVED', 'REJECTED', 'PENDING'].includes(normalizedDecision)) {
      throw new Error('Invalid KYC decision');
    }

    const existingProfile = await adminUserProfiles.findOne({ userId: normalizedUserId });
    await upsertUserProfile(normalizedUserId, existingProfile?.email || '', {
      status: existingProfile?.status || 'ACTIVE',
      kycStatus: normalizedDecision,
      kycRemarks: String(remarks || '')
    });

    await adminKycDocuments.updateOne(
      { userId: normalizedUserId },
      {
        $set: {
          reviewDecision: normalizedDecision,
          reviewRemarks: String(remarks || ''),
          reviewedAt: new Date(),
          updatedAt: new Date()
        },
        $setOnInsert: {
          userId: normalizedUserId,
          documents: [],
          createdAt: new Date()
        }
      },
      { upsert: true }
    );

    // Also sync p2p_credentials so /api/p2p/me returns the correct KYC status
    let profileEmail = String(existingProfile?.email || '').trim().toLowerCase();
    // Fallback 1: look up email from p2pKycRequests if adminUserProfiles has no email
    if (!profileEmail) {
      try {
        const kycReq = await p2pKycRequests.findOne({ userId: normalizedUserId });
        if (kycReq?.email) profileEmail = String(kycReq.email).trim().toLowerCase();
      } catch (_) {}
    }
    // Fallback 2: look up email from p2pCredentials by userId field (set on every login)
    if (!profileEmail && repos && typeof repos.getP2PCredentialByUserId === 'function') {
      try {
        const cred = await repos.getP2PCredentialByUserId(normalizedUserId);
        if (cred?.email) profileEmail = String(cred.email).trim().toLowerCase();
      } catch (_) {}
    }
    if (profileEmail && repos && typeof repos.updateP2PCredentialKyc === 'function') {
      try {
        await repos.updateP2PCredentialKyc(profileEmail, {
          status: normalizedDecision, // 'APPROVED' → 'VERIFIED', 'REJECTED' → 'REJECTED', 'PENDING' → 'PENDING_REVIEW'
          rejectionReason: normalizedDecision === 'REJECTED' ? String(remarks || 'Rejected by admin') : ''
        });
        console.log('[reviewKyc] synced p2p_credentials for', profileEmail, '→', normalizedDecision);
      } catch (syncErr) {
        console.error('[reviewKyc] failed to sync p2p_credentials:', syncErr?.message);
      }
    } else {
      console.warn('[reviewKyc] could not find email for userId', normalizedUserId, '— p2p_credentials NOT updated');
    }

    return getUserKyc(normalizedUserId);
  }

  async function getWalletOverview() {
    await syncWithdrawalsIfNeeded();

    const walletTotals = wallets
      .aggregate([
        {
          $group: {
            _id: null,
            totalBalance: {
              $sum: {
                $ifNull: ['$availableBalance', '$balance']
              }
            },
            totalLockedBalance: { $sum: '$lockedBalance' },
            userCount: { $sum: 1 }
          }
        }
      ])
      .toArray();
    const pendingTotals = adminWithdrawals
      .aggregate([
        { $match: { status: 'PENDING' } },
        { $group: { _id: null, pendingAmount: { $sum: '$amount' }, pendingCount: { $sum: 1 } } }
      ])
      .toArray();
    const [[walletAgg], [withdrawalAgg]] = await Promise.all([walletTotals, pendingTotals]);

    return {
      totalBalance: toNumber(walletAgg?.totalBalance, 0),
      totalLockedBalance: toNumber(walletAgg?.totalLockedBalance, 0),
      totalWallets: Number(walletAgg?.userCount || 0),
      pendingWithdrawals: Number(withdrawalAgg?.pendingCount || 0),
      pendingWithdrawalAmount: toNumber(withdrawalAgg?.pendingAmount, 0)
    };
  }

  async function listDeposits(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const status = String(params.status || '').trim().toUpperCase();
    const query = {};
    if (status && DEPOSIT_STATUSES.includes(status)) {
      query.status = status;
    }

    const [rows, total] = await Promise.all([
      adminDeposits.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
      adminDeposits.countDocuments(query)
    ]);
    return { page, limit, total, deposits: rows };
  }

  async function listUserDeposits(userId, options = {}) {
    const normalizedUserId = String(userId || '').trim();
    const limit = Math.min(Math.max(Number(options.limit || 25), 1), 100);
    if (!normalizedUserId) {
      return [];
    }

    const rows = await adminDeposits
      .find({
        userId: normalizedUserId,
        type: { $nin: ['MANUAL_ADJUSTMENT', 'ADMIN_ADJUSTMENT', 'BALANCE_ADJUSTMENT'] },
        $or: [
          { source: { $in: ['api.deposits', 'assets_deposit', 'user_deposit'] } },
          { type: { $in: ['ONCHAIN', 'CRYPTO', 'CRYPTO_DEPOSIT', 'USER_DEPOSIT'] } },
          { txHash: { $exists: true, $ne: '' } },
          { txid: { $exists: true, $ne: '' } },
          { proofUrl: { $exists: true, $ne: '' } }
        ]
      })
      // the payment screenshot is megabytes per row and the history pages do not show it
      .project({ proofUrl: 0 })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    return rows.map((row) => ({
      id: String(row.id || '').trim(),
      userId: String(row.userId || '').trim(),
      amount: toNumber(row.amount, 0),
      coin: String(row.coin || row.currency || 'USDT').trim().toUpperCase(),
      currency: String(row.currency || row.coin || 'USDT').trim().toUpperCase(),
      network: String(row.network || row.chain || '').trim().toUpperCase(),
      address: String(row.address || row.depositAddress || row.toAddress || '').trim(),
      txHash: String(row.txHash || row.txid || '').trim(),
      status: String(row.status || 'PENDING').trim().toUpperCase(),
      type: String(row.type || 'ONCHAIN').trim().toUpperCase(),
      reason: String(row.reviewReason || '').trim(),
      createdAt: row.createdAt || null,
      updatedAt: row.updatedAt || null,
      reviewedAt: row.reviewedAt || null
    }));
  }

  async function reviewDeposit(depositId, decision, reason, actor = {}) {
    const normalizedDepositId = String(depositId || '').trim();
    if (!normalizedDepositId) {
      throw new Error('Deposit id is required');
    }

    const normalizedDecision = normalizeDepositDecision(decision);
    if (!['COMPLETED', 'REJECTED'].includes(normalizedDecision)) {
      throw new Error('Decision must be APPROVED or REJECTED');
    }

    const existing = await adminDeposits.findOne({ id: normalizedDepositId });
    if (!existing) {
      throw new Error('Deposit request not found');
    }

    const currentStatus = String(existing.status || '').trim().toUpperCase();
    if (currentStatus === 'COMPLETED' && normalizedDecision === 'REJECTED') {
      throw new Error('Completed deposits cannot be rejected');
    }
    if (currentStatus === normalizedDecision) {
      return existing;
    }

    if (normalizedDecision === 'COMPLETED') {
      // The wallet holds one USDT balance, so any other coin would be credited as the same number of USDT.
      // older website requests were saved as "DEPOSIT USDT"
      const coin = String(existing.coin || existing.currency || 'USDT').trim().toUpperCase().replace(/^DEPOSIT\s+/, '');
      if (coin !== 'USDT') {
        throw Object.assign(
          new Error(`${coin} deposits cannot be approved yet: only USDT can be credited. The request has not been changed.`),
          { status: 400 }
        );
      }
      const txHash = normalizeTxHash(existing.txHash);
      if (txHash) {
        const twin = await adminDeposits.findOne({
          id: { $ne: normalizedDepositId },
          status: 'COMPLETED',
          txHash: { $in: [txHash, String(existing.txHash).trim()] }
        });
        if (twin) {
          throw Object.assign(new Error(`This transaction hash was already credited (deposit ${twin.id}).`), { status: 409 });
        }
      }
    }

    const now = new Date();
    const result = await adminDeposits.findOneAndUpdate(
      // only the review that still sees the old status may change it
      { id: normalizedDepositId, status: existing.status },
      {
        $set: {
          status: normalizedDecision,
          reviewedBy: String(actor.id || '').trim(),
          reviewedByRole: String(actor.role || '').trim(),
          reviewReason: String(reason || ''),
          reviewedAt: now,
          updatedAt: now,
          // marks that this approval owes a wallet credit; older completed rows never get it
          ...(normalizedDecision === 'COMPLETED' ? { creditRequired: true } : {})
        }
      },
      { returnDocument: 'after' }
    );

    const _doc = result?.value ?? result;
    if (!_doc) {
      const latest = await adminDeposits.findOne({ id: normalizedDepositId });
      if (latest && String(latest.status || '').trim().toUpperCase() === normalizedDecision) {
        return latest;
      }
      throw Object.assign(new Error('This deposit was just reviewed by someone else. Refresh and check it.'), { status: 409 });
    }

    return _doc;
  }

  // A real chain transaction hash or signature. Short or free text values are not treated as one.
  function normalizeTxHash(value) {
    const text = String(value || '').trim();
    if (text.length < 32 || /\s/.test(text)) return '';
    return /^(0x)?[0-9a-f]{64}$/i.test(text) ? text.toLowerCase() : text;
  }

  // one create at a time per user, so a double tap cannot slip past the duplicate check
  const depositCreateQueue = new Map();
  function createDepositRequest(input = {}) {
    const key = String(input.userId || '').trim();
    const run = (depositCreateQueue.get(key) || Promise.resolve()).then(() => insertDepositRequest(input));
    const tail = run.catch(() => {});
    depositCreateQueue.set(key, tail);
    tail.then(() => {
      if (depositCreateQueue.get(key) === tail) depositCreateQueue.delete(key);
    });
    return run;
  }

  // POST /api/deposits (server.js) calls this — was referenced there but never actually
  // defined/exported here, so every user-submitted deposit request 503'd. proofUrl can be
  // a real URL or (as the Android/web clients send it) a base64 data: URI of a payment
  // screenshot — stored as-is so admin-dashboard.js can render it directly in an <img>.
  async function insertDepositRequest(input = {}) {
    const userId = String(input.userId || '').trim();
    if (!userId) {
      throw new Error('userId is required');
    }
    const amount = toNumber(input.amount, 0);
    if (!amount || amount <= 0) {
      throw new Error('Invalid deposit amount');
    }

    const doc = {
      id: makeId('dep'),
      userId,
      email: String(input.email || '').trim(),
      username: String(input.username || '').trim(),
      coin: String(input.coin || 'USDT').trim().toUpperCase(),
      currency: String(input.coin || 'USDT').trim().toUpperCase(),
      network: String(input.network || '').trim().toUpperCase(),
      address: String(input.address || '').trim(),
      amount,
      txHash: normalizeTxHash(input.txHash) || String(input.txHash || '').trim(),
      proofUrl: String(input.proofUrl || '').trim(),
      type: 'ONCHAIN',
      source: 'api.deposits',
      status: 'PENDING',
      metadata: input.metadata && typeof input.metadata === 'object' ? input.metadata : {},
      createdAt: new Date(),
      updatedAt: new Date()
    };
    const txHash = normalizeTxHash(input.txHash);
    const duplicate = await adminDeposits.findOne(
      txHash
        ? { txHash: { $in: [txHash, String(input.txHash).trim()] }, status: { $ne: 'REJECTED' } }
        : { userId, coin: doc.coin, network: doc.network, amount, status: 'PENDING', source: 'api.deposits' }
    );
    if (duplicate) {
      throw new Error(
        txHash
          ? 'There is already an active deposit request for this transaction hash.'
          : 'You already have an active deposit request for this amount. Please wait until it is reviewed.'
      );
    }
    await adminDeposits.insertOne(doc);
    return doc;
  }

  // The admin copy of the withdrawals is refreshed when one has changed, not before every look at it:
  // the dashboard asks every few seconds. The age limit covers a change that did not announce itself.
  const WITHDRAWAL_SYNC_MAX_AGE_MS = 15 * 1000;
  let withdrawalChanges = 1;
  let withdrawalSync = null; // { changes, at, done }

  function markWithdrawalsChanged() {
    withdrawalChanges += 1;
  }

  function syncWithdrawalsIfNeeded() {
    const held = withdrawalSync;
    if (held && held.changes === withdrawalChanges && Date.now() - held.at < WITHDRAWAL_SYNC_MAX_AGE_MS) {
      return held.done;
    }
    const entry = { changes: withdrawalChanges, at: Date.now() };
    entry.done = syncWithdrawalRequestsToAdmin().catch((error) => {
      if (withdrawalSync === entry) withdrawalSync = null;
      throw error;
    });
    withdrawalSync = entry;
    return entry.done;
  }

  async function listWithdrawals(params = {}) {
    await syncWithdrawalsIfNeeded();

    const { page, limit, skip } = parsePagination(params);
    const status = String(params.status || '').trim().toUpperCase();
    const query = {};
    if (status && WITHDRAWAL_STATUSES.includes(status)) {
      query.status = status;
    }

    const [rows, total] = await Promise.all([
      adminWithdrawals.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
      adminWithdrawals.countDocuments(query)
    ]);

    // Enrich rows with real username + email from p2pCredentials
    if (p2pCredentials && rows.length) {
      const uniqueUserIds = [...new Set(rows.map(r => r.userId).filter(Boolean))];
      const creds = await p2pCredentials
        .find({ $or: [{ userId: { $in: uniqueUserIds } }, { id: { $in: uniqueUserIds } }] },
              { projection: { userId: 1, id: 1, email: 1, username: 1 } })
        .toArray();
      const credMap = {};
      for (const c of creds) {
        const key = c.userId || c.id;
        if (key) credMap[key] = c;
      }
      for (const row of rows) {
        const cred = credMap[row.userId];
        if (cred) {
          if (cred.username) row.username = cred.username;
          if (cred.email) row.email = cred.email;
        }
      }
    }

    return { page, limit, total, withdrawals: rows };
  }

  async function syncWithdrawalRequestsToAdmin() {
    if (!withdrawalRequests || !adminWithdrawals) {
      return;
    }

    const rows = await withdrawalRequests
      .find({})
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();

    const operations = rows
      .map((row) => walletWithdrawalToAdminDoc(row))
      .filter((doc) => doc.id && doc.userId && doc.amount > 0)
      .map((doc) => ({
        updateOne: {
          filter: { id: doc.id },
          update: {
            $set: {
              requestId: doc.requestId,
              userId: doc.userId,
              username: doc.username,
              coin: doc.coin,
              currency: doc.currency,
              amount: doc.amount,
              network: doc.network,
              address: doc.address,
              toAddress: doc.toAddress,
              status: doc.status,
              fee: doc.fee,
              source: doc.source,
              updatedAt: doc.updatedAt,
              processedAt: doc.processedAt
            },
            $setOnInsert: {
              id: doc.id,
              createdAt: doc.createdAt
            }
          },
          upsert: true
        }
      }));

    if (operations.length) {
      await adminWithdrawals.bulkWrite(operations, { ordered: false });
    }
  }

  async function createWithdrawalRequest(payload = {}) {
    const requestId = String(payload.requestId || payload.id || '').trim();
    const userId = String(payload.userId || '').trim();
    const amount = Number(toNumber(payload.amount, 0).toFixed(8));
    const coin = String(payload.coin || payload.currency || 'USDT').trim().toUpperCase();
    const network = normalizeNetwork(payload.network) || normalizeNetwork(payload.chain) || 'TRC20';
    const address = sanitizeAddress(payload.address || payload.toAddress || payload.to || '');

    if (!requestId) {
      throw new Error('Withdrawal request id is required');
    }
    if (!userId) {
      throw new Error('User id is required');
    }
    if (!amount || !Number.isFinite(amount) || amount <= 0) {
      throw new Error('Invalid withdrawal amount');
    }

    const now = new Date();
    const doc = {
      id: requestId,
      requestId,
      userId,
      username: String(payload.username || payload.email || '').trim(),
      coin,
      currency: coin,
      amount,
      network,
      address,
      toAddress: address,
      status: 'PENDING',
      fee: toNumber(payload.fee, 0),
      source: String(payload.source || 'assets_withdrawal').trim(),
      createdAt: payload.createdAt ? toDate(payload.createdAt) : now,
      updatedAt: now
    };

    const result = await adminWithdrawals.findOneAndUpdate(
      { id: requestId },
      { $setOnInsert: doc, $set: { updatedAt: now } },
      { upsert: true, returnDocument: 'after' }
    );

    return result?.value ?? result ?? doc;
  }

  async function reviewWithdrawal(withdrawalId, decision, reason, actor) {
    const normalizedWithdrawalId = String(withdrawalId || '').trim();
    const normalizedDecision = normalizeWithdrawalStatus(decision);
    if (!['APPROVED', 'REJECTED'].includes(normalizedDecision)) {
      throw new Error('Decision must be APPROVED or REJECTED');
    }

    const existing = await adminWithdrawals.findOne({ id: normalizedWithdrawalId });
    if (!existing) {
      throw new Error('Withdrawal request not found');
    }

    const currentStatus = String(existing.status || '').trim().toUpperCase();
    if (currentStatus === normalizedDecision) {
      return existing;
    }
    if (currentStatus !== 'PENDING') {
      throw new Error('Only pending withdrawals can be reviewed');
    }

    if (walletService && typeof walletService.processWithdrawalRequest === 'function') {
      const targetWalletStatus = normalizedDecision === 'APPROVED' ? 'sent' : 'rejected';
      await walletService.processWithdrawalRequest(existing.requestId || existing.id, targetWalletStatus, {
        isAdmin: true,
        id: actor.id,
        username: actor.role || 'admin',
        reason
      });
    }

    const now = new Date();
    const result = await adminWithdrawals.findOneAndUpdate(
      { id: normalizedWithdrawalId },
      {
        $set: {
          status: normalizedDecision,
          reviewedBy: actor.id,
          reviewedByRole: actor.role,
          reviewReason: String(reason || ''),
          reviewedAt: now,
          updatedAt: now
        }
      },
      { returnDocument: 'after' }
    );

    const _doc = result?.value ?? result;
    if (!_doc) {
      throw new Error('Withdrawal request not found');
    }

    return _doc;
  }

  async function setCoinWithdrawalConfig(coin, payload) {
    const normalizedCoin = String(coin || '').trim().toUpperCase();
    if (!normalizedCoin) {
      throw new Error('Coin is required');
    }

    const existing = await adminWalletConfig.findOne({ coin: normalizedCoin });
    const baseConfig = existing ? normalizeWalletConfigDoc(existing) : buildDefaultWalletConfig(normalizedCoin);

    const patch = {
      updatedAt: new Date()
    };

    if (payload.withdrawalsEnabled !== undefined) {
      patch.withdrawalsEnabled = Boolean(payload.withdrawalsEnabled);
    }
    if (payload.depositsEnabled !== undefined) {
      patch.depositsEnabled = Boolean(payload.depositsEnabled);
    }
    if (payload.networkFee !== undefined) {
      patch.networkFee = toNumber(payload.networkFee, 0);
    }
    if (payload.minWithdrawal !== undefined) {
      patch.minWithdrawal = toNumber(payload.minWithdrawal, 0);
    }
    if (payload.maxWithdrawal !== undefined) {
      patch.maxWithdrawal = toNumber(payload.maxWithdrawal, 0);
    }
    if (normalizedCoin === 'USDT') {
      if (payload.supportedNetworks !== undefined) {
        patch.supportedNetworks = normalizeSupportedNetworks(payload.supportedNetworks);
      }
      if (payload.defaultNetwork !== undefined) {
        const candidate = normalizeNetwork(payload.defaultNetwork);
        if (!candidate) {
          throw new Error('Invalid default network');
        }
        const effectiveNetworks = Array.isArray(patch.supportedNetworks) ? patch.supportedNetworks : baseConfig.supportedNetworks;
        if (!effectiveNetworks.includes(candidate)) {
          throw new Error('Default network must be included in supported networks');
        }
        patch.defaultNetwork = candidate;
      }
      if (payload.depositAddresses !== undefined) {
        const incomingAddresses = normalizeDepositAddresses(payload.depositAddresses);
        patch.depositAddresses = {
          ...baseConfig.depositAddresses,
          ...incomingAddresses
        };
      }
      if (payload.minDepositConfirmations !== undefined) {
        const incomingConfirmations = normalizeMinDepositConfirmations(payload.minDepositConfirmations);
        patch.minDepositConfirmations = {
          ...baseConfig.minDepositConfirmations,
          ...incomingConfirmations
        };
      }
    }

    await adminWalletConfig.updateOne(
      { coin: normalizedCoin },
      {
        $set: {
          ...patch,
          coin: normalizedCoin
        },
        $setOnInsert: {
          ...buildDefaultWalletConfig(normalizedCoin),
          coin: normalizedCoin
        }
      },
      { upsert: true }
    );

    const updated = await adminWalletConfig.findOne({ coin: normalizedCoin });
    return normalizeWalletConfigDoc(updated || buildDefaultWalletConfig(normalizedCoin));
  }

  async function getCoinWalletConfig(coin) {
    const normalizedCoin = String(coin || '').trim().toUpperCase();
    if (!normalizedCoin) {
      throw new Error('Coin is required');
    }

    const doc = await adminWalletConfig.findOne({ coin: normalizedCoin });
    return normalizeWalletConfigDoc(doc || buildDefaultWalletConfig(normalizedCoin));
  }

  async function getUserDepositConfig(coin = 'USDT') {
    const normalizedCoin = String(coin || 'USDT')
      .trim()
      .toUpperCase();
    const config = await getCoinWalletConfig(normalizedCoin);

    if (normalizedCoin !== 'USDT') {
      return {
        coin: normalizedCoin,
        depositsEnabled: Boolean(config.depositsEnabled),
        defaultNetwork: '',
        networks: []
      };
    }

    const networks = config.supportedNetworks.map((network) => ({
      network,
      address: sanitizeAddress(config.depositAddresses?.[network]),
      minConfirmations: Math.max(1, Number(config.minDepositConfirmations?.[network] || 1)),
      enabled: Boolean(config.depositsEnabled) && Boolean(sanitizeAddress(config.depositAddresses?.[network]))
    }));

    return {
      coin: normalizedCoin,
      token: 'USDT',
      depositsEnabled: Boolean(config.depositsEnabled),
      defaultNetwork: config.defaultNetwork || 'TRC20',
      networks
    };
  }

  async function listHotWalletBalances() {
    return adminHotWallets.find({}).sort({ coin: 1 }).toArray();
  }

  async function listSpotPairs() {
    return adminSpotPairs.find({}).sort({ symbol: 1 }).toArray();
  }

  async function updateSpotPair(symbol, patch = {}) {
    const normalizedSymbol = String(symbol || '').trim().toUpperCase();
    if (!normalizedSymbol) {
      throw new Error('Symbol is required');
    }

    const update = {
      updatedAt: new Date()
    };

    if (patch.enabled !== undefined) {
      update.enabled = Boolean(patch.enabled);
    }
    if (patch.makerFee !== undefined) {
      update.makerFee = toNumber(patch.makerFee, 0);
    }
    if (patch.takerFee !== undefined) {
      update.takerFee = toNumber(patch.takerFee, 0);
    }
    if (patch.pricePrecision !== undefined) {
      update.pricePrecision = Math.max(0, Number.parseInt(patch.pricePrecision, 10) || 0);
    }

    await adminSpotPairs.updateOne(
      { symbol: normalizedSymbol },
      {
        $set: {
          symbol: normalizedSymbol,
          ...update
        },
        $setOnInsert: {
          enabled: true,
          makerFee: 0.001,
          takerFee: 0.001,
          pricePrecision: 2
        }
      },
      { upsert: true }
    );

    return adminSpotPairs.findOne({ symbol: normalizedSymbol });
  }

  async function forceCancelSpotOrder(orderId, actor) {
    const now = Date.now();
    const result = await tradeOrders.findOneAndUpdate(
      { id: String(orderId || '').trim() },
      {
        $set: {
          status: 'CANCELLED_BY_ADMIN',
          cancelledBy: actor.id,
          cancelledAt: now,
          updatedAt: now
        }
      },
      { returnDocument: 'after' }
    );

    const _doc = result?.value ?? result;
    if (!_doc) {
      throw new Error('Trade order not found');
    }

    return _doc;
  }

  async function listSpotTrades(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const symbol = String(params.symbol || '').trim().toUpperCase();
    const query = {};
    if (symbol) {
      query.symbol = symbol;
    }

    const rows = await tradeOrders.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
    const total = await tradeOrders.countDocuments(query);
    return { page, limit, total, trades: rows };
  }

  async function getSpotOrderBook(symbol) {
    const normalizedSymbol = String(symbol || 'BTCUSDT').trim().toUpperCase();
    const latestTrades = await tradeOrders
      .find({ symbol: normalizedSymbol })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();

    const basePrice = latestTrades[0]?.referencePrice || latestTrades[0]?.price || 50000;
    const asks = [];
    const bids = [];
    for (let i = 0; i < 12; i += 1) {
      asks.push({
        price: Number((basePrice + i * 1.5).toFixed(2)),
        quantity: Number((Math.random() * 2 + 0.1).toFixed(4)),
        side: 'ask'
      });
      bids.push({
        price: Number((basePrice - i * 1.5).toFixed(2)),
        quantity: Number((Math.random() * 2 + 0.1).toFixed(4)),
        side: 'bid'
      });
    }

    return {
      symbol: normalizedSymbol,
      source: latestTrades.length > 0 ? 'trade_orders' : 'synthetic',
      asks,
      bids,
      updatedAt: new Date().toISOString()
    };
  }

  async function listP2PAds(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const side = String(params.side || '').trim().toLowerCase();
    const statusParam = String(params.status || '').trim().toUpperCase();
    const query = {};
    if (['buy', 'sell'].includes(side)) {
      query.side = side;
    }
    if (statusParam === 'ACTIVE') {
      query.$and = [
        { $or: [{ status: 'ACTIVE' }, { status: { $exists: false } }] },
        { $or: [{ moderationStatus: 'APPROVED' }, { moderationStatus: { $exists: false } }] }
      ];
    } else if (statusParam && statusParam !== 'ALL') {
      query.status = statusParam;
    }

    const [rows, total] = await Promise.all([
      p2pOffers.find(query).sort({ updatedAt: -1 }).skip(skip).limit(limit).toArray(),
      p2pOffers.countDocuments(query)
    ]);
    return { page, limit, total, ads: rows };
  }

  async function updateP2PAd(offerId, fields = {}) {
    const cleanId = String(offerId || '').trim();
    if (!cleanId) throw Object.assign(new Error('Missing offer ID'), { status: 400 });
    const numFields = ['completionRate', 'orders', 'price', 'minLimit', 'maxLimit', 'availableAmount', 'available'];
    const $set = { updatedAt: new Date() };
    for (const key of numFields) {
      if (fields[key] !== undefined) $set[key] = Number(fields[key]);
    }
    if (fields.payments !== undefined) $set.payments = fields.payments;
    if (fields.releaseTime !== undefined) $set.releaseTime = String(fields.releaseTime);
    if (fields.status !== undefined) $set.status = String(fields.status);
    const result = await p2pOffers.updateOne({ id: cleanId }, { $set });
    if (result.matchedCount === 0) {
      throw Object.assign(new Error(`P2P offer not found: ${cleanId}`), { status: 404 });
    }
    // Store admin-set rate/orders in a dedicated collection that has no schema
    // validator — this is the reliable signal that bypasses dynamic stats.
    const rateOverride = { offerId: cleanId, updatedAt: new Date() };
    if (fields.completionRate !== undefined) rateOverride.completionRate = Number(fields.completionRate);
    if (fields.orders !== undefined) rateOverride.orders = Number(fields.orders);
    await p2pAdminRates.updateOne({ offerId: cleanId }, { $set: rateOverride }, { upsert: true });
    const savedRate = await p2pAdminRates.findOne({ offerId: cleanId }, { projection: { _id: 0 } });
    return { id: cleanId, ...($set), matchedCount: result.matchedCount, modifiedCount: result.modifiedCount, _adminRate: savedRate || {} };
  }

  async function reviewP2PAd(offerId, decision, reason, actor) {
    const normalizedDecision = String(decision || '').trim().toUpperCase();
    if (!['APPROVED', 'REJECTED', 'SUSPENDED'].includes(normalizedDecision)) {
      throw new Error('Invalid ad decision');
    }

    const result = await p2pOffers.findOneAndUpdate(
      { id: String(offerId || '').trim() },
      {
        $set: {
          moderationStatus: normalizedDecision,
          moderationReason: String(reason || ''),
          moderatedBy: actor.id,
          moderatedAt: new Date(),
          updatedAt: new Date()
        }
      },
      { returnDocument: 'after' }
    );

    const _doc = result?.value ?? result;
    if (!_doc) {
      throw new Error('P2P offer not found');
    }

    return _doc;
  }

  // Backs the admin panel's "Running Trades" / "Completed" / "Cancelled" P2P
  // Control tabs. The frontend passes status=ACTIVE for the Running Trades
  // tab (not a real order status — it means "not yet in a terminal state"),
  // so that's mapped to every non-terminal status here.
  const P2P_TERMINAL_STATUSES = ['COMPLETED', 'CANCELLED', 'EXPIRED'];
  const P2P_NON_TERMINAL_STATUSES = ['CREATED', 'PENDING', 'PAYMENT_SENT', 'PAID', 'DISPUTED'];

  async function listP2PTrades(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const statusParam = String(params.status || '').trim().toUpperCase();

    const query = {};
    if (statusParam === 'ACTIVE') {
      query.status = { $in: P2P_NON_TERMINAL_STATUSES };
    } else if (statusParam) {
      query.status = statusParam;
    }

    // the dashboard shows chats only for disputes, and asks for these lists every half minute
    const [rows, total] = await Promise.all([
      p2pOrders
        .find(query, statusParam === 'DISPUTED' ? {} : { projection: { messages: 0 } })
        // finished orders: newest completion first (updatedAt moves when chat continues after release)
        .sort(statusParam === 'COMPLETED' ? { completedAt: -1, updatedAt: -1 } : { updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      p2pOrders.countDocuments(query)
    ]);
    return {
      page,
      limit,
      total,
      trades: rows.map((row) => ({
        ...row,
        buyerUserId: String(row.buyerUserId || row.buyerId || '').trim(),
        sellerUserId: String(row.sellerUserId || row.sellerId || '').trim(),
        buyerUsername: String(row.buyerUsername || '').trim(),
        sellerUsername: String(row.sellerUsername || '').trim()
      }))
    };
  }

  async function listP2PDisputes(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const query = { status: { $in: ['DISPUTED', 'RESOLVED'] } };
    const [rows, total] = await Promise.all([
      orderChatCacheFor(p2pOrders).find([
        { $match: query },
        { $sort: { updatedAt: -1 } },
        { $skip: skip },
        { $limit: limit }
      ]),
      p2pOrders.countDocuments(query)
    ]);
    return {
      page,
      limit,
      total,
      disputes: rows.map((row) => ({
        ...row,
        buyerUserId: String(row.buyerUserId || row.buyerId || '').trim(),
        sellerUserId: String(row.sellerUserId || row.sellerId || '').trim(),
        buyerUsername: String(row.buyerUsername || '').trim(),
        sellerUsername: String(row.sellerUsername || '').trim(),
        appealDetails: normalizeAdminAppealDetails(row.appealDetails),
        chatMessages: Array.isArray(row.messages) ? row.messages : []
      }))
    };
  }

  async function manualReleaseEscrow(orderId, actor) {
    const order = await p2pOrders.findOne({ id: String(orderId || '').trim() });
    if (!order) {
      throw new Error('Order not found');
    }

    const label = String(actor?.email || actor?.username || actor?.id || 'admin');
    const released = await walletService.releaseOrder(order.id, null, { admin: { label } });

    return released;
  }

  async function adminReplyP2PDispute(orderId, message, actor) {
    const order = await p2pOrders.findOne({ id: String(orderId || '').trim() });
    if (!order) throw new Error('Order not found');
    const now = Date.now();
    const msg = {
      id: `msg_${now}_admin`,
      sender: 'Support',
      senderName: 'BX Support',
      senderRole: 'admin',
      text: String(message || '').trim(),
      createdAt: now
    };
    await p2pOrders.updateOne({ id: order.id }, { $push: { messages: msg }, $set: { updatedAt: now } });
    return p2pOrders.findOne({ id: order.id });
  }

  async function freezeEscrow(orderId, actor) {
    const order = await p2pOrders.findOne({ id: String(orderId || '').trim() });
    if (!order) {
      throw new Error('Order not found');
    }

    const now = Date.now();
    await p2pOrders.updateOne(
      { id: order.id },
      {
        $set: {
          status: 'DISPUTED',
          updatedAt: now,
          frozenByAdmin: actor.id,
          frozenAt: now
        },
        $push: {
          messages: {
            id: `msg_${now}_admin_freeze`,
            sender: 'Support',
            senderName: 'BX Support',
            senderRole: 'admin',
            text: 'Escrow frozen by admin for compliance review.',
            createdAt: now
          }
        }
      }
    );

    return p2pOrders.findOne({ id: order.id });
  }

  async function getP2PSettings() {
    const row = await adminP2PConfig.findOne({ key: 'global' });
    return row?.value || {
      p2pFeePercent: 0.1,
      minOrderLimit: 100,
      maxOrderLimit: 200000,
      autoExpiryMinutes: 15
    };
  }

  async function updateP2PSettings(payload = {}) {
    const current = await getP2PSettings();
    const next = {
      p2pFeePercent:
        payload.p2pFeePercent !== undefined ? toNumber(payload.p2pFeePercent, current.p2pFeePercent) : current.p2pFeePercent,
      minOrderLimit:
        payload.minOrderLimit !== undefined ? Math.max(0, Number.parseInt(payload.minOrderLimit, 10) || 0) : current.minOrderLimit,
      maxOrderLimit:
        payload.maxOrderLimit !== undefined ? Math.max(0, Number.parseInt(payload.maxOrderLimit, 10) || 0) : current.maxOrderLimit,
      autoExpiryMinutes:
        payload.autoExpiryMinutes !== undefined
          ? Math.max(1, Number.parseInt(payload.autoExpiryMinutes, 10) || 15)
          : current.autoExpiryMinutes
    };

    await adminP2PConfig.updateOne(
      { key: 'global' },
      {
        $set: {
          value: next,
          updatedAt: new Date()
        },
        $setOnInsert: {
          key: 'global'
        }
      },
      { upsert: true }
    );

    return next;
  }

  async function cleanupDemoP2PAds(actor = {}) {
    if (!walletService || typeof walletService.cleanupDemoAds !== 'function') {
      throw new Error('Wallet service cleanup action is not configured.');
    }

    const result = await walletService.cleanupDemoAds({
      id: actor.id,
      email: actor.email
    });

    return {
      cleanedCount: Number(result?.cleanedCount || 0),
      unlockedCount: Number(result?.unlockedCount || 0)
    };
  }

  async function getRevenueSummary() {
    const now = Date.now();
    const dayStart = new Date(now - 24 * 60 * 60 * 1000);
    const weekStart = new Date(now - 7 * 24 * 60 * 60 * 1000);
    const monthStart = new Date(now - 30 * 24 * 60 * 60 * 1000);

    const [platformSettingsRow, tradeRows, p2pRows, withdrawalRows] = await Promise.all([
      adminPlatformSettings.findOne({ key: 'global' }),
      tradeOrders
        .find({ createdAt: { $gte: monthStart } })
        .project({ amountUsdt: 1, createdAt: 1, status: 1 })
        .toArray(),
      p2pOrders
        .find({ updatedAt: { $gte: monthStart.getTime() } })
        .project({ amountInr: 1, status: 1, updatedAt: 1 })
        .toArray(),
      adminWithdrawals
        .find({ createdAt: { $gte: monthStart } })
        .project({ fee: 1, status: 1, createdAt: 1 })
        .toArray()
    ]);

    const globalFees = platformSettingsRow?.value?.globalTradingFees || { maker: 0.001, taker: 0.001 };
    const spotFeePercent = (toNumber(globalFees.maker, 0) + toNumber(globalFees.taker, 0)) / 2;
    const p2pFeePercent = toNumber((await getP2PSettings()).p2pFeePercent, 0) / 100;

    let todayRevenue = 0;
    let weekRevenue = 0;
    let monthRevenue = 0;
    let spotRevenueMonth = 0;
    let p2pRevenueMonth = 0;
    let withdrawalRevenueMonth = 0;
    let tradingVolumeMonth = 0;

    const trendMap = new Map();

    for (const trade of tradeRows) {
      const amountUsdt = toNumber(trade.amountUsdt, 0);
      tradingVolumeMonth += amountUsdt;
      const fee = amountUsdt * spotFeePercent;
      spotRevenueMonth += fee;

      const createdAt = toDate(trade.createdAt);
      const ts = createdAt.getTime();
      if (ts >= dayStart.getTime()) {
        todayRevenue += fee;
      }
      if (ts >= weekStart.getTime()) {
        weekRevenue += fee;
      }
      if (ts >= monthStart.getTime()) {
        monthRevenue += fee;
      }

      const dayKey = createdAt.toISOString().slice(0, 10);
      trendMap.set(dayKey, toNumber(trendMap.get(dayKey), 0) + fee);
    }

    for (const order of p2pRows) {
      const amountInr = toNumber(order.amountInr, 0);
      const fee = amountInr * p2pFeePercent;
      p2pRevenueMonth += fee;

      const ts = toNumber(order.updatedAt, 0);
      if (ts >= dayStart.getTime()) {
        todayRevenue += fee;
      }
      if (ts >= weekStart.getTime()) {
        weekRevenue += fee;
      }
      if (ts >= monthStart.getTime()) {
        monthRevenue += fee;
      }

      const dayKey = toDate(ts || Date.now()).toISOString().slice(0, 10);
      trendMap.set(dayKey, toNumber(trendMap.get(dayKey), 0) + fee);
    }

    for (const withdrawal of withdrawalRows) {
      const fee = toNumber(withdrawal.fee, 0);
      withdrawalRevenueMonth += fee;
      const createdAt = toDate(withdrawal.createdAt);
      const ts = createdAt.getTime();
      if (ts >= dayStart.getTime()) {
        todayRevenue += fee;
      }
      if (ts >= weekStart.getTime()) {
        weekRevenue += fee;
      }
      if (ts >= monthStart.getTime()) {
        monthRevenue += fee;
      }

      const dayKey = createdAt.toISOString().slice(0, 10);
      trendMap.set(dayKey, toNumber(trendMap.get(dayKey), 0) + fee);
    }

    const trend = Array.from(trendMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([date, revenue]) => ({ date, revenue: Number(revenue.toFixed(2)) }));

    const activeUsers = await p2pUserSessions.countDocuments({ expiresAt: { $gte: new Date() } });

    return {
      totalRevenue: {
        today: Number(todayRevenue.toFixed(2)),
        week: Number(weekRevenue.toFixed(2)),
        month: Number(monthRevenue.toFixed(2))
      },
      spotFeeEarnings: Number(spotRevenueMonth.toFixed(2)),
      p2pEarnings: Number(p2pRevenueMonth.toFixed(2)),
      withdrawalFeeEarnings: Number(withdrawalRevenueMonth.toFixed(2)),
      totalActiveUsers: activeUsers,
      totalTradingVolume: Number(tradingVolumeMonth.toFixed(2)),
      trend
    };
  }

  async function getPlatformSettings() {
    const current = await adminPlatformSettings.findOne({ key: 'global' });
    return current?.value || getDefaultPlatformSettings();
  }

  async function updatePlatformSettings(patch = {}, actorId = 'system') {
    const current = await getPlatformSettings();
    const next = {
      ...current,
      ...patch,
      features: {
        ...(current.features || {}),
        ...(patch.features || {})
      },
      globalTradingFees: {
        ...(current.globalTradingFees || {}),
        ...(patch.globalTradingFees || {})
      },
      compliance: {
        ...(current.compliance || {}),
        ...(patch.compliance || {})
      }
    };

    await adminPlatformSettings.updateOne(
      { key: 'global' },
      {
        $set: {
          key: 'global',
          value: next,
          updatedBy: actorId,
          updatedAt: new Date()
        }
      },
      { upsert: true }
    );

    return next;
  }

  async function getSiteContent(key) {
    const current = await siteContent.findOne({ key });
    return current?.value || null;
  }

  async function setSiteContent(key, value, actorId = 'system') {
    await siteContent.updateOne(
      { key },
      {
        $set: {
          key,
          value,
          updatedBy: actorId,
          updatedAt: new Date()
        }
      },
      { upsert: true }
    );

    return value;
  }

  async function listComplianceFlags(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const rows = await adminComplianceFlags.find({}).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
    const total = await adminComplianceFlags.countDocuments({});
    return { page, limit, total, flags: rows };
  }

  async function createComplianceFlag(payload, actor) {
    const record = {
      id: makeId('cmp'),
      userId: String(payload.userId || '').trim(),
      type: String(payload.type || 'SUSPICIOUS_ACTIVITY').trim().toUpperCase(),
      severity: String(payload.severity || 'MEDIUM').trim().toUpperCase(),
      reason: String(payload.reason || '').trim(),
      status: 'OPEN',
      createdBy: actor.id,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    await adminComplianceFlags.insertOne(record);
    return record;
  }

  async function exportTransactionsCsv() {
    const [p2pTx, spotTx] = await Promise.all([
      p2pOrders
        .find({})
        .project({ id: 1, reference: 1, status: 1, amountInr: 1, assetAmount: 1, updatedAt: 1, buyerUserId: 1, sellerUserId: 1 })
        .sort({ updatedAt: -1 })
        .limit(2000)
        .toArray(),
      tradeOrders
        .find({})
        .project({ id: 1, symbol: 1, side: 1, amountUsdt: 1, estimatedQty: 1, status: 1, createdAt: 1, userId: 1 })
        .sort({ createdAt: -1 })
        .limit(2000)
        .toArray()
    ]);

    const rows = [
      ['source', 'id', 'reference', 'userId', 'counterparty', 'symbol', 'side', 'status', 'amount', 'qty', 'timestamp'].join(',')
    ];

    for (const row of p2pTx) {
      rows.push(
        [
          'p2p',
          row.id,
          row.reference,
          row.buyerUserId,
          row.sellerUserId,
          row.asset,
          row.side,
          row.status,
          row.amountInr,
          row.assetAmount,
          toDate(row.updatedAt).toISOString()
        ]
          .map((item) => `"${String(item ?? '').replace(/"/g, '""')}"`)
          .join(',')
      );
    }

    for (const row of spotTx) {
      rows.push(
        [
          'spot',
          row.id,
          '',
          row.userId,
          '',
          row.symbol,
          row.side,
          row.status,
          row.amountUsdt,
          row.estimatedQty,
          toDate(row.createdAt).toISOString()
        ]
          .map((item) => `"${String(item ?? '').replace(/"/g, '""')}"`)
          .join(',')
      );
    }

    return rows.join('\n');
  }

  async function listSupportTickets(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const status = String(params.status || '').trim().toUpperCase();
    const query = {};
    if (status) {
      query.status = status;
    }

    // the list shows text only; an opened ticket is loaded with its photos
    const [rows, total] = await Promise.all([
      adminSupportTickets.find(query, { projection: { 'messages.image': 0 } }).sort({ updatedAt: -1 }).skip(skip).limit(limit).toArray(),
      adminSupportTickets.countDocuments(query)
    ]);

    return { page, limit, total, tickets: rows };
  }

  // Bulk-close every non-closed ticket in one DB op (used by the "✓ All" button).
  async function closeAllSupportTickets() {
    const result = await adminSupportTickets.updateMany(
      { status: { $ne: 'CLOSED' } },
      { $set: { status: 'CLOSED', updatedAt: new Date() } }
    );
    return { closed: result.modifiedCount || 0 };
  }

  async function createSupportTicket(data) {
    await adminSupportTickets.insertOne(data);
    return data;
  }

  async function ensureDemoSupportTicket() {
    const count = await adminSupportTickets.countDocuments({});
    if (count > 0) {
      return;
    }

    await adminSupportTickets.insertOne({
      id: makeId('tkt'),
      userId: 'usr_demo_user',
      subject: 'Unable to release P2P order',
      status: 'OPEN',
      priority: 'HIGH',
      assignedTo: '',
      messages: [
        {
          id: makeId('tmsg'),
          sender: 'user',
          text: 'I marked payment done but seller did not release.',
          createdAt: new Date()
        }
      ],
      createdAt: new Date(),
      updatedAt: new Date()
    });
  }

  async function replySupportTicket(ticketId, message, actor) {
    const now = new Date();
    const msg = {
      id: makeId('tmsg'),
      sender: actor.email,
      senderRole: actor.role,
      text: String(message || '').trim(),
      createdAt: now
    };

    const result = await adminSupportTickets.findOneAndUpdate(
      { id: String(ticketId || '').trim() },
      {
        $push: {
          messages: msg
        },
        $set: {
          status: 'IN_PROGRESS',
          updatedAt: now
        }
      },
      { returnDocument: 'after' }
    );

    const doc = result?.value ?? result;
    if (!doc) throw new Error('Ticket not found');
    return doc;
  }

  async function updateSupportTicketStatus(ticketId, status) {
    const normalized = String(status || '').trim().toUpperCase();
    if (!['OPEN', 'IN_PROGRESS', 'CLOSED'].includes(normalized)) {
      throw new Error('Invalid status');
    }

    const result = await adminSupportTickets.findOneAndUpdate(
      { id: String(ticketId || '').trim() },
      {
        $set: {
          status: normalized,
          updatedAt: new Date()
        }
      },
      { returnDocument: 'after' }
    );

    const doc = result?.value ?? result;
    if (!doc) throw new Error('Ticket not found');
    return doc;
  }

  async function assignSupportTicket(ticketId, adminId) {
    const result = await adminSupportTickets.findOneAndUpdate(
      { id: String(ticketId || '').trim() },
      {
        $set: {
          assignedTo: String(adminId || '').trim(),
          updatedAt: new Date()
        }
      },
      { returnDocument: 'after' }
    );

    const doc = result?.value ?? result;
    if (!doc) throw new Error('Ticket not found');
    return doc;
  }

  async function getSupportTicket(ticketId) {
    const ticket = await adminSupportTickets.findOne({ id: String(ticketId || '').trim() });
    if (!ticket) {
      throw Object.assign(new Error('Ticket not found'), { status: 404 });
    }
    return ticket;
  }

  async function markTicketReadByUser(ticketId) {
    await adminSupportTickets.updateOne(
      { id: String(ticketId) },
      { $set: { lastReadByUserAt: new Date() } }
    );
  }

  async function getMonitoringOverview() {
    const now = new Date();
    const last10Min = new Date(Date.now() - 10 * 60 * 1000);

    const [activeUsers, activeAdmins, failedLogins, apiRequests, latestAudit] = await Promise.all([
      p2pUserSessions.countDocuments({ expiresAt: { $gte: now } }),
      adminSessionsV2.countDocuments({ expiresAt: { $gte: now }, revokedAt: null }),
      adminLoginHistory.countDocuments({ success: false, createdAt: { $gte: last10Min } }),
      adminApiLogs.countDocuments({ createdAt: { $gte: last10Min } }),
      adminAuditLogs.find({}).sort({ createdAt: -1 }).limit(10).toArray()
    ]);

    return {
      activeUsers,
      activeAdmins,
      failedLoginAttemptsLast10Min: failedLogins,
      apiRequestsLast10Min: apiRequests,
      dbConnected: Boolean(isDbConnected && isDbConnected()),
      recentAudit: latestAudit
    };
  }

  async function listApiLogs(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const rows = await adminApiLogs.find({}).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
    const total = await adminApiLogs.countDocuments({});
    return { page, limit, total, logs: rows };
  }

  async function listAuditLogs(params = {}) {
    const { page, limit, skip } = parsePagination(params);
    const rows = await adminAuditLogs.find({}).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
    const total = await adminAuditLogs.countDocuments({});
    return { page, limit, total, logs: rows };
  }

  return {
    ADMIN_ROLES,
    USER_STATUSES,
    sanitizeAdmin,
    normalizeAdminRole,
    ensureIndexes,
    ensureDefaults,
    seedAdminUser,
    getAdminByEmail,
    getAdminByIdentifier,
    getAdminById,
    createAdminSession,
    verifyAdminAccessToken,
    rotateAdminRefreshToken,
    revokeAdminRefreshToken,
    revokeAdminSessionById,
    writeLoginHistory,
    writeAuditLog,
    writeApiLog,
    listUsers,
    getUserById,
    getP2POrderChat,
    upsertUserProfile,
    updateUserStatus,
    blockUserDevice,
    unblockUserDevice,
    blockUserIp,
    unblockUserIp,
    resetUserPassword,
    adjustUserBalance,
    getUserKyc,
    getKycDocuments,
    reviewKycAddress,
    reviewKyc,
    getWalletOverview,
    listDeposits,
    listUserDeposits,
    createDepositRequest,
    reviewDeposit,
    listWithdrawals,
    markWithdrawalsChanged,
    createWithdrawalRequest,
    reviewWithdrawal,
    getCoinWalletConfig,
    getUserDepositConfig,
    setCoinWithdrawalConfig,
    listHotWalletBalances,
    listSpotPairs,
    updateSpotPair,
    forceCancelSpotOrder,
    listSpotTrades,
    getSpotOrderBook,
    listP2PAds,
    updateP2PAd,
    listP2PTrades,
    reviewP2PAd,
    listP2PDisputes,
    manualReleaseEscrow,
    freezeEscrow,
    adminReplyP2PDispute,
    getP2PSettings,
    updateP2PSettings,
    cleanupDemoP2PAds,
    getRevenueSummary,
    getPlatformSettings,
    updatePlatformSettings,
    getSiteContent,
    setSiteContent,
    listComplianceFlags,
    createComplianceFlag,
    exportTransactionsCsv,
    listSupportTickets,
    getSupportTicket,
    markTicketReadByUser,
    ensureDemoSupportTicket,
    closeAllSupportTickets,
    createSupportTicket,
    replySupportTicket,
    updateSupportTicketStatus,
    assignSupportTicket,
    getMonitoringOverview,
    listApiLogs,
    listAuditLogs,
    makeP2PUserId
  };
}

module.exports = {
  createAdminStore,
  ADMIN_ROLES,
  makeP2PUserId
};
