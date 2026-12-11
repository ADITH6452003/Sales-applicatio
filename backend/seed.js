const bcrypt = require('bcryptjs');
const pool = require('./db');

async function seedDatabase() {
  const [existing] = await pool.execute('SELECT id FROM users WHERE email = ?', ['admin@demo.local']);
  let userId;
  if (existing.length) {
    userId = existing[0].id;
  } else {
    const password = process.env.DEMO_PASSWORD || 'demo12345';
    const passwordHash = await bcrypt.hash(password, 12);
    const [result] = await pool.execute(
      'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
      ['Alex Morgan', 'admin@demo.local', passwordHash, 'admin']
    );
    userId = result.insertId;
  }

  await pool.execute(
    `INSERT IGNORE INTO user_branches (user_id, branch_id)
     SELECT ?, id FROM branches WHERE active = TRUE`,
    [userId]
  );

  const [salesCount] = await pool.query('SELECT COUNT(*) AS count FROM sales');
  if (Number(salesCount[0].count) === 0) {
    const [branches] = await pool.query('SELECT id, code FROM branches ORDER BY id');
    const [products] = await pool.query('SELECT id, sku, name, unit_price FROM products ORDER BY id');
    const [alex] = await pool.execute('SELECT id FROM users WHERE email = ?', ['admin@demo.local']);
    const saleSeed = [
      { branch: 0, customer: 'Olivia Bennett', product: 0, qty: 1, method: 'card', status: 'succeeded' },
      { branch: 1, customer: 'Noah Williams', product: 3, qty: 1, method: 'cash', status: 'succeeded' },
      { branch: 0, customer: 'Emma Thompson', product: 2, qty: 1, method: 'bank_transfer', status: 'pending' },
      { branch: 2, customer: 'Liam Anderson', product: 1, qty: 2, method: 'cash', status: 'succeeded' },
      { branch: 1, customer: 'Sophia Martinez', product: 4, qty: 1, method: 'card', status: 'succeeded' },
      { branch: 0, customer: 'James Wilson', product: 5, qty: 1, method: 'cash', status: 'succeeded' }
    ];

    for (const [index, item] of saleSeed.entries()) {
      const branch = branches[item.branch];
      const product = products[item.product];
      const amount = (Number(product.unit_price) * item.qty).toFixed(2);
      const invoice = `INV-${branch.code}-DEMO-${String(index + 1).padStart(3, '0')}`;
      const [sale] = await pool.execute(
        `INSERT INTO sales
          (branch_id, invoice_number, customer_name, status, currency, subtotal, tax_total, total, created_by)
         VALUES (?, ?, ?, 'confirmed', 'USD', ?, 0, ?, ?)
         ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
        [branch.id, invoice, item.customer, amount, amount, alex[0].id]
      );
      await pool.execute(
        `INSERT INTO sale_items (sale_id, product_id, sku_snapshot, name_snapshot, quantity, unit_price, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [sale.insertId, product.id, product.sku, product.name, item.qty, product.unit_price, amount]
      );
      await pool.execute(
        `INSERT INTO payments (sale_id, method, status, amount, currency, reference, recorded_by)
         VALUES (?, ?, ?, ?, 'USD', ?, ?)`,
        [sale.insertId, item.method, item.status, amount, `DEMO-${String(index + 1).padStart(4, '0')}`, alex[0].id]
      );
      await pool.execute(
        `INSERT INTO notifications (branch_id, type, title, message)
         VALUES (?, 'sale.created', 'New sale recorded', ?)`,
        [branch.id, `${invoice} · ${item.customer} · $${amount}`]
      );
    }
  }
}

if (require.main === module) {
  require('dotenv').config();
  seedDatabase()
    .then(() => {
      console.log('Database seed complete. Demo sign-in: admin@demo.local');
      return pool.end();
    })
    .catch(async (error) => {
      console.error('Database seed failed:', error.message);
      await pool.end();
      process.exitCode = 1;
    });
}

module.exports = { seedDatabase };
