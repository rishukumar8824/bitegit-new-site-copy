// What the public may see of a P2P ad. Ads are stored with their owner's email and account id; those must
// not leave the server in the ad lists, which need no login.

// Never sent to anyone through the public ad routes, not even the owner.
const PRIVATE_KEY = /email|phone|mobile/i;
const PRIVATE_FIELDS = new Set(['_id', 'importMeta']);

// Account identifiers. The user id is a hash of the email address, so it is private too. The owner gets
// it back, because the website uses it to recognise "my ad".
const OWNER_ONLY_FIELDS = new Set(['createdByUserId', 'merchantId']);

function toPublicAd(ad, viewerId = '') {
  if (!ad || typeof ad !== 'object') {
    return ad;
  }
  const viewer = String(viewerId || '').trim();
  const isOwner = Boolean(viewer) && String(ad.createdByUserId || '').trim() === viewer;

  const result = {};
  for (const [key, value] of Object.entries(ad)) {
    if (PRIVATE_KEY.test(key) || PRIVATE_FIELDS.has(key)) {
      continue;
    }
    if (!isOwner && OWNER_ONLY_FIELDS.has(key)) {
      continue;
    }
    result[key] = value;
  }
  return result;
}

module.exports = { toPublicAd };
