const { buildLedgerEntry } = require('../models/Ledger');
const { participantRole } = require('./p2p-participants');
const {
  toAmount,
  sanitizeWallet,
  resolveAvailableBalance,
  resolveLockedBalance,
  resolveMerchantDepositLocked
} = require('../models/UserWallet');
const { buildWithdrawalRequest, normalizeWithdrawalStatus, toWithdrawalResponse } = require('../models/WithdrawalRequest');
const { normalizeP2PAdPayload, buildP2PAdDocument } = require('../models/P2PAd');

const ACTIVE_ORDER_STATUSES = ['CREATED', 'PAYMENT_SENT', 'PENDING', 'PAID', 'DISPUTED'];
const CANCELLABLE_ORDER_STATUSES = ['CREATED', 'PENDING', 'PAYMENT_SENT', 'PAID'];
const EXPIRABLE_ORDER_STATUSES = ['CREATED'];
const PAYMENT_MARKED_ORDER_STATUSES = ['PAYMENT_SENT', 'PAID'];
// Wallet errors that are raised before any balance has been written.
const WALLET_UNTOUCHED_ERRORS = ['INSUFFICIENT_BALANCE', 'INSUFFICIENT_LOCKED_BALANCE', 'WALLET_NOT_FOUND', 'WALLET_CONFLICT'];
// A release normally takes seconds. A lock older than this was left behind by a
// release that did not finish, and the order may then be appealed to support.
const STALE_RELEASE_LOCK_MS = 2 * 60 * 1000;
const RELEASE_CLAIMED_MESSAGE = 'This order is already being released. Refresh the order in a moment.';
const ADMIN_CLAIMED_MESSAGE = 'A release of this order is running or did not finish. Refresh in a moment; if it stays like this, check the ledger for this order before changing anything.';

function buildAdminMessage(now, kind, text) {
  return { id: `msg_${now}_${kind}`, sender: 'Support', senderName: 'BX Support', senderRole: 'admin', text, createdAt: now };
}

const TX_OPTIONS = {
  readPreference: 'primary',
  readConcern: { level: 'local' },
  writeConcern: { w: 'majority' }
};

function createAppError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function resolveActorUserId(actor) {
  return String(actor?.userId || actor?.id || '').trim();
}

function buildP2PSystemMessage(now, suffix, role, text) {
  return {
    id: `msg_${now}_${suffix}_${Math.floor(Math.random() * 1000)}`,
    sender: 'System',
    senderRole: 'system',
    messageType: 'system',
    isSystem: true,
    role,
    text,
    createdAt: now
  };
}

function normalizeAppealAttachments(items = [], at = Date.now()) {
  if (!Array.isArray(items)) {
    return [];
  }

  return items
    .slice(0, 3)
    .map((item, index) => {
      const dataUrl = typeof item === 'string'
        ? item.trim()
        : String(item?.dataUrl || item?.imageBase64 || item?.imageUrl || '').trim();
      if (!dataUrl) {
        return null;
      }
      return {
        id: `appeal_file_${at}_${index}`,
        name: typeof item === 'object' && item ? String(item.name || `appeal-${index + 1}.png`).trim() : `appeal-${index + 1}.png`,
        dataUrl,
        uploadedAt: at
      };
    })
    .filter(Boolean);
}

function normalizeAppealDetails(payload = {}, actor = {}, order = {}) {
  const now = Date.now();
  const type = String(payload?.appealType || payload?.type || '').trim();
  const reason = String(payload?.appealReason || payload?.reason || '').trim();
  const attachments = normalizeAppealAttachments(payload?.appealImages || payload?.attachments, now);

  if (!type && !reason && attachments.length === 0) {
    return null;
  }

  return {
    type,
    reason,
    attachments,
    submittedAt: now,
    submittedBy: {
      userId: String(actor?.id || actor?.userId || '').trim(),
      username: String(actor?.username || actor?.name || '').trim(),
      role: String(actor?.role || '').trim()
    },
    orderSnapshot: {
      orderId: String(order?.id || '').trim(),
      reference: String(order?.reference || '').trim(),
      amountInr: toAmount(order?.amountInr),
      assetAmount: toAmount(order?.assetAmount),
      asset: String(order?.asset || 'USDT').trim().toUpperCase()
    }
  };
}

function makeSeedUserId(advertiser) {
  const slug = String(advertiser || 'marketmaker')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);

  return `seed_${slug || 'marketmaker'}`;
}

function normalizeReference(reference, fallbackType, fallbackReferenceId) {
  if (typeof reference === 'string') {
    return {
      referenceId: String(reference).trim() || fallbackReferenceId,
      type: fallbackType,
      currency: 'USDT',
      metadata: {}
    };
  }

  const candidate = reference && typeof reference === 'object' ? reference : {};

  return {
    referenceId:
      String(candidate.referenceId || candidate.id || '').trim() ||
      fallbackReferenceId ||
      `ref_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    type: String(candidate.type || fallbackType || '').trim().toLowerCase() || fallbackType,
    currency: String(candidate.currency || 'USDT')
      .trim()
      .toUpperCase(),
    metadata: candidate.metadata && typeof candidate.metadata === 'object' ? { ...candidate.metadata } : {},
    username: String(candidate.username || '').trim(),
    fromUsername: String(candidate.fromUsername || '').trim(),
    toUsername: String(candidate.toUsername || '').trim()
  };
}

function resolveOfferLockedAmount(offer) {
  const candidates = [offer?.escrowLockedAmount, offer?.availableAmount, offer?.available];
  for (const candidate of candidates) {
    const parsed = toAmount(candidate);
    if (parsed > 0) {
      return parsed;
    }
  }
  return 0;
}

function normalizeMerchantLevel(rawLevel) {
  const level = String(rawLevel || '')
    .trim()
    .toLowerCase();
  if (['trial', 'verified', 'elite'].includes(level)) {
    return level;
  }
  return 'trial';
}

function resolveMerchantCredentialState(credential = {}) {
  const merchant = credential?.merchant && typeof credential.merchant === 'object' ? credential.merchant : {};
  const merchantLevel = normalizeMerchantLevel(merchant.level || credential.merchantLevel);
  const rawDepositLocked = Number(merchant.depositLocked);
  const depositLocked = Number.isFinite(rawDepositLocked) && rawDepositLocked > 0 ? toAmount(rawDepositLocked) : 0;
  const isMerchant = merchant.isMerchant === true || credential.isMerchant === true;
  const merchantDepositLocked = credential.merchantDepositLocked === true || depositLocked > 0;
  const activatedAtRaw = merchant.activatedAt || credential.activatedAt || null;
  const activatedAt = activatedAtRaw ? new Date(activatedAtRaw) : null;

  return {
    isMerchant,
    merchantDepositLocked,
    depositLocked,
    merchantLevel,
    activatedAt: activatedAt && !Number.isNaN(activatedAt.getTime()) ? activatedAt : null
  };
}

function ensurePositiveAmount(rawAmount, fieldName = 'Amount') {
  const amount = toAmount(rawAmount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw createAppError('INVALID_AMOUNT', `${fieldName} must be greater than 0.`);
  }
  return amount;
}

function ensureUserId(rawUserId, fieldName = 'userId') {
  const userId = String(rawUserId || '').trim();
  if (!userId) {
    throw createAppError('INVALID_USER_ID', `${fieldName} is required.`);
  }
  return userId;
}

function createWalletService(collections, mongoClient, options = {}) {
  const { wallets, p2pOrders, p2pOffers, p2pCredentials, ledgerEntries, walletFailures, withdrawalRequests, adminUserProfiles } = collections;
  const DEFAULT_USER_WALLET_BALANCE = toAmount(process.env.P2P_DEFAULT_USER_BALANCE || 0);
  const DEFAULT_SEED_WALLET_BALANCE = toAmount(process.env.P2P_DEFAULT_SEED_WALLET_BALANCE || 1000000);
  const P2P_FEE_PERCENT = Math.max(0, toAmount(process.env.P2P_FEE_PERCENT || 0));
  const P2P_REVENUE_WALLET_USER_ID = String(process.env.P2P_REVENUE_WALLET_USER_ID || 'system_revenue_wallet').trim();
  const P2P_REVENUE_WALLET_USERNAME = String(process.env.P2P_REVENUE_WALLET_USERNAME || 'Bitegit Revenue').trim();

  const beforeOperationHook =
    typeof options.beforeOperation === 'function'
      ? options.beforeOperation
      : typeof options?.hooks?.beforeOperation === 'function'
        ? options.hooks.beforeOperation
        : null;
  const afterOperationHook =
    typeof options.afterOperation === 'function'
      ? options.afterOperation
      : typeof options?.hooks?.afterOperation === 'function'
        ? options.hooks.afterOperation
        : null;
  const failedOperationHook =
    typeof options.onOperationError === 'function'
      ? options.onOperationError
      : typeof options?.hooks?.onOperationError === 'function'
        ? options.hooks.onOperationError
        : null;

  if (!mongoClient) {
    throw new Error('Mongo client is required for wallet service.');
  }

  async function logFailedBalanceAttempt(operation, payload, error) {
    try {
      await walletFailures.insertOne({
        operation,
        userId: String(payload?.userId || '').trim(),
        counterpartyUserId: String(payload?.counterpartyUserId || '').trim(),
        amount: toAmount(payload?.amount),
        referenceId: String(payload?.referenceId || '').trim(),
        reason: String(error?.message || 'Unknown wallet failure'),
        errorCode: String(error?.code || 'WALLET_ERROR'),
        metadata: payload?.metadata && typeof payload.metadata === 'object' ? payload.metadata : {},
        createdAt: new Date()
      });
    } catch (logError) {
      // Ignore logging failures to avoid masking primary error.
    }
  }

  async function runInTransaction(work) {
    let session = null;
    try {
      session = mongoClient.startSession();
      let payload = null;
      await session.withTransaction(async () => {
        payload = await work(session);
      }, TX_OPTIONS);
      return payload;
    } catch (err) {
      // Standalone MongoDB does not support transactions — fall back to no-session mode.
      if (
        err.codeName === 'IllegalOperation' ||
        err.code === 20 ||
        (err.message && (
          err.message.includes('Transaction') ||
          err.message.includes('replica set') ||
          err.message.includes('not supported')
        ))
      ) {
        return work(null);
      }
      throw err;
    } finally {
      if (session) {
        try { await session.endSession(); } catch (_) {}
      }
    }
  }

  async function ensureWallet(userId, opts = {}, session = null) {
    const normalizedUserId = ensureUserId(userId);
    const now = new Date();
    const initialBalance =
      opts.initialBalance !== undefined ? toAmount(opts.initialBalance) : DEFAULT_USER_WALLET_BALANCE;
    const normalizedUsername = String(opts.username || normalizedUserId).trim();
    const nextMerchantDepositLocked =
      opts.merchantDepositLocked !== undefined ? Boolean(opts.merchantDepositLocked) : undefined;

    const existingWallet = await wallets.findOne({ userId: normalizedUserId }, { session });
    if (existingWallet) {
      const normalizedAvailable = resolveAvailableBalance(existingWallet);
      const normalizedLocked = resolveLockedBalance(existingWallet);
      const merchantDepositLocked =
        nextMerchantDepositLocked !== undefined
          ? nextMerchantDepositLocked
          : resolveMerchantDepositLocked(existingWallet);
      await wallets.updateOne(
        { _id: existingWallet._id },
        {
          $set: {
            userId: normalizedUserId,
            username: normalizedUsername || existingWallet.username || normalizedUserId,
            availableBalance: normalizedAvailable,
            balance: normalizedAvailable,
            p2pLocked: normalizedLocked,
            lockedBalance: normalizedLocked,
            merchantDepositLocked,
            updatedAt: now
          }
        },
        { session }
      );

      const refreshedWallet = await wallets.findOne({ _id: existingWallet._id }, { session });
      return sanitizeWallet(refreshedWallet || existingWallet);
    }

    const newWallet = {
      userId: normalizedUserId,
      username: normalizedUsername,
      availableBalance: initialBalance,
      balance: initialBalance,
      p2pLocked: 0,
      lockedBalance: 0,
      merchantDepositLocked: nextMerchantDepositLocked === undefined ? false : nextMerchantDepositLocked,
      createdAt: now,
      updatedAt: now
    };

    try {
      await wallets.insertOne(newWallet, { session });

      if (initialBalance > 0) {
        const ledgerDoc = buildLedgerEntry({
          userId: normalizedUserId,
          type: 'deposit',
          amount: initialBalance,
          currency: 'USDT',
          beforeAvailable: 0,
          afterAvailable: initialBalance,
          beforeLocked: 0,
          afterLocked: 0,
          referenceId: `wallet_init_${normalizedUserId}`,
          metadata: {
            source: 'wallet_service.ensure_wallet',
            reason: 'initial_wallet_funding'
          },
          createdAt: now
        });
        await ledgerEntries.insertOne(ledgerDoc, { session });
      }

      return sanitizeWallet(newWallet);
    } catch (error) {
      if (error?.code !== 11000) {
        throw error;
      }

      await wallets.updateOne(
        { userId: normalizedUserId },
        {
          $set: {
            username: normalizedUsername,
            updatedAt: now
          }
        },
        { session }
      );

      const racedWallet = await wallets.findOne({ userId: normalizedUserId }, { session });
      return sanitizeWallet(racedWallet);
    }
  }

  async function applyWalletDeltaInSession({
    session,
    userId,
    username,
    initialBalance,
    deltaAvailable,
    deltaLocked,
    amount,
    type,
    currency = 'USDT',
    referenceId,
    onceKey = '',
    metadata = {}
  }) {
    const normalizedUserId = ensureUserId(userId);
    const normalizedDeltaAvailable = toAmount(deltaAvailable);
    const normalizedDeltaLocked = toAmount(deltaLocked);
    const normalizedAmount = ensurePositiveAmount(amount);
    const normalizedType = String(type || '').trim().toLowerCase();

    if (!normalizedType) {
      throw createAppError('INVALID_LEDGER_TYPE', 'Ledger type is required.');
    }

    await ensureWallet(
      normalizedUserId,
      {
        username: username || normalizedUserId,
        initialBalance:
          initialBalance !== undefined
            ? toAmount(initialBalance)
            : normalizedUserId.startsWith('seed_')
              ? DEFAULT_SEED_WALLET_BALANCE
              : DEFAULT_USER_WALLET_BALANCE
      },
      session
    );

    const MAX_ATTEMPTS = 5;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const walletDoc = await wallets.findOne({ userId: normalizedUserId }, { session });
      if (!walletDoc) {
        throw createAppError('WALLET_NOT_FOUND', 'Wallet not found.', 404);
      }

      if (onceKey && Array.isArray(walletDoc.appliedRefs) && walletDoc.appliedRefs.includes(onceKey)) {
        return { ...sanitizeWallet(walletDoc), alreadyApplied: true };
      }

      const beforeAvailable = resolveAvailableBalance(walletDoc);
      const beforeLocked = resolveLockedBalance(walletDoc);
      const afterAvailable = toAmount(beforeAvailable + normalizedDeltaAvailable);
      const afterLocked = toAmount(beforeLocked + normalizedDeltaLocked);

      if (afterAvailable < 0) {
        throw createAppError('INSUFFICIENT_BALANCE', 'Insufficient available balance.', 400);
      }
      if (afterLocked < 0) {
        throw createAppError('INSUFFICIENT_LOCKED_BALANCE', 'Insufficient locked balance.', 400);
      }

      const now = new Date();
      const result = await wallets.updateOne(
        {
          _id: walletDoc._id,
          ...(onceKey ? { appliedRefs: { $ne: onceKey } } : {}),
          $and: [
            { $or: [{ availableBalance: beforeAvailable }, { availableBalance: { $exists: false }, balance: beforeAvailable }] },
            { $or: [{ p2pLocked: beforeLocked }, { p2pLocked: { $exists: false }, lockedBalance: beforeLocked }] }
          ]
        },
        {
          $set: {
            userId: normalizedUserId,
            username: String(username || walletDoc.username || normalizedUserId).trim(),
            availableBalance: afterAvailable,
            balance: afterAvailable,
            p2pLocked: afterLocked,
            lockedBalance: afterLocked,
            updatedAt: now
          },
          ...(onceKey ? { $addToSet: { appliedRefs: onceKey } } : {})
        },
        { session }
      );

      if (result.modifiedCount === 1) {
        const ledgerDoc = buildLedgerEntry({
          userId: normalizedUserId,
          type: normalizedType,
          amount: normalizedAmount,
          currency: String(currency || 'USDT')
            .trim()
            .toUpperCase(),
          beforeAvailable,
          afterAvailable,
          beforeLocked,
          afterLocked,
          referenceId,
          metadata,
          createdAt: now
        });

        await ledgerEntries.insertOne(ledgerDoc, { session });

        return sanitizeWallet({
          ...walletDoc,
          availableBalance: afterAvailable,
          balance: afterAvailable,
          p2pLocked: afterLocked,
          lockedBalance: afterLocked,
          updatedAt: now
        });
      }
    }

    throw createAppError('WALLET_CONFLICT', 'Wallet update conflict. Retry the operation.', 409);
  }

  async function invokeBeforeHook(payload) {
    if (!beforeOperationHook) {
      return;
    }
    await beforeOperationHook(payload);
  }

  async function invokeAfterHook(payload) {
    if (!afterOperationHook) {
      return;
    }
    await afterOperationHook(payload);
  }

  async function invokeFailedHook(payload, error) {
    if (!failedOperationHook) {
      return;
    }
    await failedOperationHook(payload, error);
  }

  async function creditAvailable(userId, amount, reference = {}) {
    const normalizedUserId = ensureUserId(userId);
    const normalizedAmount = ensurePositiveAmount(amount, 'Credit amount');
    const ref = normalizeReference(reference, 'deposit', `credit_${Date.now()}`);

    await invokeBeforeHook({
      operation: 'credit_available',
      userId: normalizedUserId,
      amount: normalizedAmount,
      referenceId: ref.referenceId,
      metadata: ref.metadata
    });

    try {
      const result = await runInTransaction(async (session) => {
        return applyWalletDeltaInSession({
          session,
          userId: normalizedUserId,
          username: ref.username,
          deltaAvailable: normalizedAmount,
          deltaLocked: 0,
          amount: normalizedAmount,
          type: ref.type || 'deposit',
          currency: ref.currency,
          referenceId: ref.referenceId,
          onceKey: String(reference?.onceKey || '').trim(),
          metadata: ref.metadata
        });
      });
      // a repeated keyed credit changed nothing, so it must not be logged as a credit
      if (!result?.alreadyApplied) {
        await invokeAfterHook({
          operation: 'credit_available',
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        });
      }
      return result;
    } catch (error) {
      await logFailedBalanceAttempt(
        'credit_available',
        {
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'credit_available',
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      throw error;
    }
  }

  async function debitAvailable(userId, amount, reference = {}) {
    const normalizedUserId = ensureUserId(userId);
    const normalizedAmount = ensurePositiveAmount(amount, 'Debit amount');
    const ref = normalizeReference(reference, 'withdrawal', `debit_${Date.now()}`);

    await invokeBeforeHook({
      operation: 'debit_available',
      userId: normalizedUserId,
      amount: normalizedAmount,
      referenceId: ref.referenceId,
      metadata: ref.metadata
    });

    try {
      const result = await runInTransaction(async (session) => {
        return applyWalletDeltaInSession({
          session,
          userId: normalizedUserId,
          username: ref.username,
          deltaAvailable: -normalizedAmount,
          deltaLocked: 0,
          amount: normalizedAmount,
          type: ref.type || 'withdrawal',
          currency: ref.currency,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        });
      });
      await invokeAfterHook({
        operation: 'debit_available',
        userId: normalizedUserId,
        amount: normalizedAmount,
        referenceId: ref.referenceId,
        metadata: ref.metadata
      });
      return result;
    } catch (error) {
      await logFailedBalanceAttempt(
        'debit_available',
        {
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'debit_available',
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      throw error;
    }
  }

  async function lockFunds(userId, amount, reference = {}) {
    const normalizedUserId = ensureUserId(userId);
    const normalizedAmount = ensurePositiveAmount(amount, 'Lock amount');
    const ref = normalizeReference(reference, 'trade_sell', `lock_${Date.now()}`);

    await invokeBeforeHook({
      operation: 'lock_funds',
      userId: normalizedUserId,
      amount: normalizedAmount,
      referenceId: ref.referenceId,
      metadata: ref.metadata
    });

    try {
      const result = await runInTransaction(async (session) => {
        return applyWalletDeltaInSession({
          session,
          userId: normalizedUserId,
          username: ref.username,
          deltaAvailable: -normalizedAmount,
          deltaLocked: normalizedAmount,
          amount: normalizedAmount,
          type: ref.type || 'trade_sell',
          currency: ref.currency,
          referenceId: ref.referenceId,
          metadata: {
            stage: 'lock_funds',
            ...ref.metadata
          }
        });
      });
      await invokeAfterHook({
        operation: 'lock_funds',
        userId: normalizedUserId,
        amount: normalizedAmount,
        referenceId: ref.referenceId,
        metadata: ref.metadata
      });
      return result;
    } catch (error) {
      await logFailedBalanceAttempt(
        'lock_funds',
        {
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'lock_funds',
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      throw error;
    }
  }

  async function unlockFunds(userId, amount, reference = {}) {
    const normalizedUserId = ensureUserId(userId);
    const normalizedAmount = ensurePositiveAmount(amount, 'Unlock amount');
    const ref = normalizeReference(reference, 'refund', `unlock_${Date.now()}`);

    await invokeBeforeHook({
      operation: 'unlock_funds',
      userId: normalizedUserId,
      amount: normalizedAmount,
      referenceId: ref.referenceId,
      metadata: ref.metadata
    });

    try {
      const result = await runInTransaction(async (session) => {
        return applyWalletDeltaInSession({
          session,
          userId: normalizedUserId,
          username: ref.username,
          deltaAvailable: normalizedAmount,
          deltaLocked: -normalizedAmount,
          amount: normalizedAmount,
          type: ref.type || 'refund',
          currency: ref.currency,
          referenceId: ref.referenceId,
          metadata: {
            stage: 'unlock_funds',
            ...ref.metadata
          }
        });
      });
      await invokeAfterHook({
        operation: 'unlock_funds',
        userId: normalizedUserId,
        amount: normalizedAmount,
        referenceId: ref.referenceId,
        metadata: ref.metadata
      });
      return result;
    } catch (error) {
      await logFailedBalanceAttempt(
        'unlock_funds',
        {
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'unlock_funds',
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      throw error;
    }
  }

  async function transferLockedToAvailable(fromUserId, toUserId, amount, reference = {}) {
    const normalizedFromUserId = ensureUserId(fromUserId, 'fromUserId');
    const normalizedToUserId = ensureUserId(toUserId, 'toUserId');
    const normalizedAmount = ensurePositiveAmount(amount, 'Transfer amount');

    if (normalizedFromUserId === normalizedToUserId) {
      throw createAppError('INVALID_TRANSFER', 'Source and destination wallet cannot be same.');
    }

    const ref = normalizeReference(reference, 'trade_sell', `xfer_${Date.now()}`);

    await invokeBeforeHook({
      operation: 'transfer_locked_to_available',
      userId: normalizedFromUserId,
      counterpartyUserId: normalizedToUserId,
      amount: normalizedAmount,
      referenceId: ref.referenceId,
      metadata: ref.metadata
    });

    try {
      const result = await runInTransaction(async (session) => {
        const fromWallet = await applyWalletDeltaInSession({
          session,
          userId: normalizedFromUserId,
          username: ref.fromUsername,
          deltaAvailable: 0,
          deltaLocked: -normalizedAmount,
          amount: normalizedAmount,
          type: 'trade_sell',
          currency: ref.currency,
          referenceId: ref.referenceId,
          metadata: {
            role: 'seller',
            direction: 'locked_to_release',
            ...ref.metadata
          }
        });

        const toWallet = await applyWalletDeltaInSession({
          session,
          userId: normalizedToUserId,
          username: ref.toUsername,
          deltaAvailable: normalizedAmount,
          deltaLocked: 0,
          amount: normalizedAmount,
          type: 'trade_buy',
          currency: ref.currency,
          referenceId: ref.referenceId,
          metadata: {
            role: 'buyer',
            direction: 'escrow_receive',
            ...ref.metadata
          }
        });

        return { fromWallet, toWallet };
      });
      await invokeAfterHook({
        operation: 'transfer_locked_to_available',
        userId: normalizedFromUserId,
        counterpartyUserId: normalizedToUserId,
        amount: normalizedAmount,
        referenceId: ref.referenceId,
        metadata: ref.metadata
      });
      return result;
    } catch (error) {
      await logFailedBalanceAttempt(
        'transfer_locked_to_available',
        {
          userId: normalizedFromUserId,
          counterpartyUserId: normalizedToUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'transfer_locked_to_available',
          userId: normalizedFromUserId,
          counterpartyUserId: normalizedToUserId,
          amount: normalizedAmount,
          referenceId: ref.referenceId,
          metadata: ref.metadata
        },
        error
      );
      throw error;
    }
  }

  async function adminAdjustBalance(userId, amount, reason, reference = {}) {
    const normalizedUserId = ensureUserId(userId);
    const normalizedAmount = toAmount(amount);

    if (!Number.isFinite(normalizedAmount) || normalizedAmount === 0) {
      throw createAppError('INVALID_AMOUNT', 'Admin adjustment amount must be non-zero.');
    }

    const ref = normalizeReference(reference, 'admin_adjustment', `admin_adj_${Date.now()}`);
    const adjustmentDirection = normalizedAmount > 0 ? 'credit' : 'debit';
    const absoluteAmount = toAmount(Math.abs(normalizedAmount));

    await invokeBeforeHook({
      operation: 'admin_adjust_balance',
      userId: normalizedUserId,
      amount: absoluteAmount,
      direction: adjustmentDirection,
      referenceId: ref.referenceId,
      metadata: ref.metadata
    });

    try {
      const result = await runInTransaction(async (session) => {
        const wallet = await applyWalletDeltaInSession({
          session,
          userId: normalizedUserId,
          username: ref.username,
          deltaAvailable: normalizedAmount,
          deltaLocked: 0,
          amount: absoluteAmount,
          type: 'admin_adjustment',
          currency: ref.currency,
          referenceId: ref.referenceId,
          metadata: {
            reason: String(reason || '').trim(),
            direction: adjustmentDirection,
            ...ref.metadata
          }
        });

        return wallet;
      });
      await invokeAfterHook({
        operation: 'admin_adjust_balance',
        userId: normalizedUserId,
        amount: absoluteAmount,
        direction: adjustmentDirection,
        referenceId: ref.referenceId,
        metadata: {
          reason: String(reason || '').trim(),
          ...ref.metadata
        }
      });
      return result;
    } catch (error) {
      await logFailedBalanceAttempt(
        'admin_adjust_balance',
        {
          userId: normalizedUserId,
          amount: absoluteAmount,
          referenceId: ref.referenceId,
          metadata: {
            reason: String(reason || '').trim(),
            ...ref.metadata
          }
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'admin_adjust_balance',
          userId: normalizedUserId,
          amount: absoluteAmount,
          direction: adjustmentDirection,
          referenceId: ref.referenceId,
          metadata: {
            reason: String(reason || '').trim(),
            ...ref.metadata
          }
        },
        error
      );
      throw error;
    }
  }

  async function getWallet(userId) {
    const normalizedUserId = String(userId || '').trim();
    if (!normalizedUserId) {
      return null;
    }

    const wallet = await wallets.findOne({ userId: normalizedUserId });
    return sanitizeWallet(wallet);
  }

  async function ensureSeedWallets(seedOffers = []) {
    if (!Array.isArray(seedOffers) || seedOffers.length === 0) {
      return { ensured: 0 };
    }

    let ensured = 0;
    const dedupe = new Set();

    for (const offer of seedOffers) {
      const ownerId = String(offer.createdByUserId || '').trim() || makeSeedUserId(offer.advertiser);
      if (dedupe.has(ownerId)) {
        continue;
      }
      dedupe.add(ownerId);

      const username = String(offer.createdByUsername || offer.advertiser || ownerId).trim();
      await ensureWallet(ownerId, {
        username,
        initialBalance: DEFAULT_SEED_WALLET_BALANCE
      });
      ensured += 1;
    }

    return { ensured };
  }

  async function activateMerchant({ actor, depositAmount = 200 }) {
    const actorUserId = ensureUserId(actor?.id || actor?.userId, 'actor.id');
    const actorEmail = String(actor?.email || '')
      .trim()
      .toLowerCase();
    const actorUsername = String(actor?.username || actorUserId).trim();
    const lockAmount = ensurePositiveAmount(depositAmount, 'Merchant activation deposit');
    const activationReferenceId = `merchant_activate_${actorUserId}_${Date.now()}`;

    if (!actorEmail) {
      throw createAppError('EMAIL_REQUIRED', 'Email is required for merchant activation.');
    }

    await invokeBeforeHook({
      operation: 'activate_merchant',
      userId: actorUserId,
      amount: lockAmount,
      referenceId: activationReferenceId,
      metadata: { email: actorEmail }
    });

    try {
      const activation = await runInTransaction(async (session) => {
        const credential = await p2pCredentials.findOne({ email: actorEmail }, { session });
        if (!credential) {
          throw createAppError('MERCHANT_PROFILE_NOT_FOUND', 'Merchant profile not found.', 404);
        }

        const merchantState = resolveMerchantCredentialState(credential);

        const ensuredWallet = await ensureWallet(actorUserId, { username: actorUsername }, session);
        if (ensuredWallet.availableBalance < lockAmount) {
          throw createAppError(
            'INSUFFICIENT_BALANCE',
            `Merchant activation requires at least ${lockAmount} USDT available balance.`,
            409
          );
        }

        await applyWalletDeltaInSession({
          session,
          userId: actorUserId,
          username: actorUsername,
          deltaAvailable: -lockAmount,
          deltaLocked: lockAmount,
          amount: lockAmount,
          type: 'trade_sell',
          currency: 'USDT',
          referenceId: activationReferenceId,
          metadata: {
            stage: 'merchant_activation_lock',
            email: actorEmail
          }
        });

        const activatedAt = merchantState.activatedAt || new Date();
        const nextDepositLocked = toAmount(merchantState.depositLocked + lockAmount);
        const nextMerchantLevel = merchantState.merchantLevel || 'trial';

        await p2pCredentials.updateOne(
          { _id: credential._id },
          {
            $set: {
              isMerchant: true,
              merchantDepositLocked: true,
              merchantLevel: nextMerchantLevel,
              'merchant.isMerchant': true,
              'merchant.depositLocked': nextDepositLocked,
              'merchant.level': nextMerchantLevel,
              'merchant.activatedAt': activatedAt,
              updatedAt: new Date()
            }
          },
          { session }
        );

        const [updatedCredential, updatedWallet] = await Promise.all([
          p2pCredentials.findOne({ _id: credential._id }, { session }),
          wallets.findOne({ userId: actorUserId }, { session })
        ]);
        const nextMerchantState = resolveMerchantCredentialState(updatedCredential || credential);

        return {
          merchant: {
            isMerchant: nextMerchantState.isMerchant,
            depositLocked: nextMerchantState.depositLocked,
            activatedAt: nextMerchantState.activatedAt ? nextMerchantState.activatedAt.toISOString() : null,
            level: nextMerchantState.merchantLevel
          },
          wallet: sanitizeWallet(updatedWallet || ensuredWallet)
        };
      });

      await invokeAfterHook({
        operation: 'activate_merchant',
        userId: actorUserId,
        amount: lockAmount,
        referenceId: activationReferenceId,
        metadata: { email: actorEmail }
      });
      return activation;
    } catch (error) {
      await logFailedBalanceAttempt(
        'activate_merchant',
        {
          userId: actorUserId,
          amount: lockAmount,
          referenceId: activationReferenceId,
          metadata: { email: actorEmail }
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'activate_merchant',
          userId: actorUserId,
          amount: lockAmount,
          referenceId: activationReferenceId,
          metadata: { email: actorEmail }
        },
        error
      );
      throw error;
    }
  }

  async function createEscrowAd({ actor, offerId, payload }) {
    const actorUserId = ensureUserId(actor?.id || actor?.userId, 'actor.id');
    const actorEmail = String(actor?.email || '')
      .trim()
      .toLowerCase();
    const actorUsername = String(actor?.username || actorUserId).trim();
    if (!actorEmail) {
      throw createAppError('EMAIL_REQUIRED', 'Email is required to create P2P ads.');
    }

    const normalized = normalizeP2PAdPayload(payload || {});
    const createdOfferId = String(offerId || '').trim();
    if (!createdOfferId) {
      throw createAppError('INVALID_AD_ID', 'Offer id is required.');
    }

    const referenceId = `p2p_ad_lock_${createdOfferId}`;

    return runInTransaction(async (session) => {
      await ensureWallet(
        actorUserId,
        {
          username: actorUsername,
          merchantDepositLocked: true
        },
        session
      );

      await applyWalletDeltaInSession({
        session,
        userId: actorUserId,
        username: actorUsername,
        deltaAvailable: -normalized.availableAmount,
        deltaLocked: normalized.availableAmount,
        amount: normalized.availableAmount,
        type: 'trade_sell',
        currency: normalized.asset,
        referenceId,
        metadata: {
          stage: 'p2p_ad_lock',
          offerId: createdOfferId,
          adType: normalized.adType,
          side: normalized.side
        }
      });

      const _baseCounts = [40, 113, 370, 405, 88, 215, 312, 178];
      const _baseIdx = actorUsername.split('').reduce(function(a,c){return a+c.charCodeAt(0);},0) % _baseCounts.length;
      const offerDoc = buildP2PAdDocument({
        id: createdOfferId,
        ...normalized,
        advertiser: actorUsername,
        createdByUserId: actorUserId,
        createdByUsername: actorUsername,
        createdByEmail: actorEmail,
        completionRate: 100,
        orders: 0,
        baseOrders: _baseCounts[_baseIdx]
      });
      // payment deadline and terms chosen by the advertiser
      const minutes = Number(payload?.releaseTime);
      if (Number.isFinite(minutes) && minutes > 0) offerDoc.releaseTime = String(Math.max(10, Math.min(120, Math.round(minutes))));
      const remark = String(payload?.remark || '').trim().slice(0, 500);
      if (remark) offerDoc.remark = remark;

      await p2pOffers.insertOne(offerDoc, { session });

      const mapped = { ...offerDoc };
      delete mapped._id;
      return mapped;
    });
  }

  async function cleanupDemoAds(actor = {}) {
    return runInTransaction(async (session) => {
      const offers = await p2pOffers
        .find(
          {
            $or: [
              { isDemo: true },
              { environment: 'demo' },
              { fundingSource: { $ne: 'ad_locked' } },
              { createdByUserId: { $exists: false } },
              { createdByUserId: '' }
            ],
            status: { $nin: ['disabled', 'DISABLED'] }
          },
          { session }
        )
        .toArray();

      let cleanedCount = 0;
      let unlockedCount = 0;
      const now = new Date();
      const actorId = String(actor.id || actor.userId || 'admin').trim() || 'admin';
      const actorEmail = String(actor.email || '')
        .trim()
        .toLowerCase();

      for (const offer of offers) {
        const userId = String(offer.createdByUserId || '').trim();
        const unlockAmountTarget = resolveOfferLockedAmount(offer);

        if (userId && unlockAmountTarget > 0) {
          const wallet = await wallets.findOne({ userId }, { session });
          if (wallet) {
            const beforeAvailable = resolveAvailableBalance(wallet);
            const beforeLocked = resolveLockedBalance(wallet);
            const unlockAmount = toAmount(Math.min(beforeLocked, unlockAmountTarget));

            if (unlockAmount > 0) {
              const afterAvailable = toAmount(beforeAvailable + unlockAmount);
              const afterLocked = toAmount(beforeLocked - unlockAmount);

              const walletUpdate = await wallets.updateOne(
                {
                  _id: wallet._id,
                  availableBalance: beforeAvailable,
                  $or: [{ p2pLocked: beforeLocked }, { p2pLocked: { $exists: false }, lockedBalance: beforeLocked }]
                },
                {
                  $set: {
                    availableBalance: afterAvailable,
                    balance: afterAvailable,
                    p2pLocked: afterLocked,
                    lockedBalance: afterLocked,
                    updatedAt: now
                  }
                },
                { session }
              );

              if (walletUpdate.modifiedCount !== 1) {
                throw createAppError(
                  'WALLET_CONFLICT',
                  `Wallet changed while cleaning demo ad ${String(offer.id || '').trim()}.`,
                  409
                );
              }

              await ledgerEntries.insertOne(
                buildLedgerEntry({
                  userId,
                  type: 'refund',
                  amount: unlockAmount,
                  currency: String(offer.asset || 'USDT')
                    .trim()
                    .toUpperCase(),
                  beforeAvailable,
                  afterAvailable,
                  beforeLocked,
                  afterLocked,
                  referenceId: `demo_cleanup_${String(offer.id || Date.now()).trim()}`,
                  metadata: {
                    stage: 'demo_ad_cleanup_unlock',
                    offerId: String(offer.id || '').trim(),
                    actorId,
                    actorEmail
                  },
                  createdAt: now
                }),
                { session }
              );

              unlockedCount += 1;
            }
          }
        }

        await p2pOffers.updateOne(
          { _id: offer._id },
          {
            $set: {
              status: 'DISABLED',
              updatedAt: now,
              disabledReason: 'demo_cleanup',
              cleanupBy: actorId,
              cleanupAt: now
            }
          },
          { session }
        );
        cleanedCount += 1;
      }

      return { cleanedCount, unlockedCount };
    });
  }

  // Locked USDT that is spoken for: merchant deposit, ads, open orders and pending withdrawals.
  // skipSellAds leaves out what SELL ads still offer, which is what their next order draws on.
  async function committedLocked(userId, { exceptOfferId = '', skipSellAds = false } = {}) {
    // Only the figures the sum below uses: whole orders carry chat photos, and the ad list asks this
    // for every seller.
    const only = (...fields) => ({ projection: { _id: 0, ...Object.fromEntries(fields.map((field) => [field, 1])) } });
    const [credential, ads, orders, withdrawals] = await Promise.all([
      p2pCredentials.findOne({ userId }, only('merchant.depositLocked')),
      p2pOffers.find({ createdByUserId: userId, status: { $nin: ['DELETED', 'DISABLED', 'disabled'] } },
        only('id', 'type', 'adType', 'availableAmount', 'available', 'escrowLockedAmount')).toArray(),
      p2pOrders.find({ sellerUserId: userId, status: { $in: ['CREATED', 'PENDING', 'PAID', 'PAYMENT_SENT', 'DISPUTED'] } },
        only('escrowAmount', 'assetAmount')).toArray(),
      // a request whose money has already left the locked balance no longer holds any of it
      withdrawalRequests ? withdrawalRequests.find({ userId, status: { $in: ['pending', 'approved'] }, fundsDeductedAt: { $exists: false } },
        only('amount')).toArray() : []
    ]);
    const sum = (list, amountOf) => list.reduce((total, item) => total + (Number(amountOf(item)) || 0), 0);
    return toAmount(
      (Number(credential?.merchant?.depositLocked) || 0) +
      sum(ads.filter((ad) => String(ad.id) !== String(exceptOfferId) && !(skipSellAds && isSellAd(ad))), adLockedAmount) +
      sum(orders, (order) => order.escrowAmount || order.assetAmount) +
      sum(withdrawals, (request) => request.amount)
    );
  }

  const isSellAd = (ad) => String(ad.type || ad.adType || '').trim().toUpperCase() === 'SELL';
  // What an ad itself holds in locked balance. A SELL ad's escrow shrinks as it sells; a BUY ad's
  // deposit is never spent by its orders.
  function adLockedAmount(ad) {
    return Number(isSellAd(ad)
      ? ad.availableAmount ?? ad.available ?? 0
      : ad.escrowLockedAmount ?? ad.availableAmount ?? 0) || 0;
  }

  // Ids of the sell ads whose whole available amount is really locked in the owner's wallet,
  // on top of everything else that locked balance is promised to.
  async function fundedSellAds(offers) {
    const sellAds = (offers || []).filter((ad) => isSellAd(ad) && ad.createdByUserId && adLockedAmount(ad) > 0);
    const funded = new Set();
    if (!sellAds.length) return funded;
    const owners = [...new Set(sellAds.map((ad) => String(ad.createdByUserId)))];
    // owners with nothing locked need no further checks
    const holders = (await wallets.find({ userId: { $in: owners } }).toArray()).filter((wallet) => resolveLockedBalance(wallet) > 0);
    await Promise.all(holders.map(async (wallet) => {
      let free = toAmount(resolveLockedBalance(wallet) - (await committedLocked(wallet.userId, { skipSellAds: true })));
      for (const ad of sellAds.filter((item) => String(item.createdByUserId) === wallet.userId)) {
        if (free + 0.000001 >= adLockedAmount(ad)) {
          funded.add(ad.id);
          free = toAmount(free - adLockedAmount(ad));
        }
      }
    }));
    return funded;
  }

  // For each sell ad, the most USDT a buyer could take from it right now: what the owner has
  // available plus locked USDT nothing else is promised from (the same sum an order is checked against).
  async function sellAdCapacity(offers) {
    const sellAds = (offers || []).filter((ad) => isSellAd(ad) && ad.createdByUserId);
    const capacity = new Map(sellAds.map((ad) => [ad.id, 0]));
    if (!sellAds.length) return capacity;
    const owners = [...new Set(sellAds.map((ad) => String(ad.createdByUserId)))];
    const found = await wallets.find({ userId: { $in: owners } }).toArray();
    await Promise.all(found.map(async (wallet) => {
      const locked = resolveLockedBalance(wallet);
      const cover = locked > 0 ? Math.max(0, locked - (await committedLocked(wallet.userId, { skipSellAds: true }))) : 0;
      const spendable = Math.floor((cover + resolveAvailableBalance(wallet)) * 10000 + 0.000001) / 10000;
      for (const ad of sellAds.filter((item) => String(item.createdByUserId) === wallet.userId)) {
        capacity.set(ad.id, Math.min(toAmount(ad.availableAmount ?? ad.available ?? 0), spendable));
      }
    }));
    return capacity;
  }

  // Admin unlock: only locked USDT that no security deposit, ad, open order or withdrawal holds.
  async function unlockFreeLocked(userId, reference) {
    const wallet = await wallets.findOne({ userId });
    if (!wallet) throw createAppError('WALLET_NOT_FOUND', 'Wallet not found for this user.', 404);
    const locked = resolveLockedBalance(wallet);
    const held = Math.max(0, await committedLocked(userId));
    const free = toAmount(Math.max(0, locked - held));
    if (!(free > 0)) {
      throw createAppError('NOTHING_TO_UNLOCK', locked > 0
        ? `Nothing to unlock: all ${toAmount(locked)} USDT locked is held by the security deposit, ads, open orders or withdrawals.`
        : 'User has no locked balance to unlock.', 400);
    }
    await unlockFunds(userId, free, reference);
    return { unlocked: free, stillLocked: toAmount(locked - free) };
  }

  // Returns locked USDT after an ad shrank or closed, never touching what is committed elsewhere.
  async function releaseAdFunds(userId, wanted, offer, keep, referenceId) {
    const wallet = await wallets.findOne({ userId });
    const free = toAmount(resolveLockedBalance(wallet || {}) - (await committedLocked(userId, { exceptOfferId: offer.id })) - keep);
    const amount = toAmount(Math.min(wanted, Math.max(0, free)));
    if (amount < toAmount(wanted)) {
      console.warn('[ad-escrow] released', amount, 'of', wanted, 'for ad', offer.id, '- check the ledger');
    }
    if (amount > 0) {
      await unlockFunds(userId, amount, {
        type: 'refund',
        currency: offer.asset || 'USDT',
        username: offer.createdByUsername || offer.advertiser,
        referenceId,
        metadata: { stage: 'p2p_ad_unlock', offerId: offer.id }
      });
    }
    return amount;
  }

  async function closeAd(userId, offerId) {
    // Marked deleted in the same step that reads it, so no order can take from it afterwards.
    const offer = await p2pOffers.findOneAndUpdate(
      { id: offerId, createdByUserId: userId, status: { $ne: 'DELETED' } },
      { $set: { status: 'DELETED', updatedAt: new Date() } },
      { returnDocument: 'before' }
    );
    if (!offer) throw createAppError('AD_NOT_AVAILABLE', 'Ad not found.', 404);
    const wanted = toAmount(adLockedAmount(offer));
    const released = wanted > 0 ? await releaseAdFunds(userId, wanted, offer, 0, `p2p_ad_unlock_${offerId}`) : 0;
    return { released };
  }

  // newAmount is what the ad should offer from now on.
  async function resizeAd(userId, offerId, newAmount) {
    const amount = ensurePositiveAmount(newAmount, 'Total amount');
    const offer = await p2pOffers.findOne({ id: offerId, createdByUserId: userId, status: { $ne: 'DELETED' } });
    if (!offer) throw createAppError('AD_NOT_AVAILABLE', 'Ad not found.', 404);
    const delta = toAmount(amount - adLockedAmount(offer));
    const unchanged = { id: offerId, createdByUserId: userId, availableAmount: offer.availableAmount, status: offer.status };
    const resized = { $set: { availableAmount: amount, available: amount, escrowLockedAmount: amount, totalAmount: amount, updatedAt: new Date() } };
    const changed = () => createAppError('AD_STATE_RACE', 'This ad changed while you were editing it. Please try again.', 409);
    const referenceId = `p2p_ad_edit_${offerId}_${Date.now()}`;
    const reference = { type: 'trade_sell', currency: offer.asset || 'USDT', username: offer.createdByUsername || offer.advertiser, referenceId, metadata: { stage: 'p2p_ad_lock', offerId } };

    if (delta > 0) {
      await lockFunds(userId, delta, reference);
      const result = await p2pOffers.updateOne(unchanged, resized);
      if (result.modifiedCount !== 1) {
        await unlockFunds(userId, delta, { ...reference, type: 'refund', referenceId: `${referenceId}_undo` });
        throw changed();
      }
    } else if (delta < 0) {
      const result = await p2pOffers.updateOne(unchanged, resized);
      if (result.modifiedCount !== 1) throw changed();
      await releaseAdFunds(userId, -delta, offer, amount, referenceId);
    }
  }

  // Orders of one seller are opened one after another, so two cannot count on the same locked USDT.
  const sellerQueues = new Map();
  function createEscrowOrder(orderInput) {
    const key = String(orderInput?.sellerUserId || '');
    const turn = (sellerQueues.get(key) || Promise.resolve()).catch(() => {}).then(() => openEscrowOrder(orderInput));
    sellerQueues.set(key, turn);
    return turn.finally(() => {
      if (sellerQueues.get(key) === turn) sellerQueues.delete(key);
    });
  }

  async function openEscrowOrder(orderInput) {
    const escrowAmount = ensurePositiveAmount(orderInput.assetAmount, 'Escrow amount');
    const orderPrice = ensurePositiveAmount(orderInput.price, 'Price');
    const fiatAmount = ensurePositiveAmount(orderInput.amountInr || orderInput.fiatAmount, 'Fiat amount');

    // ── Pre-flight checks OUTSIDE the transaction ─────────────────────────
    // Doing these before opening a session keeps the transaction lean (4 ops
    // instead of 7+) and eliminates the 30-second Render timeout risk.
    const sellerUserId = ensureUserId(orderInput.sellerUserId, 'sellerUserId');
    const buyerUserId  = ensureUserId(orderInput.buyerUserId,  'buyerUserId');
    const sellerUsername = String(orderInput.sellerUsername || sellerUserId).trim();
    const buyerUsername  = String(orderInput.buyerUsername  || buyerUserId).trim();
    const adId = String(orderInput.adId || orderInput.offerId || '').trim();
    if (!adId) {
      throw createAppError('INVALID_AD_ID', 'adId is required for order creation.');
    }

    // Ensure wallets exist before the transaction so the transaction only does
    // atomic balance work (no upsert overhead inside the session).
    console.log('[createEscrowOrder] preflight: seller', sellerUserId, 'buyer', buyerUserId, 'ad', adId, 'amount', escrowAmount);
    try {
      await Promise.all([
        ensureWallet(sellerUserId, {
          username: sellerUsername,
          initialBalance: sellerUserId.startsWith('seed_') ? DEFAULT_SEED_WALLET_BALANCE : DEFAULT_USER_WALLET_BALANCE
        }),
        ensureWallet(buyerUserId, {
          username: buyerUsername,
          initialBalance: buyerUserId.startsWith('seed_') ? DEFAULT_SEED_WALLET_BALANCE : DEFAULT_USER_WALLET_BALANCE
        })
      ]);
      console.log('[createEscrowOrder] preflight: wallets OK');
    } catch (walletErr) {
      console.error('[createEscrowOrder] ensureWallet failed:', walletErr?.message || walletErr);
      throw createAppError('WALLET_SETUP_FAILED', 'Could not initialize trader wallets: ' + (walletErr?.message || 'DB error'), 503);
    }
    // ─────────────────────────────────────────────────────────────────────

    let _adRef = null; // tracked so we can rollback availableAmount on E11000
    let _takenNow = 0; // what this call has moved from the seller's available balance into escrow
    const moveSellerEscrow = (toLocked, stage, amount = escrowAmount) => applyWalletDeltaInSession({
      session: null,
      userId: sellerUserId,
      username: sellerUsername,
      deltaAvailable: toLocked ? -amount : amount,
      deltaLocked: toLocked ? amount : -amount,
      amount,
      type: toLocked ? 'trade_sell' : 'refund',
      currency: String(orderInput.asset || 'USDT').trim().toUpperCase(),
      referenceId: String(orderInput.reference || orderInput.id).trim(),
      metadata: { stage, orderId: orderInput.id, offerId: adId }
    });

    try {
      const now = Date.now();
      console.log('[createEscrowOrder] step1: looking up offer', adId);

      const matchedOffer = await p2pOffers.findOne({ id: adId });
      if (!matchedOffer) {
        throw createAppError('AD_NOT_AVAILABLE', 'Ad not found.', 404);
      }
      if (String(matchedOffer.status || '').trim().toUpperCase() !== 'ACTIVE') {
        throw createAppError('AD_NOT_AVAILABLE', 'Ad is no longer active.', 409);
      }
      console.log('[createEscrowOrder] step2: offer found, status', matchedOffer.status);

      const currentAvailable = toAmount(matchedOffer.availableAmount ?? matchedOffer.available ?? 0);
      if (currentAvailable < escrowAmount) {
        throw createAppError('INSUFFICIENT_AD_LIQUIDITY', 'Ad does not have enough available amount.', 409);
      }
      console.log('[createEscrowOrder] step3: currentAvailable', currentAvailable, 'escrow', escrowAmount);

      // Atomic decrement — filter includes $gte so concurrent requests can't both succeed
      // unless there's genuinely enough liquidity for both
      const adUpdate = await p2pOffers.updateOne(
        { _id: matchedOffer._id, status: 'ACTIVE', availableAmount: { $gte: escrowAmount } },
        { $inc: { availableAmount: -escrowAmount, available: -escrowAmount }, $set: { updatedAt: new Date(now) } }
      );
      console.log('[createEscrowOrder] step4: adUpdate modifiedCount', adUpdate.modifiedCount);

      if (adUpdate.modifiedCount !== 1) {
        throw createAppError('AD_STATE_RACE', 'Ad is no longer active. Please try again.', 409);
      }

      // Track for rollback — set AFTER successful adUpdate so we only rollback if insertOne fails
      _adRef = matchedOffer;

      // On the advertiser's own SELL ad the USDT was locked when the ad was posted. Anyone else
      // selling into an ad has locked nothing yet, so it is locked now, before the buyer pays.
      const sellerFunded = String(matchedOffer.createdByUserId || '').trim() !== sellerUserId;
      if (sellerFunded) {
        try {
          await moveSellerEscrow(true, 'p2p_order_lock');
        } catch (error) {
          if (error.code === 'INSUFFICIENT_BALANCE') {
            throw createAppError('INSUFFICIENT_BALANCE', `You need ${toAmount(escrowAmount)} ${String(orderInput.asset || 'USDT')} available in your wallet to sell.`, 400);
          }
          throw error;
        }
        _takenNow = escrowAmount;
      } else {
        // The ad's USDT should already be locked, on top of everything else that locked balance
        // is promised to. Whatever is missing is locked now from the seller's available balance,
        // so a buyer can take as much as the seller really holds.
        const sellerWallet = await wallets.findOne({ userId: sellerUserId });
        const cover = toAmount(Math.max(0, resolveLockedBalance(sellerWallet || {}) - (await committedLocked(sellerUserId, { skipSellAds: true }))));
        const shortfall = toAmount(escrowAmount - cover);
        if (shortfall > 0.000001) {
          try {
            await moveSellerEscrow(true, 'p2p_order_topup', shortfall);
          } catch (error) {
            if (error.code !== 'INSUFFICIENT_BALANCE') throw error;
            // rounded down, so the amount named here can really be bought
            const most = Math.floor((cover + resolveAvailableBalance(sellerWallet || {})) * 10000) / 10000;
            console.warn('[createEscrowOrder] ad', adId, 'not funded: needs', escrowAmount, 'has', most, 'seller', sellerUserId);
            throw createAppError('AD_NOT_FUNDED', most > 0
              ? `This advertiser has only ${most} USDT available right now. Enter ${most} USDT or less.`
              : 'This advertiser has no USDT available right now. Please choose another ad.', 409);
          }
          _takenNow = shortfall;
        }
      }

      const orderDoc = {
        ...orderInput,
        adId,
        offerId: adId,
        sellerUserId,
        sellerUsername,
        buyerUserId,
        buyerUsername,
        assetAmount: escrowAmount,
        escrowAmount,
        price: orderPrice,
        amountInr: fiatAmount,
        fiatAmount,
        status: 'CREATED',
        createdAt: now,
        updatedAt: now,
        ...(sellerFunded ? { escrowSource: 'seller_wallet' } : {})
      };

      console.log('[createEscrowOrder] step5: inserting order', orderDoc.id);
      await p2pOrders.insertOne(orderDoc);
      _takenNow = 0; // the order exists and now holds the escrow
      _adRef = null; // and its share of the ad, so nothing below may give either back
      console.log('[createEscrowOrder] step6: order inserted OK');

      await invokeAfterHook({
        operation: 'create_escrow_order',
        userId: String(orderInput?.sellerUserId || '').trim(),
        counterpartyUserId: String(orderInput?.buyerUserId || '').trim(),
        amount: escrowAmount,
        referenceId: String(orderInput?.reference || orderInput?.id || '').trim(),
        metadata: {
          orderId: String(orderInput?.id || '').trim(),
          offerId: String(orderInput?.offerId || '').trim()
        }
      });
      return orderDoc;

    } catch (error) {
      // E11000 = seller already has an active order (double-submit or previous timeout)
      // Rollback the availableAmount we already decremented, then return the existing order
      // so the buyer can continue with it — makes creation idempotent.
      const duplicate = error?.code === 11000 || String(error?.message || '').includes('E11000');
      // No order was stored: the seller's USDT goes straight back.
      if (_takenNow > 0) {
        try {
          await moveSellerEscrow(false, 'p2p_order_lock_reversal', _takenNow);
        } catch (rbErr) {
          console.error('[createEscrowOrder] seller escrow rollback failed for', orderInput.id, rbErr?.message);
        }
      }
      if (!duplicate && _adRef) {
        await p2pOffers.updateOne(
          { _id: _adRef._id },
          { $inc: { availableAmount: escrowAmount, available: escrowAmount }, $set: { updatedAt: new Date() } }
        ).catch((rbErr) => console.error('[createEscrowOrder] rollback failed:', rbErr?.message));
      }
      if (duplicate) {
        if (_adRef) {
          try {
            await p2pOffers.updateOne(
              { _id: _adRef._id },
              { $inc: { availableAmount: escrowAmount, available: escrowAmount }, $set: { updatedAt: new Date() } }
            );
            console.log('[createEscrowOrder] rolled back availableAmount +', escrowAmount, 'for ad', adId);
          } catch (rbErr) {
            console.error('[createEscrowOrder] rollback failed:', rbErr?.message);
          }
        }
        const existingOrder = await p2pOrders.findOne({
          sellerUserId,
          status: { $in: ACTIVE_ORDER_STATUSES }
        }).catch(() => null);
        if (existingOrder) {
          console.log('[createEscrowOrder] idempotent: returning existing active order', existingOrder.id);
          const { _id: _omit, ...cleanOrder } = existingOrder;
          return cleanOrder;
        }
        throw createAppError('ACTIVE_ORDER_EXISTS', 'You already have an active order. Please complete or cancel it first.', 409);
      }

      await logFailedBalanceAttempt(
        'create_escrow_order',
        {
          userId: orderInput?.sellerUserId,
          counterpartyUserId: orderInput?.buyerUserId,
          amount: escrowAmount,
          referenceId: String(orderInput?.reference || orderInput?.id || '').trim(),
          metadata: {
            offerId: String(orderInput?.offerId || '').trim()
          }
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'create_escrow_order',
          userId: String(orderInput?.sellerUserId || '').trim(),
          counterpartyUserId: String(orderInput?.buyerUserId || '').trim(),
          amount: escrowAmount,
          referenceId: String(orderInput?.reference || orderInput?.id || '').trim(),
          metadata: {
            offerId: String(orderInput?.offerId || '').trim()
          }
        },
        error
      );

      throw error;
    }
  }

  async function markOrderPaid(orderId, actor, options = {}) {
    const userId = resolveActorUserId(actor);
    if (!userId) {
      throw createAppError('INVALID_ACTOR', 'Actor is required.');
    }

    const now = Date.now();
    const existingOrder = await p2pOrders.findOne({ id: orderId });
    if (!existingOrder) {
      throw createAppError('ORDER_NOT_FOUND', 'Order not found.', 404);
    }
    if (existingOrder.buyerUserId !== userId) {
      throw createAppError('FORBIDDEN', 'Only buyer can mark this order as paid.', 403);
    }
    if (existingOrder.status !== 'CREATED') {
      throw createAppError('INVALID_ORDER_STATUS', 'Order must be in CREATED status.');
    }
    if (Number(existingOrder.expiresAt || 0) <= now) {
      await cancelOrder(
        orderId,
        {
          userId: 'system',
          username: 'System',
          isSystem: true
        },
        'EXPIRED'
      );
      throw createAppError('ORDER_EXPIRED', 'Order has expired and was auto-cancelled.', 409);
    }

    const actorName = actor.username || 'Buyer';
    // The buyer's payment screenshot goes into the order chat, so the seller and
    // an admin handling an appeal both see it. Saved in the same write as the status.
    const proofMessages = options.proofImage
      ? [{
          id: `msg_${now}_proof`,
          sender: actorName,
          senderRole: 'buyer',
          messageType: 'image',
          isPaymentProof: true,
          text: 'Payment screenshot',
          imageBase64: options.proofImage,
          createdAt: now + 1
        }]
      : [];
    const statusResult = await p2pOrders.updateOne(
      {
        id: orderId,
        status: 'CREATED',
        buyerUserId: userId
      },
      {
        $set: {
          status: 'PAYMENT_SENT',
          updatedAt: now
        },
        $push: {
          messages: {
            $each: [
              buildP2PSystemMessage(
                now,
                'paid_buyer',
                'buyer',
                "You've marked the order as paid. Please wait for the seller to release your assets."
              ),
              buildP2PSystemMessage(
                now,
                'paid_seller',
                'seller',
                `${actorName} has marked the order as paid. Confirm that you received payment, then release the assets.`
              ),
              ...proofMessages
            ]
          }
        }
      }
    );

    if (statusResult.modifiedCount !== 1) {
      throw createAppError('ORDER_STATE_RACE', 'Order status changed while marking as paid.', 409);
    }

    const updated = await p2pOrders.findOne({ id: orderId });
    return updated;
  }

  async function setOrderDisputed(orderId, actor, options = {}) {
    const userId = resolveActorUserId(actor);
    if (!userId) {
      throw createAppError('INVALID_ACTOR', 'Actor is required.');
    }

    const order = await p2pOrders.findOne({ id: orderId });
    if (!order) {
      throw createAppError('ORDER_NOT_FOUND', 'Order not found.', 404);
    }
    const actorUsername = String(actor.username || '').trim().toLowerCase();
    const actorEmail = String(actor.email || '').trim().toLowerCase();
    const isActorParticipant =
      [order.sellerUserId, order.buyerUserId, order.sellerId, order.buyerId].includes(userId) ||
      Boolean(participantRole(order, { id: userId, username: actorUsername, email: actorEmail }));
    if (!isActorParticipant) {
      throw createAppError('FORBIDDEN', 'Only participants can raise dispute.', 403);
    }
    if (!['PENDING', 'PAID', 'PAYMENT_SENT', 'CREATED'].includes(order.status)) {
      throw createAppError('INVALID_ORDER_STATUS', 'Only active orders can be disputed. For completed orders use Order Inquiry.', 400);
    }

    const now = Date.now();
    const actorName = actor.username || 'User';
    const actorRole = order.buyerUserId === userId ? 'buyer' : 'seller';
    const otherRole = actorRole === 'buyer' ? 'seller' : 'buyer';
    const disputeReason = String(options.reason || options.appealReason || '').trim();
    const appealDetails = normalizeAppealDetails(options, actor, order);
    const disputeResult = await p2pOrders.updateOne(
      {
        id: orderId,
        status: order.status,
        $or: [{ releaseLock: { $exists: false } }, { releaseLockAt: { $lt: now - STALE_RELEASE_LOCK_MS } }]
      },
      {
        $set: {
          status: 'DISPUTED',
          updatedAt: now,
          disputedAt: now,
          disputeStatus: 'UNDER_REVIEW',
          disputedBy: actorName,
          appealedByRole: actorRole,
          appealedByUserId: userId,
          appealedByUsername: actorUsername,
          appealedByEmail: actorEmail,
          preDisputeStatus: order.status,
          ...(disputeReason ? { disputeReason: disputeReason.slice(0, 500) } : {}),
          ...(appealDetails ? { appealDetails } : {})
        },
        $push: {
          messages: {
            $each: [
              buildP2PSystemMessage(
                now,
                'dispute_actor',
                actorRole,
                `Appeal submitted${disputeReason ? ': ' + disputeReason.slice(0, 180) : ''}. Support will review this order.`
              ),
              buildP2PSystemMessage(now, 'dispute_counterparty', otherRole, `${actorName} has filed an appeal for this order.`)
            ]
          }
        }
      }
    );
    if (disputeResult.modifiedCount !== 1) {
      throw createAppError('ORDER_STATE_RACE', 'Order status changed. Please refresh the order.', 409);
    }

    return p2pOrders.findOne({ id: orderId });
  }

  // options.admin releases on support's behalf (a paid or appealed order):
  // { admin: { label, note, finalStatus, message } }. Without it only the seller may.
  async function releaseOrder(orderId, actor, options = {}) {
    const admin = options.admin || null;
    const actorId = admin ? `admin:${admin.label}` : resolveActorUserId(actor);
    if (!actorId) {
      throw createAppError('INVALID_ACTOR', 'Actor is required.');
    }

    try {
      // Non-transactional path (standalone MongoDB compatible).
      // Balance ops use optimistic retry loops inside applyWalletDeltaInSession.
      const result = await (async () => {
        const order = await p2pOrders.findOne({ id: orderId });
        if (!order) {
          throw createAppError('ORDER_NOT_FOUND', 'Order not found.', 404);
        }
        const releasable = admin ? [...PAYMENT_MARKED_ORDER_STATUSES, 'DISPUTED'] : ['PAYMENT_SENT'];
        if (!releasable.includes(order.status)) {
          throw createAppError('INVALID_ORDER_STATUS', admin
            ? `Only a paid or appealed order can be released. This one is ${order.status}.`
            : 'Only payment-sent orders can be released.');
        }
        if (!admin && order.sellerUserId !== actorId) {
          throw createAppError('FORBIDDEN', 'Only seller can release escrow.', 403);
        }

        const now = Date.now();
        const escrowAmount = ensurePositiveAmount(order.escrowAmount || order.assetAmount, 'Escrow amount');
        const releaseReference = String(order.reference || order.id || `release_${now}`).trim();

        // Claim the order before any money moves, so one order is released only once
        // however many requests arrive. Cancel and appeal respect the same claim.
        const releaseLock = `${now}_${Math.floor(Math.random() * 1e9)}`;
        const claim = await p2pOrders.updateOne(
          { id: orderId, status: order.status, releaseLock: { $exists: false } },
          { $set: { releaseLock, releaseLockAt: now, updatedAt: now } }
        );
        if (claim.modifiedCount !== 1) {
          throw createAppError('ORDER_RELEASE_IN_PROGRESS', admin ? ADMIN_CLAIMED_MESSAGE : RELEASE_CLAIMED_MESSAGE, 409);
        }
        // Only for failures where no money has moved: lets the seller try again.
        const unclaim = () => p2pOrders.updateOne(
          { id: orderId, releaseLock },
          { $unset: { releaseLock: '', releaseLockAt: '' }, $set: { updatedAt: Math.max(Date.now(), now + 1) } }
        );

        // BUG FIX: this always debited the full escrowAmount from the seller's LOCKED
        // balance only. p2pLocked is one pooled counter per seller (not per-order), and
        // it can legitimately be a little short of a single order's escrowAmount even
        // when nothing is wrong -- e.g. floating point rounding across many releases on
        // the same ad, or a seller with more than one order in flight. When that
        // happened, deltaLocked alone drove the locked balance negative and
        // applyWalletDeltaInSession threw "Insufficient locked balance" (shown to the
        // user as "Insufficient balance"), blocking a release the seller was entitled to
        // make even though the buyer had already paid. Falling back to the seller's
        // available balance for just the shortfall -- read fresh, right before use --
        // matches how much is actually owed without blocking the release.
        let fromLocked = 0;
        let fromAvailable = 0;
        try {
          const sellerWalletDoc = await wallets.findOne({ userId: order.sellerUserId }) || {};
          const sellerLocked    = Math.max(0, Number(sellerWalletDoc.p2pLocked || sellerWalletDoc.lockedBalance || 0));
          fromLocked = Math.min(sellerLocked, escrowAmount);
          fromAvailable = escrowAmount - fromLocked;

          await applyWalletDeltaInSession({
            session: null,
            userId: order.sellerUserId,
            username: order.sellerUsername,
            deltaAvailable: -fromAvailable,
            deltaLocked: -fromLocked,
            amount: escrowAmount,
            type: 'trade_sell',
            currency: String(order.asset || 'USDT').trim().toUpperCase(),
            referenceId: releaseReference,
            metadata: {
              role: 'seller',
              direction: 'locked_to_release',
              stage: 'escrow_release',
              orderId: order.id,
              orderReference: order.reference,
              offerId: order.offerId
            }
          });
        } catch (error) {
          if (WALLET_UNTOUCHED_ERRORS.includes(error.code)) await unclaim();
          throw error;
        }

        try {
          await applyWalletDeltaInSession({
            session: null,
            userId: order.buyerUserId,
            username: order.buyerUsername,
            deltaAvailable: escrowAmount,
            deltaLocked: 0,
            amount: escrowAmount,
            type: 'trade_buy',
            currency: String(order.asset || 'USDT').trim().toUpperCase(),
            referenceId: releaseReference,
            metadata: {
              role: 'buyer',
              direction: 'escrow_receive',
              stage: 'escrow_release',
              orderId: order.id,
              orderReference: order.reference,
              offerId: order.offerId
            }
          });
        } catch (error) {
          if (WALLET_UNTOUCHED_ERRORS.includes(error.code)) {
            // The buyer got nothing: return the seller's escrow, then unlock. If the
            // return itself fails the order stays locked for support to sort out.
            await applyWalletDeltaInSession({
              session: null,
              userId: order.sellerUserId,
              username: order.sellerUsername,
              deltaAvailable: fromAvailable,
              deltaLocked: fromLocked,
              amount: escrowAmount,
              type: 'refund',
              currency: String(order.asset || 'USDT').trim().toUpperCase(),
              referenceId: releaseReference,
              metadata: { stage: 'escrow_release_reversal', orderId: order.id, orderReference: order.reference }
            });
            await unclaim();
          }
          throw error;
        }

        // The trade itself is done. A fee problem is logged, never a reason to leave
        // the order open.
        let feeAmount = 0;
        let feeTaken = false;
        try {
          if (P2P_FEE_PERCENT > 0) {
            feeAmount = toAmount((escrowAmount * P2P_FEE_PERCENT) / 100);
            if (feeAmount > 0) {
              await applyWalletDeltaInSession({
                session: null,
                userId: order.buyerUserId,
                username: order.buyerUsername,
                deltaAvailable: -feeAmount,
                deltaLocked: 0,
                amount: feeAmount,
                type: 'fee',
                currency: String(order.asset || 'USDT').trim().toUpperCase(),
                referenceId: `${releaseReference}_fee`,
                metadata: {
                  stage: 'p2p_release_fee_debit',
                  orderId: order.id,
                  orderReference: order.reference,
                  feePercent: P2P_FEE_PERCENT
                }
              });
              feeTaken = true;

              await applyWalletDeltaInSession({
                session: null,
                userId: P2P_REVENUE_WALLET_USER_ID,
                username: P2P_REVENUE_WALLET_USERNAME,
                initialBalance: 0,
                deltaAvailable: feeAmount,
                deltaLocked: 0,
                amount: feeAmount,
                type: 'fee',
                currency: String(order.asset || 'USDT').trim().toUpperCase(),
                referenceId: `${releaseReference}_fee`,
                metadata: {
                  stage: 'p2p_release_fee_credit',
                  orderId: order.id,
                  orderReference: order.reference,
                  feePercent: P2P_FEE_PERCENT,
                  fromUserId: order.buyerUserId
                }
              });
            }
          }
        } catch (error) {
          console.error('[releaseOrder] fee step failed for order', orderId, 'fee taken from buyer:', feeTaken, error.message);
          if (!feeTaken) feeAmount = 0;
        }

        // Matched on the claim alone: the money has moved, so the order is complete.
        const statusUpdate = await p2pOrders.updateOne(
          { id: orderId, releaseLock },
          {
            $unset: { releaseLock: '', releaseLockAt: '' },
            $set: {
              status: admin?.finalStatus || 'COMPLETED',
              updatedAt: Math.max(Date.now(), now + 1),
              completedAt: now,
              feeAmount,
              ...(admin ? { releasedAt: now, releasedByAdmin: admin.label } : {}),
              ...(admin && order.status === 'DISPUTED'
                ? { disputeStatus: 'RESOLVED', disputeWinner: 'buyer', disputeResolution: admin.note || '', resolvedAt: now, resolvedByAdmin: admin.label }
                : {})
            },
            $push: {
              messages: {
                $each: admin ? [buildAdminMessage(now, 'release', admin.message || 'Escrow released by support. Funds credited to buyer.')] : [
                  buildP2PSystemMessage(
                    now,
                    'release_buyer',
                    'buyer',
                    `Seller released the assets. ${String(order.asset || 'USDT').toUpperCase()} has been credited to your account.`
                  ),
                  buildP2PSystemMessage(
                    now,
                    'release_seller',
                    'seller',
                    feeAmount > 0
                      ? `You've released the assets successfully. Fee deducted: ${feeAmount} ${String(order.asset || 'USDT').toUpperCase()}.`
                      : "You've released the assets successfully."
                  )
                ]
              }
            }
          }
        );

        if (statusUpdate.modifiedCount !== 1) {
          throw createAppError('ORDER_STATE_RACE', 'Order status changed during release.', 409);
        }

        return p2pOrders.findOne({ id: orderId });
      })();
      // Increment completed orders count OUTSIDE transaction so it always runs
      const _offerId = result && (result.offerId || result.adId);
      if (_offerId) {
        await p2pOffers.updateOne({ id: _offerId }, { $inc: { orders: 1 } }).catch(() => {});
      }
      await invokeAfterHook({
        operation: 'release_order',
        userId: actorId,
        referenceId: String(orderId || '').trim(),
        metadata: {
          orderId: String(orderId || '').trim()
        }
      });
      return result;
    } catch (error) {
      await logFailedBalanceAttempt(
        'release_order',
        {
          userId: actorId,
          amount: 0,
          referenceId: String(orderId || '').trim(),
          metadata: {
            orderId: String(orderId || '').trim()
          }
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'release_order',
          userId: actorId,
          referenceId: String(orderId || '').trim(),
          metadata: {
            orderId: String(orderId || '').trim()
          }
        },
        error
      );
      throw error;
    }
  }

  // An appeal decided for the seller: the escrow goes back to the seller's wallet.
  async function resolveDisputeForSeller(orderId, { label, note = '', message = '' } = {}) {
    const order = await p2pOrders.findOne({ id: orderId });
    if (!order) {
      throw createAppError('ORDER_NOT_FOUND', 'Order not found.', 404);
    }
    if (order.status !== 'DISPUTED') {
      throw createAppError('INVALID_ORDER_STATUS', 'Order is not under dispute.', 400);
    }
    const escrowAmount = ensurePositiveAmount(order.escrowAmount || order.assetAmount, 'Escrow amount');
    const sellerUserId = ensureUserId(order.sellerUserId || order.sellerId, 'sellerUserId');
    const now = Date.now();
    const releaseLock = `${now}_${Math.floor(Math.random() * 1e9)}`;
    const claim = await p2pOrders.updateOne(
      { id: orderId, status: 'DISPUTED', releaseLock: { $exists: false } },
      { $set: { releaseLock, releaseLockAt: now, updatedAt: now } }
    );
    if (claim.modifiedCount !== 1) {
      throw createAppError('ORDER_RELEASE_IN_PROGRESS', ADMIN_CLAIMED_MESSAGE, 409);
    }
    const unclaim = () => p2pOrders.updateOne(
      { id: orderId, releaseLock },
      { $unset: { releaseLock: '', releaseLockAt: '' }, $set: { updatedAt: Math.max(Date.now(), now + 1) } }
    );

    try {
      const wallet = await wallets.findOne({ userId: sellerUserId }) || {};
      // never return more than is actually locked
      const returned = Math.min(Math.max(0, Number(wallet.p2pLocked || wallet.lockedBalance || 0)), escrowAmount);
      if (returned <= 0) {
        throw createAppError('INSUFFICIENT_LOCKED_BALANCE', 'The seller has no locked balance to return. Check the ledger.', 400);
      }
      await applyWalletDeltaInSession({
        session: null,
        userId: sellerUserId,
        username: order.sellerUsername,
        deltaAvailable: returned,
        deltaLocked: -returned,
        amount: returned,
        type: 'refund',
        currency: String(order.asset || 'USDT').trim().toUpperCase(),
        referenceId: String(order.reference || order.id).trim(),
        metadata: { stage: 'dispute_return_to_seller', orderId: order.id, orderReference: order.reference, admin: label }
      });
    } catch (error) {
      if (WALLET_UNTOUCHED_ERRORS.includes(error.code)) await unclaim();
      throw error;
    }

    await p2pOrders.updateOne(
      { id: orderId, releaseLock },
      {
        $unset: { releaseLock: '', releaseLockAt: '' },
        $set: {
          status: 'RESOLVED',
          disputeStatus: 'RESOLVED',
          disputeWinner: 'seller',
          disputeResolution: note,
          resolvedAt: now,
          resolvedByAdmin: label,
          updatedAt: Math.max(Date.now(), now + 1)
        },
        $push: { messages: buildAdminMessage(now, 'resolve', message || 'Appeal resolved in favor of the seller.') }
      }
    );
    return p2pOrders.findOne({ id: orderId });
  }

  async function cancelOrder(orderId, actor, status = 'CANCELLED', options = {}) {
    const targetStatus = status === 'EXPIRED' ? 'EXPIRED' : 'CANCELLED';
    const actorId = resolveActorUserId(actor);
    const isSystem = actor?.isSystem === true;

    try {
      // Non-transactional path (standalone MongoDB compatible).
      const result = await (async () => {
        const order = await p2pOrders.findOne({ id: orderId });
        if (!order) {
          throw createAppError('ORDER_NOT_FOUND', 'Order not found.', 404);
        }
        // Admin (isSystem) dispute resolution may cancel a DISPUTED order to return escrow to the ad.
        const allowedStatuses = targetStatus === 'EXPIRED'
          ? EXPIRABLE_ORDER_STATUSES
          : isSystem
            ? [...CANCELLABLE_ORDER_STATUSES, 'DISPUTED']
            : CANCELLABLE_ORDER_STATUSES;
        if (!allowedStatuses.includes(order.status)) {
          throw createAppError('INVALID_ORDER_STATUS', `Order cannot be ${targetStatus.toLowerCase()}.`);
        }

        if (!isSystem && ![order.sellerUserId, order.buyerUserId].includes(actorId)) {
          throw createAppError('FORBIDDEN', 'Only buyer/seller can cancel this order.', 403);
        }
        // Per-user admin override: an admin can flag a specific user (e.g. one who
        // repeatedly abuses cancellation to back out after being paid) as unable to
        // cancel an order once payment has been marked sent — same trigger point as
        // the buyer-only rule below, just scoped to one user. isSystem bypasses this
        // too, since that's the admin's own dispute-resolution path.
        if (
          !isSystem &&
          targetStatus === 'CANCELLED' &&
          PAYMENT_MARKED_ORDER_STATUSES.includes(order.status) &&
          adminUserProfiles
        ) {
          const profile = await adminUserProfiles.findOne({ userId: actorId }).catch(() => null);
          if (profile && profile.cancelDisabled === true) {
            throw createAppError(
              'FORBIDDEN',
              'Your account is restricted from cancelling orders after payment has been marked as sent. Contact support if you believe this is a mistake.',
              403
            );
          }
        }
        if (
          !isSystem &&
          targetStatus === 'CANCELLED' &&
          PAYMENT_MARKED_ORDER_STATUSES.includes(order.status) &&
          actorId !== order.buyerUserId
        ) {
          throw createAppError('FORBIDDEN', 'Only the buyer can cancel after marking payment as paid.', 403);
        }

        // The seller cannot withdraw the USDT while the buyer still has time to pay.
        if (
          !isSystem &&
          targetStatus === 'CANCELLED' &&
          actorId === order.sellerUserId &&
          Number(order.expiresAt || 0) > Date.now()
        ) {
          throw createAppError(
            'FORBIDDEN',
            'The buyer still has time to pay. The order can be cancelled by the buyer, or ends by itself when the time runs out.',
            403
          );
        }

        const now = Date.now();
        const escrowAmount = ensurePositiveAmount(order.escrowAmount || order.assetAmount, 'Escrow amount');

        const actorName = actor?.username || (isSystem ? 'System' : 'User');
        const cancelledByBuyer = actorId && actorId === order.buyerUserId;
        const cancelledBySeller = actorId && actorId === order.sellerUserId;
        const buyerCancelText =
          targetStatus === 'EXPIRED'
            ? 'Order expired because payment was not completed in time.'
            : cancelledByBuyer
              ? "You've cancelled the order."
              : 'The seller has cancelled the order.';
        const sellerCancelText =
          targetStatus === 'EXPIRED'
            ? 'Order expired because the buyer did not complete payment in time.'
            : cancelledBySeller
              ? "You've cancelled the order."
              : 'The buyer has cancelled the order.';
        const cancelReason = targetStatus === 'CANCELLED' ? String(options.reason || '').trim() : '';
        const reasonText = cancelReason ? ` Reason: ${cancelReason}` : '';
        // Claim the order first: it must still be in the status the checks above were
        // made against. Only the request that makes this change returns the USDT.
        const statusResult = await p2pOrders.updateOne(
          {
            id: orderId,
            status: order.status,
            releaseLock: { $exists: false }
          },
          {
            $set: {
              status: targetStatus,
              updatedAt: now,
              cancelledByRole: cancelledByBuyer ? 'buyer' : cancelledBySeller ? 'seller' : 'system',
              ...(cancelReason ? { cancelReason } : {})
            },
            $push: {
              messages: {
                $each: [
                  buildP2PSystemMessage(now, 'cancel_buyer', 'buyer', buyerCancelText + reasonText),
                  buildP2PSystemMessage(now, 'cancel_seller', 'seller', sellerCancelText + reasonText)
                ]
              }
            }
          }
        );

        if (statusResult.modifiedCount !== 1) {
          throw createAppError('ORDER_STATE_RACE', 'Order status changed. Please refresh the order.', 409);
        }

        const adId = String(order.adId || order.offerId || '').trim();
        if (adId) {
          // Added in one database step, so orders cancelled together on the same ad
          // cannot overwrite each other's amounts.
          const restored = {
            $round: [{ $add: [{ $toDouble: { $ifNull: ['$availableAmount', { $ifNull: ['$available', 0] }] } }, escrowAmount] }, 8]
          };
          await p2pOffers.updateOne(
            { id: adId },
            [{ $set: { availableAmount: restored, available: restored, updatedAt: new Date(now) } }]
          );
        }

        if (order.escrowSource === 'seller_wallet') {
          const wallet = await wallets.findOne({ userId: order.sellerUserId });
          const returned = Math.min(resolveLockedBalance(wallet || {}), escrowAmount);
          if (returned > 0) {
            await applyWalletDeltaInSession({
              session: null,
              userId: order.sellerUserId,
              username: order.sellerUsername,
              deltaAvailable: returned,
              deltaLocked: -returned,
              amount: returned,
              type: 'refund',
              currency: String(order.asset || 'USDT').trim().toUpperCase(),
              referenceId: String(order.reference || order.id).trim(),
              metadata: { stage: 'p2p_order_escrow_return', orderId: order.id, orderReference: order.reference, status: targetStatus }
            });
          }
        }

        return p2pOrders.findOne({ id: orderId });
      })();
      await invokeAfterHook({
        operation: 'cancel_order',
        userId: actorId || 'system',
        referenceId: String(orderId || '').trim(),
        metadata: {
          orderId: String(orderId || '').trim(),
          status: targetStatus
        }
      });
      return result;
    } catch (error) {
      await logFailedBalanceAttempt(
        'cancel_order',
        {
          userId: actorId,
          amount: 0,
          referenceId: String(orderId || '').trim(),
          metadata: {
            orderId: String(orderId || '').trim(),
            status: targetStatus
          }
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'cancel_order',
          userId: actorId || 'system',
          referenceId: String(orderId || '').trim(),
          metadata: {
            orderId: String(orderId || '').trim(),
            status: targetStatus
          }
        },
        error
      );
      throw error;
    }
  }

  function normalizeWithdrawalCurrency(rawCurrency) {
    return String(rawCurrency || 'USDT')
      .trim()
      .toUpperCase();
  }

  function ensureWithdrawalAddress(rawAddress) {
    const address = String(rawAddress || '').trim();
    if (!address) {
      throw createAppError('INVALID_WITHDRAWAL_ADDRESS', 'Withdrawal address is required.');
    }
    if (address.length < 6 || address.length > 256) {
      throw createAppError('INVALID_WITHDRAWAL_ADDRESS', 'Withdrawal address format is invalid.');
    }
    return address;
  }

  function createWithdrawalRequestId() {
    return `wd_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`;
  }

  async function createWithdrawalRequest(userId, payload = {}) {
    const normalizedUserId = ensureUserId(userId);
    const normalizedAmount = ensurePositiveAmount(payload.amount, 'Withdrawal amount');
    const currency = normalizeWithdrawalCurrency(payload.currency);
    const address = ensureWithdrawalAddress(payload.address);
    const requestId = createWithdrawalRequestId();
    const metadata = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {};

    await invokeBeforeHook({
      operation: 'create_withdrawal_request',
      userId: normalizedUserId,
      amount: normalizedAmount,
      referenceId: requestId,
      metadata
    });

    try {
      const created = await runInTransaction(async (session) => {
        const sixtySecondsAgo = new Date(Date.now() - 60 * 1000);
        const existingPending = await withdrawalRequests.findOne(
          {
            userId: normalizedUserId,
            currency,
            address,
            amount: normalizedAmount,
            status: 'pending',
            createdAt: { $gte: sixtySecondsAgo }
          },
          { session }
        );

        if (existingPending) {
          throw createAppError(
            'DUPLICATE_WITHDRAWAL_REQUEST',
            'Withdrawal already submitted. Please wait a moment before trying again.',
            409
          );
        }

        await applyWalletDeltaInSession({
          session,
          userId: normalizedUserId,
          username: String(payload.username || normalizedUserId).trim(),
          deltaAvailable: -normalizedAmount,
          deltaLocked: normalizedAmount,
          amount: normalizedAmount,
          type: 'withdrawal',
          currency,
          referenceId: requestId,
          metadata: {
            stage: 'withdrawal_pending_lock',
            address,
            ...metadata
          }
        });

        const doc = buildWithdrawalRequest({
          requestId,
          userId: normalizedUserId,
          username: String(payload.username || normalizedUserId).trim(),
          email: String(payload.email || '').trim().toLowerCase(),
          amount: normalizedAmount,
          currency,
          address,
          status: 'pending',
          createdAt: new Date(),
          metadata
        });

        await withdrawalRequests.insertOne(doc, { session });
        return toWithdrawalResponse(doc);
      });

      await invokeAfterHook({
        operation: 'create_withdrawal_request',
        userId: normalizedUserId,
        amount: normalizedAmount,
        referenceId: requestId,
        metadata: {
          currency,
          address
        }
      });
      return created;
    } catch (error) {
      await logFailedBalanceAttempt(
        'create_withdrawal_request',
        {
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: requestId,
          metadata: {
            currency,
            address,
            ...metadata
          }
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'create_withdrawal_request',
          userId: normalizedUserId,
          amount: normalizedAmount,
          referenceId: requestId,
          metadata: {
            currency,
            address,
            ...metadata
          }
        },
        error
      );
      throw error;
    }
  }

  async function listWithdrawalRequests(userId, options = {}) {
    const normalizedUserId = ensureUserId(userId);
    const limit = Math.min(Math.max(Number(options.limit || 25), 1), 100);
    const rows = await withdrawalRequests
      .find({ userId: normalizedUserId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    return rows.map((row) => toWithdrawalResponse(row));
  }

  async function getWithdrawalRequestById(requestId) {
    const normalizedRequestId = String(requestId || '').trim();
    if (!normalizedRequestId) {
      return null;
    }
    const row = await withdrawalRequests.findOne({ requestId: normalizedRequestId });
    return toWithdrawalResponse(row);
  }

  // Admin correction of the destination address on a withdrawal that has NOT yet been
  // processed. Atomic + validated: the update only lands while the request is still
  // PENDING, so an admin cannot silently redirect crypto that is already approved/sent.
  // Returns { previousAddress, newAddress, request }.
  async function updateWithdrawalRequestAddress(requestId, rawAddress) {
    const normalizedRequestId = String(requestId || '').trim();
    if (!normalizedRequestId) {
      throw createAppError('INVALID_WITHDRAWAL_REQUEST_ID', 'Withdrawal request id is required.');
    }
    const newAddress = ensureWithdrawalAddress(rawAddress);

    const existing = await withdrawalRequests.findOne({ requestId: normalizedRequestId });
    if (!existing) {
      throw createAppError('WITHDRAWAL_NOT_FOUND', 'Withdrawal request not found.', 404);
    }
    const currentStatus = normalizeWithdrawalStatus(existing.status || 'pending');
    if (currentStatus !== 'pending') {
      throw createAppError(
        'INVALID_WITHDRAWAL_STATE',
        'Only pending withdrawals can have their address changed.',
        409
      );
    }
    const previousAddress = existing.address || existing.toAddress || null;

    const result = await withdrawalRequests.updateOne(
      { requestId: normalizedRequestId, status: existing.status },
      { $set: { address: newAddress, toAddress: newAddress, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) {
      // Status changed underneath us between the read and the write.
      throw createAppError(
        'INVALID_WITHDRAWAL_STATE',
        'Withdrawal request changed state — address not updated.',
        409
      );
    }

    const updated = await withdrawalRequests.findOne({ requestId: normalizedRequestId });
    return {
      previousAddress,
      newAddress,
      request: toWithdrawalResponse(updated)
    };
  }

  async function processWithdrawalRequest(requestId, status, actor = {}) {
    const normalizedRequestId = String(requestId || '').trim();
    if (!normalizedRequestId) {
      throw createAppError('INVALID_WITHDRAWAL_REQUEST_ID', 'Withdrawal request id is required.');
    }
    const targetStatus = normalizeWithdrawalStatus(status);
    const actorId = String(actor.userId || actor.id || '').trim() || 'system';
    const actorName = String(actor.username || actor.name || 'System').trim() || 'System';
    const isAdminAction = actor.isAdmin === true;

    await invokeBeforeHook({
      operation: 'process_withdrawal_request',
      userId: actorId,
      referenceId: normalizedRequestId,
      metadata: {
        status: targetStatus
      }
    });

    try {
      const processed = await runInTransaction(async (session) => {
        const request = await withdrawalRequests.findOne({ requestId: normalizedRequestId }, { session });
        if (!request) {
          throw createAppError('WITHDRAWAL_NOT_FOUND', 'Withdrawal request not found.', 404);
        }
        if (!isAdminAction && String(request.userId || '').trim() !== actorId) {
          throw createAppError('FORBIDDEN', 'You cannot process another user withdrawal request.', 403);
        }

        const amount = ensurePositiveAmount(request.amount, 'Withdrawal amount');
        const currency = normalizeWithdrawalCurrency(request.currency);
        const currentStatus = normalizeWithdrawalStatus(request.status || 'pending');

        if (currentStatus === targetStatus) {
          return { ...toWithdrawalResponse(request), unchanged: true };
        }

        if (!isAdminAction && currentStatus !== 'pending') {
          throw createAppError('INVALID_WITHDRAWAL_STATE', 'Only pending withdrawals can be cancelled.', 409);
        }

        // Requests approved before money was deducted on approval have no fundsDeductedAt:
        // their amount is still in the locked balance.
        const alreadyDeducted = Boolean(request.fundsDeductedAt);
        let deductedNow = false;
        const deductLocked = async (stage) => {
          await applyWalletDeltaInSession({
            session,
            userId: request.userId,
            username: String(actor.username || request.userId).trim(),
            deltaAvailable: 0,
            deltaLocked: -amount,
            amount,
            type: 'withdrawal',
            currency,
            referenceId: `${normalizedRequestId}_${stage}`,
            onceKey: `withdrawal_debit:${normalizedRequestId}`,
            metadata: { stage: `withdrawal_${stage}_debit`, actorId, actorName }
          });
          deductedNow = true;
        };

        if (targetStatus === 'approved') {
          if (!isAdminAction) {
            throw createAppError('FORBIDDEN', 'Only admin can approve withdrawal requests.', 403);
          }
          if (currentStatus !== 'pending') {
            throw createAppError('INVALID_WITHDRAWAL_STATE', 'Only pending withdrawals can be approved.');
          }
          await deductLocked('approve');
        } else if (targetStatus === 'rejected') {
          if (!['pending', 'approved'].includes(currentStatus)) {
            throw createAppError('INVALID_WITHDRAWAL_STATE', 'Only pending/approved withdrawals can be rejected.');
          }
          // Rejecting is a refund — the user must get their `amount` back no matter
          // what, so unlocking can't be allowed to fail the whole rejection just
          // because the wallet's lockedBalance ledger has drifted out of sync with
          // this specific request. Clamp how much we pull OUT of locked to what's
          // actually sitting there, while still crediting the full amount back to
          // available — otherwise this throws INSUFFICIENT_LOCKED_BALANCE and
          // blocks admin from rejecting an otherwise-valid request.
          const walletForUnlock = await wallets.findOne({ userId: request.userId }, { session });
          const currentlyLocked = resolveLockedBalance(walletForUnlock);
          const lockedDelta = alreadyDeducted ? 0 : -Math.min(amount, currentlyLocked);
          await applyWalletDeltaInSession({
            session,
            userId: request.userId,
            username: String(actor.username || request.userId).trim(),
            deltaAvailable: amount,
            deltaLocked: lockedDelta,
            amount,
            type: 'refund',
            currency,
            referenceId: `${normalizedRequestId}_reject`,
            onceKey: `withdrawal_refund:${normalizedRequestId}`,
            metadata: {
              stage: alreadyDeducted ? 'withdrawal_rejected_refund' : 'withdrawal_rejected_unlock',
              actorId,
              actorName,
              reason: String(actor.reason || '').trim()
            }
          });

          // Admin rejection (not the user's own cancel) is a fraud/abuse signal:
          // block new P2P sell ads until an admin clears it. Live ads untouched.
          if (isAdminAction && adminUserProfiles) {
            await adminUserProfiles.updateOne(
              { userId: request.userId },
              {
                $set: {
                  sellRestricted: true,
                  sellRestrictedReason: 'withdrawal_rejected',
                  sellRestrictedAt: new Date(),
                  updatedAt: new Date()
                }
              },
              { upsert: true, session }
            ).catch(() => {});
          }
        } else if (targetStatus === 'sent') {
          if (!isAdminAction) {
            throw createAppError('FORBIDDEN', 'Only admin can mark withdrawal as sent.', 403);
          }
          if (!['approved', 'pending'].includes(currentStatus)) {
            throw createAppError('INVALID_WITHDRAWAL_STATE', 'Only approved/pending withdrawals can be sent.');
          }
          if (!alreadyDeducted) await deductLocked('sent');
        }

        const processedAt = new Date();
        const saved = await withdrawalRequests.updateOne(
          { requestId: normalizedRequestId, status: request.status },
          {
            $set: {
              status: targetStatus,
              processedAt,
              ...(deductedNow ? { fundsDeductedAt: processedAt } : {}),
              metadata: {
                ...(request.metadata && typeof request.metadata === 'object' ? request.metadata : {}),
                actorId,
                actorName,
                reason: String(actor.reason || '').trim()
              }
            }
          },
          { session }
        );
        if (saved.matchedCount === 0) {
          throw createAppError('INVALID_WITHDRAWAL_STATE', 'Withdrawal changed while it was being processed. Refresh and try again.', 409);
        }

        const updated = await withdrawalRequests.findOne({ requestId: normalizedRequestId }, { session });
        return toWithdrawalResponse(updated);
      });

      await invokeAfterHook({
        operation: 'process_withdrawal_request',
        userId: actorId,
        referenceId: normalizedRequestId,
        metadata: {
          status: targetStatus
        }
      });
      return processed;
    } catch (error) {
      await logFailedBalanceAttempt(
        'process_withdrawal_request',
        {
          userId: actorId,
          referenceId: normalizedRequestId,
          metadata: {
            status: targetStatus
          }
        },
        error
      );
      await invokeFailedHook(
        {
          operation: 'process_withdrawal_request',
          userId: actorId,
          referenceId: normalizedRequestId,
          metadata: {
            status: targetStatus
          }
        },
        error
      );
      throw error;
    }
  }

  async function expireOrders(nowMs = Date.now()) {
    const candidates = await p2pOrders
      .find({
        status: { $in: EXPIRABLE_ORDER_STATUSES },
        expiresAt: { $lte: nowMs }
      })
      .project({ id: 1 })
      .limit(100)
      .toArray();

    let expired = 0;
    for (const order of candidates) {
      try {
        await cancelOrder(
          order.id,
          {
            userId: 'system',
            username: 'System',
            isSystem: true
          },
          'EXPIRED'
        );
        expired += 1;
      } catch (error) {
        if (!['ORDER_NOT_FOUND', 'INVALID_ORDER_STATUS', 'ORDER_STATE_RACE'].includes(error.code)) {
          throw error;
        }
      }
    }

    return { expired };
  }

  return {
    ensureWallet,
    getWallet,
    ensureSeedWallets,
    creditAvailable,
    debitAvailable,
    lockFunds,
    unlockFunds,
    transferLockedToAvailable,
    adminAdjustBalance,
    createWithdrawalRequest,
    getWithdrawalRequestById,
    listWithdrawalRequests,
    updateWithdrawalRequestAddress,
    processWithdrawalRequest,
    activateMerchant,
    createEscrowOrder,
    markOrderPaid,
    setOrderDisputed,
    releaseOrder,
    resolveDisputeForSeller,
    cancelOrder,
    expireOrders,
    createEscrowAd,
    fundedSellAds,
    sellAdCapacity,
    unlockFreeLocked,
    closeAd,
    resizeAd,
    cleanupDemoAds,
    makeSeedUserId,
    createAppError
  };
}

module.exports = {
  createWalletService,
  makeSeedUserId,
  createAppError,
  ensurePositiveAmount,
  ensureUserId
};
