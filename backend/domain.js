const PAYMENT_METHODS = new Set(['cash', 'bank_transfer', 'card']);

function parseMoney(value) {
  const cents = parseStoredCents(value);
  if (cents <= 0) throw badRequest('Enter an amount greater than zero with up to two decimal places.');
  return cents;
}

function parseStoredCents(value) {
  const text = String(value);
  if (!/^\d+(\.\d{1,2})?$/.test(text)) throw badRequest('Enter a valid amount with up to two decimal places.');
  return Math.round(Number(text) * 100);
}

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function formatMoney(cents) {
  return (cents / 100).toFixed(2);
}

function paymentStatus(method) {
  if (!PAYMENT_METHODS.has(method)) throw badRequest('Choose a supported payment method.');
  return method === 'cash' ? 'succeeded' : 'pending';
}

function invoiceStatus(totalCents, settledCents) {
  if (settledCents >= totalCents) return 'paid';
  if (settledCents > 0) return 'partially_paid';
  return 'unpaid';
}

function assertBranchAccess(user, branchId) {
  const allowed = user.role === 'admin' || user.branchIds.includes(Number(branchId));
  if (!allowed) {
    const error = new Error('You do not have access to this branch.');
    error.status = 403;
    throw error;
  }
}

module.exports = {
  PAYMENT_METHODS,
  parseMoney,
  formatMoney,
  parseStoredCents,
  paymentStatus,
  invoiceStatus,
  assertBranchAccess
};
