// Who is the seller and who is the buyer of an order.
// Account ids decide, then the (unique) email. Usernames come from the part of the email before
// the @, so two accounts can share one: a name only counts for an old order that stored no id
// and no email for that side.
const clean = (value) => String(value || '').trim();
const lower = (value) => clean(value).toLowerCase();

function sideMatches(order, role, user) {
  const entries = (Array.isArray(order.participants) ? order.participants : []).filter((p) => p && p.role === role);
  const ids = [order[`${role}UserId`], order[`${role}Id`], ...entries.map((p) => p.id)].map(clean).filter(Boolean);
  const emails = [order[`${role}Email`], ...entries.map((p) => p.email)].map(lower).filter(Boolean);
  if (clean(user.id) && ids.includes(clean(user.id))) return true;
  if (lower(user.email) && emails.includes(lower(user.email))) return true;
  if (ids.length || emails.length) return false;
  const names = [order[`${role}Username`], ...entries.map((p) => p.username)].map(lower).filter(Boolean);
  return Boolean(lower(user.username)) && names.includes(lower(user.username));
}

function participantRole(order, user) {
  if (!order || !user) return '';
  if (sideMatches(order, 'seller', user)) return 'seller';
  if (sideMatches(order, 'buyer', user)) return 'buyer';
  return '';
}

module.exports = { participantRole };
