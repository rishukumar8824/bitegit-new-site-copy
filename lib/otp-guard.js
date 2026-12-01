const crypto = require('crypto');

// Guessing a 6-digit emailed code is only safe while both of these hold:
// each code accepts a few tries, and one address can only get a few codes per hour.
const MAX_OTP_ATTEMPTS = 5;

function createOtpCode() {
  return String(crypto.randomInt(100000, 1000000));
}

// In memory: the site runs as one process, and a restart only resets the counters.
function createOtpSendGate({ cooldownMs = 60 * 1000, windowMs = 60 * 60 * 1000, maxPerWindow = 5 } = {}) {
  const sends = new Map(); // contact -> send times inside the window

  return function take(contact, { hasActiveCode = false, now = Date.now() } = {}) {
    if (sends.size > 5000) {
      for (const [key, times] of sends) {
        if (!times.some((at) => now - at < windowMs)) sends.delete(key);
      }
    }
    const recent = (sends.get(contact) || []).filter((at) => now - at < windowMs);
    // A code that is still valid was just sent: keep it, send nothing new.
    if (hasActiveCode && recent.length && now - recent[recent.length - 1] < cooldownMs) {
      return { status: 'cooldown' };
    }
    if (recent.length >= maxPerWindow) {
      return { status: 'limit', retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
    }
    recent.push(now);
    sends.set(contact, recent);
    return { status: 'send' };
  };
}

// Checks a code and uses it up. The attempt is counted in the database before the code is
// compared, so guesses sent at the same moment cannot share one attempt.
async function consumeOtp(repos, contact, code, purpose) {
  const expired = { ok: false, reason: 'expired', message: 'Verification code expired. Please request a new code.' };
  const tooMany = { ok: false, reason: 'too_many', message: 'Too many failed attempts. Request a new code.' };

  const state = await repos.incrementSignupOtpAttempts(contact, { purpose });
  if (!state) return expired;

  const expiresAtMs = new Date(state.expiresAt).getTime();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs < Date.now()) {
    await repos.deleteSignupOtp(contact, { purpose });
    return expired;
  }

  const attempts = Number(state.attempts || 0);
  if (attempts > MAX_OTP_ATTEMPTS) {
    await repos.deleteSignupOtp(contact, { purpose });
    return tooMany;
  }

  if (String(state.code || '').trim() !== String(code || '').trim()) {
    if (attempts >= MAX_OTP_ATTEMPTS) {
      await repos.deleteSignupOtp(contact, { purpose });
      return tooMany;
    }
    return { ok: false, reason: 'invalid', message: 'Invalid verification code.' };
  }

  // only one request can remove the code, so it works once
  return (await repos.consumeSignupOtp(contact, state.code, { purpose })) ? { ok: true } : expired;
}

// shared by the app and website password-reset routes, so one address has one allowance
const passwordResetSendGate = createOtpSendGate();
const signupSendGate = createOtpSendGate();

module.exports = {
  MAX_OTP_ATTEMPTS,
  createOtpCode,
  createOtpSendGate,
  consumeOtp,
  passwordResetSendGate,
  signupSendGate
};
