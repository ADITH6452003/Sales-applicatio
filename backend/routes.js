const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');
const pool = require('./db');
const { requireAuth, requireRole } = require('./auth');
const { parseMoney, parseStoredCents, formatMoney, paymentStatus, assertBranchAccess } = require('./domain');

const router = express.Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function branchFilter(user, requestedBranch) {
  if (requestedBranch) {
    const branchId = Number(requestedBranch);
    if (!Number.isInteger(branchId) || branchId <= 0) {
      const error = new Error('Choose a valid branch.');
      error.status = 400;
      throw error;
    }
    assertBranchAccess(user, branchId);
    return { clause: ' AND b.id = ?', params: [branchId] };
  }
  if (user.role === 'admin') return { clause: '', params: [] };
  if (!user.branchIds.length) return { clause: ' AND 1 = 0', params: [] };
  return {
    clause: ` AND b.id IN (${user.branchIds.map(() => '?').join(',')})`,
    params: user.branchIds
  };
}

async function writeAudit(connection, userId, branchId, action, entityType, entityId, details = {}) {
  await connection.execute(
    `INSERT INTO audit_logs (user_id, branch_id, action, entity_type, entity_id, details)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, branchId || null, action, entityType, String(entityId), JSON.stringify(details)]
  );
}

router.post('/auth/login', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!email || !password || password.length > 200) {
    return res.status(400).json({ error: 'Enter your email and password.' });
  }

  const [users] = await pool.execute(
    'SELECT id, name, email, password_hash, role, active FROM users WHERE email = ? LIMIT 1',
    [email]
  );
  const user = users[0];
  if (!user || !user.active || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  const [branchRows] = await pool.execute(
    `SELECT b.id, b.code, b.name, b.city, b.timezone
     FROM branches b
     JOIN user_branches ub ON ub.branch_id = b.id
     WHERE ub.user_id = ? AND b.active = TRUE ORDER BY b.name`,
    [user.id]
  );
  const branchIds = branchRows.map((branch) => branch.id);
  const token = jwt.sign(
    { sub: user.id, name: user.name, email: user.email, role: user.role, branchIds },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
  );
  res.json({
    token,
    user: { id: user.id, name: user.name, email: user.email, role: user.role, branches: branchRows }
  });
}));

router.use(requireAuth);

router.get('/auth/me', asyncRoute(async (req, res) => {
  const [branches] = await pool.execute(
    `SELECT b.id, b.code, b.name, b.city, b.timezone
     FROM branches b JOIN user_branches ub ON ub.branch_id = b.id
     WHERE ub.user_id = ? AND b.active = TRUE ORDER BY b.name`,
    [req.user.sub]
  );
  res.json({ user: { id: req.user.sub, name: req.user.name, email: req.user.email, role: req.user.role, branches } });
}));

router.get('/branches', asyncRoute(async (req, res) => {
  const [branches] = await pool.execute(
    `SELECT b.id, b.code, b.name, b.city, b.timezone
     FROM branches b
     ${req.user.role === 'admin' ? '' : 'JOIN user_branches ub ON ub.branch_id = b.id'}
     WHERE b.active = TRUE ${req.user.role === 'admin' ? '' : 'AND ub.user_id = ?'}
     ORDER BY b.name`,
    req.user.role === 'admin' ? [] : [req.user.sub]
  );
  res.json({ branches });
}));

router.get('/products', asyncRoute(async (_req, res) => {
  const [products] = await pool.query(
    `SELECT id, sku, name, category, unit_price AS unitPrice
     FROM products WHERE active = TRUE ORDER BY category, name`
  );
  res.json({ products });
}));

router.get('/dashboard', asyncRoute(async (req, res) => {
  const scope = branchFilter(req.user, req.query.branchId);
  const [summaryRows] = await pool.query(
    `SELECT
       COALESCE(SUM(ss.salesCount), 0) AS salesCount,
       COALESCE(SUM(ss.grossSales), 0) AS grossSales,
       COALESCE(SUM(pp.collected), 0) AS collected,
       COALESCE(SUM(pp.pendingPayments), 0) AS pendingPayments,
       COALESCE(SUM(ss.todaySales), 0) AS todaySales
     FROM branches b
     LEFT JOIN (
       SELECT branch_id, COUNT(*) AS salesCount, SUM(total) AS grossSales,
         SUM(CASE WHEN created_at >= CURRENT_DATE() THEN total ELSE 0 END) AS todaySales
       FROM sales WHERE status <> 'void' GROUP BY branch_id
     ) ss ON ss.branch_id = b.id
     LEFT JOIN (
       SELECT s.branch_id,
         SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END) AS collected,
         SUM(CASE WHEN p.status = 'pending' THEN p.amount ELSE 0 END) AS pendingPayments
       FROM sales s JOIN payments p ON p.sale_id = s.id
       WHERE s.status <> 'void' GROUP BY s.branch_id
     ) pp ON pp.branch_id = b.id
     WHERE b.active = TRUE ${scope.clause}`,
    scope.params
  );
  const [branchRows] = await pool.query(
    `SELECT b.id, b.code, b.name, b.city,
       COALESCE(ss.salesCount, 0) AS salesCount,
       COALESCE(ss.grossSales, 0) AS grossSales,
       COALESCE(pp.collected, 0) AS collected
     FROM branches b
     LEFT JOIN (
       SELECT branch_id, COUNT(*) AS salesCount, SUM(total) AS grossSales
       FROM sales WHERE status <> 'void' GROUP BY branch_id
     ) ss ON ss.branch_id = b.id
     LEFT JOIN (
       SELECT s.branch_id, SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END) AS collected
       FROM sales s JOIN payments p ON p.sale_id = s.id
       WHERE s.status <> 'void' GROUP BY s.branch_id
     ) pp ON pp.branch_id = b.id
     WHERE b.active = TRUE ${scope.clause}
     ORDER BY grossSales DESC`,
    scope.params
  );
  const [recent] = await pool.query(
    `SELECT s.id, s.invoice_number AS invoiceNumber, s.customer_name AS customerName,
       s.total, s.currency, s.created_at AS createdAt, b.name AS branchName,
       COALESCE(SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END), 0) AS collected,
       COALESCE(SUM(CASE WHEN p.status = 'pending' THEN p.amount ELSE 0 END), 0) AS pending
     FROM sales s JOIN branches b ON b.id = s.branch_id
     LEFT JOIN payments p ON p.sale_id = s.id
     WHERE s.status <> 'void' ${scope.clause}
     GROUP BY s.id ORDER BY s.created_at DESC LIMIT 8`,
    scope.params
  );
  const [methods] = await pool.query(
    `SELECT p.method, COALESCE(SUM(p.amount), 0) AS amount
     FROM payments p JOIN sales s ON s.id = p.sale_id
     JOIN branches b ON b.id = s.branch_id
     WHERE p.status = 'succeeded' AND s.status <> 'void' ${scope.clause}
     GROUP BY p.method`,
    scope.params
  );
  res.json({ summary: summaryRows[0], branches: branchRows, recentSales: recent, paymentMethods: methods });
}));

router.get('/sales', asyncRoute(async (req, res) => {
  const scope = branchFilter(req.user, req.query.branchId);
  const search = String(req.query.search || '').trim().slice(0, 100);
  const searchClause = search ? ' AND (s.invoice_number LIKE ? OR s.customer_name LIKE ?)' : '';
  const searchParams = search ? [`%${search}%`, `%${search}%`] : [];
  const [sales] = await pool.query(
    `SELECT s.id, s.invoice_number AS invoiceNumber, s.customer_name AS customerName,
       s.customer_email AS customerEmail, s.total, s.currency, s.status, s.created_at AS createdAt,
       b.id AS branchId, b.name AS branchName,
       COALESCE(SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END), 0) AS collected,
       COALESCE(SUM(CASE WHEN p.status = 'pending' THEN p.amount ELSE 0 END), 0) AS pending
     FROM sales s JOIN branches b ON b.id = s.branch_id
     LEFT JOIN payments p ON p.sale_id = s.id
     WHERE 1 = 1 ${scope.clause}${searchClause}
     GROUP BY s.id ORDER BY s.created_at DESC LIMIT 100`,
    [...scope.params, ...searchParams]
  );
  res.json({ sales });
}));

router.get('/payments', asyncRoute(async (req, res) => {
  const scope = branchFilter(req.user, req.query.branchId);
  const [payments] = await pool.query(
    `SELECT p.id, p.sale_id AS saleId, p.method, p.status, p.amount, p.currency,
       p.reference, p.created_at AS createdAt, s.invoice_number AS invoiceNumber,
       s.customer_name AS customerName, b.name AS branchName
     FROM payments p JOIN sales s ON s.id = p.sale_id
     JOIN branches b ON b.id = s.branch_id
     WHERE s.status <> 'void' ${scope.clause}
     ORDER BY p.created_at DESC LIMIT 200`,
    scope.params
  );
  res.json({ payments });
}));

router.get('/sales/:id', asyncRoute(async (req, res) => {
  const [sales] = await pool.execute(
    `SELECT s.id, s.branch_id AS branchId, s.invoice_number AS invoiceNumber,
       s.customer_name AS customerName, s.customer_email AS customerEmail,
       s.status, s.currency, s.subtotal, s.tax_total AS taxTotal, s.total,
       s.created_at AS createdAt, b.name AS branchName
     FROM sales s JOIN branches b ON b.id = s.branch_id WHERE s.id = ?`,
    [req.params.id]
  );
  const sale = sales[0];
  if (!sale) return res.status(404).json({ error: 'Sale not found.' });
  assertBranchAccess(req.user, sale.branchId);
  const [items] = await pool.execute(
    `SELECT sku_snapshot AS sku, name_snapshot AS name, quantity, unit_price AS unitPrice, line_total AS lineTotal
     FROM sale_items WHERE sale_id = ? ORDER BY id`,
    [sale.id]
  );
  const [payments] = await pool.execute(
    `SELECT id, method, status, amount, currency, reference, created_at AS createdAt
     FROM payments WHERE sale_id = ? ORDER BY id DESC`,
    [sale.id]
  );
  const [refunds] = await pool.execute(
    `SELECT r.id, r.amount, r.reason, r.status, r.created_at AS createdAt, p.method
     FROM refund_requests r JOIN payments p ON p.id = r.payment_id
     WHERE p.sale_id = ? ORDER BY r.id DESC`,
    [sale.id]
  );
  res.json({ sale, items, payments, refunds });
}));

router.post('/sales', asyncRoute(async (req, res) => {
  const branchId = Number(req.body.branchId);
  assertBranchAccess(req.user, branchId);
  if (!['admin', 'manager', 'sales'].includes(req.user.role)) {
    return res.status(403).json({ error: 'You do not have permission to record sales.' });
  }
  const customerName = String(req.body.customerName || '').trim().slice(0, 160);
  const customerEmail = String(req.body.customerEmail || '').trim().toLowerCase().slice(0, 190) || null;
  const entries = Array.isArray(req.body.items) ? req.body.items : [];
  if (!customerName || entries.length < 1 || entries.length > 30) {
    return res.status(400).json({ error: 'Enter a customer name and at least one product.' });
  }
  if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
    return res.status(400).json({ error: 'Enter a valid customer email address.' });
  }
  const idempotencyKey = req.get('Idempotency-Key');
  if (!idempotencyKey || !/^[A-Za-z0-9._:-]{8,64}$/.test(idempotencyKey)) {
    return res.status(400).json({ error: 'A valid Idempotency-Key header is required.' });
  }

  const quantities = new Map();
  for (const entry of entries) {
    const productId = Number(entry.productId);
    const quantity = Number(entry.quantity);
    if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return res.status(400).json({ error: 'Products must have a valid ID and a quantity between 1 and 99.' });
    }
    quantities.set(productId, (quantities.get(productId) || 0) + quantity);
  }
  if ([...quantities.values()].some((quantity) => quantity > 99)) {
    return res.status(400).json({ error: 'A product quantity cannot exceed 99.' });
  }
  const productIds = [...quantities.keys()];
  const [products] = await pool.query(
    `SELECT id, sku, name, unit_price FROM products WHERE active = TRUE AND id IN (${productIds.map(() => '?').join(',')})`,
    productIds
  );
  if (products.length !== productIds.length) {
    return res.status(400).json({ error: 'One or more selected products are unavailable.' });
  }
  const lineItems = products.map((product) => {
    const quantity = quantities.get(product.id);
    const unitPriceCents = parseMoney(product.unit_price);
    return { ...product, quantity, unitPriceCents, lineTotalCents: unitPriceCents * quantity };
  });
  const totalCents = lineItems.reduce((sum, item) => sum + item.lineTotalCents, 0);
  let payment = null;
  if (req.body.payment) {
    const amountCents = parseMoney(req.body.payment.amount);
    const method = String(req.body.payment.method || '');
    paymentStatus(method);
    if (amountCents > totalCents) return res.status(400).json({ error: 'Payment cannot exceed the sale total.' });
    payment = {
      amount: formatMoney(amountCents),
      method,
      status: paymentStatus(method),
      reference: String(req.body.payment.reference || '').trim().slice(0, 120) || null
    };
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existingSales] = await connection.execute(
      `SELECT id, branch_id AS branchId, invoice_number AS invoiceNumber, total, currency
       FROM sales WHERE created_by = ? AND idempotency_key = ?`,
      [req.user.sub, idempotencyKey]
    );
    if (existingSales.length) {
      assertBranchAccess(req.user, existingSales[0].branchId);
      await connection.commit();
      return res.status(200).json({
        id: existingSales[0].id,
        invoiceNumber: existingSales[0].invoiceNumber,
        total: existingSales[0].total,
        currency: existingSales[0].currency
      });
    }
    const [branches] = await connection.execute('SELECT code FROM branches WHERE id = ? AND active = TRUE FOR UPDATE', [branchId]);
    if (!branches.length) {
      const error = new Error('Selected branch is unavailable.');
      error.status = 400;
      throw error;
    }
    const invoiceNumber = `INV-${branches[0].code}-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const subtotal = formatMoney(totalCents);
    const [result] = await connection.execute(
      `INSERT INTO sales
        (branch_id, invoice_number, customer_name, customer_email, status, currency, subtotal, tax_total, total, created_by, idempotency_key)
       VALUES (?, ?, ?, ?, 'confirmed', 'USD', ?, 0, ?, ?, ?)`,
      [branchId, invoiceNumber, customerName, customerEmail, subtotal, subtotal, req.user.sub, idempotencyKey]
    );
    for (const item of lineItems) {
      await connection.execute(
        `INSERT INTO sale_items
          (sale_id, product_id, sku_snapshot, name_snapshot, quantity, unit_price, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [result.insertId, item.id, item.sku, item.name, item.quantity, formatMoney(item.unitPriceCents), formatMoney(item.lineTotalCents)]
      );
    }
    if (payment) {
      await connection.execute(
        `INSERT INTO payments (sale_id, method, status, amount, currency, reference, recorded_by)
         VALUES (?, ?, ?, ?, 'USD', ?, ?)`,
        [result.insertId, payment.method, payment.status, payment.amount, payment.reference, req.user.sub]
      );
    }
    await connection.execute(
      `INSERT INTO notifications (branch_id, type, title, message)
       VALUES (?, 'sale.created', 'New sale recorded', ?)`,
      [branchId, `${invoiceNumber} · ${customerName} · $${subtotal}`]
    );
    await writeAudit(connection, req.user.sub, branchId, 'sale.created', 'sale', result.insertId, {
      invoiceNumber, total: subtotal, currency: 'USD', paymentMethod: payment?.method || null
    });
    await connection.commit();
    res.status(201).json({ id: result.insertId, invoiceNumber, total: subtotal, currency: 'USD' });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      const [existingSales] = await pool.execute(
        `SELECT id, branch_id AS branchId, invoice_number AS invoiceNumber, total, currency
         FROM sales WHERE created_by = ? AND idempotency_key = ?`,
        [req.user.sub, idempotencyKey]
      );
      if (existingSales.length) {
        return res.status(200).json({
          id: existingSales[0].id,
          invoiceNumber: existingSales[0].invoiceNumber,
          total: existingSales[0].total,
          currency: existingSales[0].currency
        });
      }
    }
    throw error;
  } finally {
    connection.release();
  }
}));

router.post('/sales/:id/payments', asyncRoute(async (req, res) => {
  const amountCents = parseMoney(req.body.amount);
  const method = String(req.body.method || '');
  const status = paymentStatus(method);
  const reference = String(req.body.reference || '').trim().slice(0, 120) || null;
  const idempotencyKey = req.get('Idempotency-Key');
  if (!idempotencyKey || !/^[A-Za-z0-9._:-]{8,64}$/.test(idempotencyKey)) {
    return res.status(400).json({ error: 'A valid Idempotency-Key header is required.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existingPayments] = await connection.execute(
      `SELECT id, sale_id AS saleId, amount, status FROM payments
       WHERE recorded_by = ? AND idempotency_key = ?`,
      [req.user.sub, idempotencyKey]
    );
    if (existingPayments.length) {
      const [existingSale] = await connection.execute('SELECT branch_id AS branchId FROM sales WHERE id = ?', [existingPayments[0].saleId]);
      assertBranchAccess(req.user, existingSale[0].branchId);
      await connection.commit();
      return res.status(200).json({ id: existingPayments[0].id, status: existingPayments[0].status, amount: existingPayments[0].amount });
    }
    const [sales] = await connection.execute(
      `SELECT id, branch_id AS branchId, total, status FROM sales WHERE id = ? FOR UPDATE`,
      [req.params.id]
    );
    const sale = sales[0];
    if (!sale) {
      const error = new Error('Sale not found.');
      error.status = 404;
      throw error;
    }
    assertBranchAccess(req.user, sale.branchId);
    if (sale.status === 'void') {
      const error = new Error('Payments cannot be added to a void sale.');
      error.status = 409;
      throw error;
    }
    const [totals] = await connection.execute(
      `SELECT COALESCE(SUM(CASE WHEN status IN ('succeeded', 'pending') THEN amount ELSE 0 END), 0) AS reserved
       FROM payments WHERE sale_id = ?`,
      [sale.id]
    );
    const remaining = parseStoredCents(sale.total) - parseStoredCents(totals[0].reserved || '0.00');
    if (amountCents > remaining) {
      const error = new Error('Payment exceeds the remaining amount due.');
      error.status = 409;
      throw error;
    }
    const [result] = await connection.execute(
      `INSERT INTO payments (sale_id, method, status, amount, currency, reference, recorded_by, idempotency_key)
       VALUES (?, ?, ?, ?, 'USD', ?, ?, ?)`,
      [sale.id, method, status, formatMoney(amountCents), reference, req.user.sub, idempotencyKey]
    );
    await connection.execute(
      `INSERT INTO notifications (branch_id, type, title, message)
       VALUES (?, ?, ?, ?)`,
      [sale.branchId, status === 'succeeded' ? 'payment.succeeded' : 'payment.pending',
        status === 'succeeded' ? 'Payment recorded' : 'Payment needs confirmation',
        `${formatMoney(amountCents)} USD · ${method.replace('_', ' ')}`]
    );
    await writeAudit(connection, req.user.sub, sale.branchId, 'payment.recorded', 'payment', result.insertId, {
      saleId: sale.id, amount: formatMoney(amountCents), method, status
    });
    await connection.commit();
    res.status(201).json({ id: result.insertId, status, amount: formatMoney(amountCents) });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      const [existingPayments] = await pool.execute(
        `SELECT id, amount, status FROM payments WHERE recorded_by = ? AND idempotency_key = ?`,
        [req.user.sub, idempotencyKey]
      );
      if (existingPayments.length) {
        return res.status(200).json({ id: existingPayments[0].id, status: existingPayments[0].status, amount: existingPayments[0].amount });
      }
    }
    throw error;
  } finally {
    connection.release();
  }
}));

router.post('/payments/:id/refunds', asyncRoute(async (req, res) => {
  const amountCents = parseMoney(req.body.amount);
  const reason = String(req.body.reason || '').trim().slice(0, 500);
  if (!reason) return res.status(400).json({ error: 'A refund reason is required.' });
  const idempotencyKey = req.get('Idempotency-Key');
  if (!idempotencyKey || !/^[A-Za-z0-9._:-]{8,64}$/.test(idempotencyKey)) {
    return res.status(400).json({ error: 'A valid Idempotency-Key header is required.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existingRefunds] = await connection.execute(
      'SELECT id, status FROM refund_requests WHERE requested_by = ? AND idempotency_key = ?',
      [req.user.sub, idempotencyKey]
    );
    if (existingRefunds.length) {
      await connection.commit();
      return res.status(200).json({ id: existingRefunds[0].id, status: existingRefunds[0].status });
    }
    const [rows] = await connection.execute(
      `SELECT p.id, p.amount, p.status, p.sale_id AS saleId, s.branch_id AS branchId
       FROM payments p JOIN sales s ON s.id = p.sale_id WHERE p.id = ? FOR UPDATE`,
      [req.params.id]
    );
    const payment = rows[0];
    if (!payment) {
      const error = new Error('Payment not found.');
      error.status = 404;
      throw error;
    }
    assertBranchAccess(req.user, payment.branchId);
    if (payment.status !== 'succeeded') {
      const error = new Error('Only successfully collected payments can be refunded.');
      error.status = 409;
      throw error;
    }
    const [reservedRows] = await connection.execute(
      `SELECT COALESCE(SUM(amount), 0) AS reserved FROM refund_requests
       WHERE payment_id = ? AND status IN ('requested', 'approved', 'completed')`,
      [payment.id]
    );
    if (amountCents > parseStoredCents(payment.amount) - parseStoredCents(reservedRows[0].reserved || '0.00')) {
      const error = new Error('Refund exceeds the remaining refundable amount.');
      error.status = 409;
      throw error;
    }
    const [result] = await connection.execute(
      `INSERT INTO refund_requests (payment_id, amount, reason, requested_by, idempotency_key)
       VALUES (?, ?, ?, ?, ?)`,
      [payment.id, formatMoney(amountCents), reason, req.user.sub, idempotencyKey]
    );
    await writeAudit(connection, req.user.sub, payment.branchId, 'refund.requested', 'refund', result.insertId, {
      paymentId: payment.id, amount: formatMoney(amountCents), reason
    });
    await connection.commit();
    res.status(201).json({ id: result.insertId, status: 'requested' });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      const [existingRefunds] = await pool.execute(
        'SELECT id, status FROM refund_requests WHERE requested_by = ? AND idempotency_key = ?',
        [req.user.sub, idempotencyKey]
      );
      if (existingRefunds.length) {
        return res.status(200).json({ id: existingRefunds[0].id, status: existingRefunds[0].status });
      }
    }
    throw error;
  } finally {
    connection.release();
  }
}));

router.post('/payments/:id/verify-bank-transfer', requireRole('admin', 'manager'), asyncRoute(async (req, res) => {
  const reference = String(req.body.reference || '').trim().slice(0, 120);
  if (!reference) return res.status(400).json({ error: 'Enter the verified bank transaction reference.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT p.id, p.method, p.status, s.branch_id AS branchId
       FROM payments p JOIN sales s ON s.id = p.sale_id WHERE p.id = ? FOR UPDATE`,
      [req.params.id]
    );
    const payment = rows[0];
    if (!payment) {
      const error = new Error('Payment not found.');
      error.status = 404;
      throw error;
    }
    assertBranchAccess(req.user, payment.branchId);
    if (payment.method !== 'bank_transfer' || payment.status !== 'pending') {
      const error = new Error('Only pending bank transfers can be verified here.');
      error.status = 409;
      throw error;
    }
    await connection.execute("UPDATE payments SET status = 'succeeded', reference = ? WHERE id = ?", [reference, payment.id]);
    await connection.execute(
      `INSERT INTO notifications (branch_id, type, title, message)
       VALUES (?, 'payment.succeeded', 'Bank transfer verified', ?)`,
      [payment.branchId, `Payment #${payment.id} verified · ${reference}`]
    );
    await writeAudit(connection, req.user.sub, payment.branchId, 'payment.bank_transfer_verified', 'payment', payment.id, { reference });
    await connection.commit();
    res.json({ id: payment.id, status: 'succeeded' });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

router.post('/refunds/:id/review', requireRole('admin', 'manager'), asyncRoute(async (req, res) => {
  const decision = String(req.body.decision || '');
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ error: 'Choose approve or reject.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT r.id, r.status, p.sale_id AS saleId, s.branch_id AS branchId
       FROM refund_requests r JOIN payments p ON p.id = r.payment_id
       JOIN sales s ON s.id = p.sale_id WHERE r.id = ? FOR UPDATE`,
      [req.params.id]
    );
    const refund = rows[0];
    if (!refund) {
      const error = new Error('Refund request not found.');
      error.status = 404;
      throw error;
    }
    assertBranchAccess(req.user, refund.branchId);
    if (refund.status !== 'requested') {
      const error = new Error('This refund request has already been reviewed.');
      error.status = 409;
      throw error;
    }
    await connection.execute(
      `UPDATE refund_requests SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [decision, req.user.sub, refund.id]
    );
    await writeAudit(connection, req.user.sub, refund.branchId, `refund.${decision}`, 'refund', refund.id);
    await connection.commit();
    res.json({ id: refund.id, status: decision });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

router.post('/refunds/:id/complete', requireRole('admin'), asyncRoute(async (req, res) => {
  const reference = String(req.body.reference || '').trim().slice(0, 120);
  if (!reference) return res.status(400).json({ error: 'Enter the external refund confirmation reference.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT r.id, r.status, p.sale_id AS saleId, s.branch_id AS branchId
       FROM refund_requests r JOIN payments p ON p.id = r.payment_id
       JOIN sales s ON s.id = p.sale_id WHERE r.id = ? FOR UPDATE`,
      [req.params.id]
    );
    const refund = rows[0];
    if (!refund) {
      const error = new Error('Refund request not found.');
      error.status = 404;
      throw error;
    }
    assertBranchAccess(req.user, refund.branchId);
    if (refund.status !== 'approved') {
      const error = new Error('Only approved refunds can be marked complete.');
      error.status = 409;
      throw error;
    }
    await connection.execute(
      `UPDATE refund_requests SET status = 'completed', completion_reference = ? WHERE id = ?`,
      [reference, refund.id]
    );
    const [refundTotals] = await connection.execute(
      `SELECT COALESCE(SUM(amount), 0) AS refunded FROM refund_requests
       WHERE status = 'completed' AND payment_id IN (SELECT id FROM payments WHERE sale_id = ?)`,
      [refund.saleId]
    );
    const [paymentTotals] = await connection.execute(
      `SELECT COALESCE(SUM(amount), 0) AS collected FROM payments WHERE sale_id = ? AND status = 'succeeded'`,
      [refund.saleId]
    );
    const status = parseStoredCents(refundTotals[0].refunded || '0.00') >= parseStoredCents(paymentTotals[0].collected || '0.00')
      ? 'refunded' : 'partially_refunded';
    await connection.execute('UPDATE sales SET status = ? WHERE id = ?', [status, refund.saleId]);
    await connection.execute(
      `INSERT INTO notifications (branch_id, type, title, message)
       VALUES (?, 'payment.refund_completed', 'Refund completed', ?)`,
      [refund.branchId, `Refund #${refund.id} confirmed · ${reference}`]
    );
    await writeAudit(connection, req.user.sub, refund.branchId, 'refund.completed', 'refund', refund.id, { reference });
    await connection.commit();
    res.json({ id: refund.id, status: 'completed', reference });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

router.get('/notifications', asyncRoute(async (req, res) => {
  const scope = branchFilter(req.user, req.query.branchId);
  const [notifications] = await pool.query(
    `SELECT n.id, n.type, n.title, n.message, n.read_at AS readAt, n.created_at AS createdAt,
       b.name AS branchName
     FROM notifications n JOIN branches b ON b.id = n.branch_id
     WHERE 1 = 1 ${scope.clause} ORDER BY n.created_at DESC LIMIT 50`,
    scope.params
  );
  res.json({ notifications });
}));

router.patch('/notifications/:id/read', asyncRoute(async (req, res) => {
  const [result] = await pool.execute(
    `UPDATE notifications n JOIN branches b ON b.id = n.branch_id
     SET n.read_at = CURRENT_TIMESTAMP
     WHERE n.id = ? AND n.read_at IS NULL
       ${req.user.role === 'admin' ? '' : `AND b.id IN (${req.user.branchIds.map(() => '?').join(',') || 'NULL'})`}`,
    req.user.role === 'admin' ? [req.params.id] : [req.params.id, ...req.user.branchIds]
  );
  if (!result.affectedRows) return res.status(404).json({ error: 'Notification not found or already read.' });
  res.json({ ok: true });
}));

router.get('/reports/sales', asyncRoute(async (req, res) => {
  const scope = branchFilter(req.user, req.query.branchId);
  const from = String(req.query.from || '').slice(0, 10);
  const to = String(req.query.to || '').slice(0, 10);
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) {
    return res.status(400).json({ error: 'Dates must use YYYY-MM-DD format.' });
  }
  const dateClause = `${from ? ' AND s.created_at >= ?' : ''}${to ? ' AND s.created_at < DATE_ADD(?, INTERVAL 1 DAY)' : ''}`;
  const dateParams = [...(from ? [from] : []), ...(to ? [to] : [])];
  const [rows] = await pool.query(
    `SELECT b.name AS branchName, COALESCE(ss.salesCount, 0) AS salesCount,
       COALESCE(ss.grossSales, 0) AS grossSales, COALESCE(pp.collected, 0) AS collected,
       COALESCE(pp.pending, 0) AS pending
     FROM branches b
     LEFT JOIN (
       SELECT s.branch_id, COUNT(*) AS salesCount, SUM(s.total) AS grossSales
       FROM sales s WHERE s.status <> 'void'${dateClause} GROUP BY s.branch_id
     ) ss ON ss.branch_id = b.id
     LEFT JOIN (
       SELECT s.branch_id,
         SUM(CASE WHEN p.status = 'succeeded' THEN p.amount ELSE 0 END) AS collected,
         SUM(CASE WHEN p.status = 'pending' THEN p.amount ELSE 0 END) AS pending
       FROM sales s JOIN payments p ON p.sale_id = s.id
       WHERE s.status <> 'void'${dateClause} GROUP BY s.branch_id
     ) pp ON pp.branch_id = b.id
     WHERE b.active = TRUE ${scope.clause} ORDER BY grossSales DESC`,
    [...dateParams, ...dateParams, ...scope.params]
  );
  res.json({ report: rows });
}));

module.exports = router;
