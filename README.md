# Branchline Sales Desk

A local multi-branch sales tracking application with a classic desktop-style interface, an Express API, and MySQL 8.4.

## Run locally

Requirements: Node.js 20+ and Docker Compose.

```sh
npm install
docker compose up -d mysql
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in:

- Email: `admin@demo.local`
- Password: `demo12345`

The demo administrator can view all three sample branches. The database is initialized automatically on the first container start and retains data in the `sales_mysql_data` volume. The application creates the demo user and sample invoices on first server startup.

To change local settings, edit `.env` (based on `.env.example`). Change the demo password and JWT secret before any shared or deployed use. MySQL is bound to `127.0.0.1:3307` for local development. Local MySQL public-key retrieval is permitted only for this loopback setup; production mode requires TLS certificate verification (set `DB_SSL_CA` to a trusted CA file where needed).

## Implemented

- Branch-scoped sales, invoice snapshots, product pricing from the server, and payment ledger.
- Dashboard totals, branch comparison, recent sales, payment-method mix, searchable sales register, and notifications.
- Cash is marked collected when recorded. Bank transfers remain pending until an authorized manager/admin verifies the bank reference. Card entries remain pending because no live payment gateway is configured.
- Partial payment recording through the API, idempotency keys on financial create operations, refund requests with approval, and an admin completion record after an external refund is actually issued.
- Server-side role and branch authorization, password hashing, expiring JWT sessions, login rate limiting, SQL parameter binding, financial audit records, and transaction-scoped writes.
- In-app notifications are transactional. Email/SMS/push delivery, provider webhooks, live card processing, tax calculation, statutory invoice numbering, and inventory are not enabled.

## Checks

```sh
npm test
```

For local development only. This starter is not yet a production accounting or payment-processing system. Before production, configure jurisdiction-specific tax/invoice rules, a payment provider, hardened secrets/TLS, user provisioning and roles, backups/restore, notification delivery, and independent business/security review.
