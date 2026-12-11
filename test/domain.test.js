const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseMoney,
  parseStoredCents,
  formatMoney,
  paymentStatus,
  invoiceStatus,
  assertBranchAccess
} = require('../backend/domain');

test('money helpers use exact cents and allow stored zero totals', () => {
  assert.equal(parseMoney('249.00'), 24900);
  assert.equal(parseMoney('0.99'), 99);
  assert.equal(parseStoredCents('0.00'), 0);
  assert.equal(formatMoney(24999), '249.99');
});

test('money input rejects invalid precision, zero, and negatives', () => {
  for (const value of ['0', '-1', '1.001', '1e2', 'abc']) {
    assert.throws(() => parseMoney(value), { status: 400 });
  }
});

test('only cash is treated as collected without an external confirmation', () => {
  assert.equal(paymentStatus('cash'), 'succeeded');
  assert.equal(paymentStatus('bank_transfer'), 'pending');
  assert.equal(paymentStatus('card'), 'pending');
  assert.throws(() => paymentStatus('crypto'), { status: 400 });
});

test('invoice payment state distinguishes unpaid, partial, and paid', () => {
  assert.equal(invoiceStatus(10000, 0), 'unpaid');
  assert.equal(invoiceStatus(10000, 2500), 'partially_paid');
  assert.equal(invoiceStatus(10000, 10000), 'paid');
});

test('branch authorization rejects cross-branch access', () => {
  const user = { role: 'sales', branchIds: [1, 2] };
  assert.doesNotThrow(() => assertBranchAccess(user, 2));
  assert.throws(() => assertBranchAccess(user, 3), { status: 403 });
  assert.doesNotThrow(() => assertBranchAccess({ role: 'admin', branchIds: [] }, 3));
});
