const mysql = require('mysql2/promise');

const tlsOptions = process.env.DB_SSL_CA
  ? { ssl: { ca: require('node:fs').readFileSync(process.env.DB_SSL_CA) } }
  : process.env.NODE_ENV === 'production'
    ? { ssl: { rejectUnauthorized: true } }
    : { allowPublicKeyRetrieval: true };

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3307),
  user: process.env.DB_USER || 'sales_app',
  password: process.env.DB_PASSWORD || 'local_sales_password',
  database: process.env.DB_NAME || 'sales_tracker',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  decimalNumbers: false,
  timezone: 'Z',
  ...tlsOptions
});

module.exports = pool;
