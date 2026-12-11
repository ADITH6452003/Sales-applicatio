require('dotenv').config();

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const pool = require('./db');
const api = require('./routes');
const { seedDatabase } = require('./seed');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error('Set JWT_SECRET to a random value of at least 32 characters before starting the server.');
}

const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(express.json({ limit: '100kb' }));
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false }));
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'unavailable', database: 'disconnected' });
  }
});
app.use('/api', api);
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((err, _req, res, _next) => {
  if (res.headersSent) return;
  if (err.status) return res.status(err.status).json({ error: err.message });
  if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'This record already exists.' });
  console.error('Request failed:', err);
  res.status(500).json({ error: 'The request could not be completed.' });
});

const port = Number(process.env.PORT || 3000);
seedDatabase()
  .then(() => {
    app.listen(port, () => console.log(`Sales tracker ready at http://localhost:${port}`));
  })
  .catch((error) => {
    console.error('Startup failed:', error.message);
    process.exitCode = 1;
  });
