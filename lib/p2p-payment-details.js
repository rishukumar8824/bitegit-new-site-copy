// The seller account a buyer should pay for one order, taken from the seller's saved methods.
const clean = (value) => String(value || '').trim();
const lower = (value) => clean(value).toLowerCase();
const UPI_LABEL = /\bupi\b|paytm|phone ?pe|g(oogle)? ?pay/;
const BANK_LABEL = /bank|imps|neft|rtgs/;

const isBank = (method) => /bank/i.test(clean(method.type)) || Boolean(clean(method.accountNumber));
const isUpi = (method) => !isBank(method) && Boolean(clean(method.upiId));
const payable = (method) => Boolean(clean(method.upiId) || clean(method.accountNumber) || clean(method.qrCode));

// Returns null when no saved method clearly belongs to the order's payment label.
function pickSellerPaymentDetails(methods, label) {
  const wanted = lower(label);
  const usable = (Array.isArray(methods) ? methods : []).filter(payable);
  const method =
    usable.find((m) => [m.nickname, m.provider, m.type].some((v) => lower(v) === wanted)) ||
    (UPI_LABEL.test(wanted) ? usable.find(isUpi) : null) ||
    (BANK_LABEL.test(wanted) ? usable.find(isBank) : null);
  if (!method) return null;
  return {
    methodName: clean(method.nickname) || clean(method.type),
    accountName: clean(method.accountHolder),
    vpa: clean(method.upiId),
    accountNumber: clean(method.accountNumber),
    ifsc: clean(method.ifsc),
    bankName: clean(method.bankName),
    bankBranch: clean(method.bankBranch),
    accountType: clean(method.accountType)
  };
}

module.exports = { pickSellerPaymentDetails };
