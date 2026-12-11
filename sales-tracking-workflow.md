# Multi-Branch Sales Tracking System

## 1. Purpose and design boundary

Design a reliable system for recording and tracking branch sales, invoices, payments, refunds, notifications, and management reporting. This is a proposed baseline, not a claim that the design is already implemented or guaranteed flaw-free. It must be validated against business, tax, accounting, and payment-provider requirements before production.

### Baseline assumptions

- One company operates multiple branches; head office can oversee branches while branch users are restricted to assigned branches.
- A sale can be for a walk-in or registered customer, can be paid in multiple installments or tenders, and can be partially refunded.
- The system records sales and payment status. Inventory reservation/fulfilment is an optional module or integration, not presumed to replace an existing stock system.
- Payment providers are integrated through adapters. The system never stores card numbers, CVVs, or payment-provider secrets in application records.
- Network access is required for committing a sale in the first version. Offline sales require a separate conflict-resolution and synchronization design.
- One invoice has one currency. Tax rules, invoice numbering, retention, and supported payment methods are configured for the operating jurisdiction.

## 2. End-to-end workflow

```mermaid
flowchart TD
    A[Sign in] --> B[Select permitted branch]
    B --> C[Create quote or sale]
    C --> D[Validate customer, prices, discounts and tax]
    D --> E{Confirm sale}
    E -->|Invalid| C
    E -->|Valid| F[Persist sale and invoice atomically]
    F --> G[Reserve/fulfil stock if inventory integration is enabled]
    F --> H[Record payment or payment attempt]
    H --> I{Payment result}
    I -->|Pending| J[Await provider callback / reconciliation]
    I -->|Failed| K[Show outstanding balance; retry or choose another tender]
    I -->|Succeeded| L[Allocate captured funds to invoice]
    J --> L
    L --> M[Recalculate invoice payment status]
    G --> N[Track fulfilment separately]
    M --> O[Queue notification and audit event]
    N --> O
    O --> P[Branch and head-office dashboards]
    M --> Q{Refund or correction requested?}
    Q -->|Yes| R[Permission/approval check, then refund or reversal]
    R --> O
```

### Operational steps

1. **Authenticate and scope access.** Resolve the user's company, role, and permitted branch IDs on the server. Branch selection is not an authorization mechanism by itself.
2. **Create a quote or sale.** Select products/services, quantities, customer (optional for walk-ins), and payment intent. Quote expiry and conversion are optional business rules.
3. **Validate and price.** Recalculate prices, discounts, tax, and totals on the server. Save line descriptions, SKU, unit price, discount, tax rate/breakdown, and currency as transaction-time snapshots so later catalog changes cannot rewrite history.
4. **Confirm atomically.** Validate branch access and business rules, assign a branch-specific invoice number, save the sale and invoice, and—if configured—reserve stock. Use a database transaction; do not create an invoice for a rejected sale.
5. **Collect payment.** Support cash, bank transfer, card/provider, and other explicitly configured methods. Allow split tenders and partial payments only within policy. Record pending and failed attempts; only confirmed/captured funds reduce the balance. A provider return/redirect page is not proof of payment.
6. **Fulfil independently.** Track fulfilment status separately from payment status. Whether unpaid orders may be released is a configurable policy. Inventory reservation, shipment, and return events are recorded if the inventory/fulfilment module is enabled.
7. **Notify and audit.** Commit a notification event with the transaction, then deliver asynchronously. Record who performed each state-changing action and when.
8. **Correct safely.** Do not edit or delete a posted financial record to hide a mistake. Void an eligible unpaid invoice, issue a credit note/refund for posted transactions, and retain links to the original records. Require approval for configured thresholds or exceptional actions.
9. **Reconcile and report.** Reconcile provider settlements and manual bank receipts against recorded payments. Show branch-local operational views and company-wide authorized views; distinguish sales totals, collected cash, outstanding balances, refunds, and settlement discrepancies.

## 3. State model and invariants

Keep sale, fulfilment, invoice, and payment states independent; a single overloaded `status` cannot accurately represent them.

| Entity | Suggested states | Meaning |
|---|---|---|
| Sale | `draft`, `confirmed`, `partially_fulfilled`, `fulfilled`, `cancelled` | Commercial order lifecycle |
| Invoice | `issued`, `partially_paid`, `paid`, `void` | Amount due and legal-document lifecycle |
| Payment attempt | `initiated`, `pending`, `succeeded`, `failed`, `cancelled` | One collection attempt; retries create new attempts |
| Refund | `requested`, `pending`, `succeeded`, `failed`, `cancelled` | Money returned against a successful payment |
| Fulfilment | `not_started`, `in_progress`, `fulfilled`, `returned`, `cancelled` | Delivery/pickup lifecycle, when applicable |

Core invariants:

- `invoice.balance_due = invoice.total - successful_allocations + successful_refund_allocations`, subject to explicit credit-note rules; never compute money using binary floating point.
- Allocations cannot exceed the captured payment amount or the invoice's eligible outstanding amount. Refunds cannot exceed the refundable captured amount.
- Payment provider callbacks are authenticated and idempotent. Replaying a callback cannot collect or allocate money twice.
- A failed, pending, or merely initiated attempt is not collected revenue.
- Posted records are immutable in financial substance; corrections use linked reversals, voids, or credit notes.
- Invoice number uniqueness is scoped to the legally required issuer/branch and numbering period. Allocate numbers transactionally; never rely on a UI-generated number.
- Every read and write is authorized against company and branch scope on the server. Cross-branch access is explicit and auditable.
- Currency is stored with every monetary record. Totals are rounded according to the configured currency and jurisdictional tax rules.

## 4. HLD — High-Level Design

### Recommended initial architecture

Start with a **modular monolith** and asynchronous workers. This keeps sale/invoice/payment transactions consistent and avoids premature microservice complexity. Modules have explicit interfaces and can be extracted later if scale or ownership requires it.

```mermaid
flowchart LR
    U[Branch staff / HQ] --> FE[Web or mobile client]
    FE --> API[Authenticated application API]
    API --> AUTH[Identity, roles and branch scope]
    API --> SALES[Sales and pricing module]
    API --> BILL[Invoice and tax module]
    API --> PAY[Payments, allocations and refunds]
    API --> FUL[Optional inventory/fulfilment adapter]
    SALES --> DB[(Relational database)]
    BILL --> DB
    PAY --> DB
    API --> OUTBOX[Transactional outbox]
    OUTBOX --> Q[Durable queue / worker]
    Q --> NOTIFY[Notification service]
    NOTIFY --> CH[Email / SMS / push / in-app providers]
    PAY <--> PG[Payment provider adapter]
    PG -->|Signed webhook| API
    DB --> REP[Reporting / exports]
    API --> AUD[Append-only audit records]
```

### Components and responsibilities

- **Client:** Sale entry, branch dashboard, payment collection, receipt view, refund request, and authorized reports. Treat all client values as untrusted.
- **Application API:** Validation, authorization, idempotency, domain transactions, and stable versioned endpoints.
- **Identity/access:** Prefer a proven identity provider. Enforce company/branch and role permissions on every request.
- **Sales/pricing:** Quotes, orders, line snapshots, discount policy, and sale lifecycle.
- **Invoice/tax:** Numbering, tax snapshots, receipts/credit notes, and outstanding balances.
- **Payments:** Provider adapters, cash/manual payment recording, attempts, allocations, refunds, reconciliation, and webhook inbox.
- **Notifications:** Templates, recipient preferences, delivery attempts, retries, and channel-provider adapters. Delivery failure must not roll back a sale.
- **Database:** PostgreSQL or equivalent transactional relational database as the system of record.
- **Queue/workers:** Durable asynchronous delivery for notifications, settlement imports, and report jobs. Use an outbox so a committed sale cannot lose its notification event.
- **Reporting:** Begin with indexed transactional queries and scheduled exports; add a read replica/warehouse only when volume or reporting needs justify it.
- **Observability:** Structured logs, metrics, tracing, audit events, queue age, provider error rates, and reconciliation alerts. Never log credentials, full payment data, or unnecessary PII.

### Key cross-cutting requirements

- TLS in transit, encryption at rest, managed secret storage, least privilege, secure backups, and tested restore procedures.
- Tenant/branch isolation, rate limits, input validation, CSRF protections for browser sessions, and documented data-retention/deletion rules.
- Payment-provider compliance boundaries: hosted checkout/tokenization where possible; do not handle raw card data unless separately assessed and certified.
- Operational targets (availability, recovery point/time, retention, and response times) must be agreed before sizing infrastructure.

## 5. LLD — Low-Level Design

### Data model (relational baseline)

Use UUID primary keys for internal entities, `numeric(19,4)` or a currency-aware exact decimal representation for monetary values (never float), UTC timestamps, and explicit currency codes. Use database foreign keys and check constraints in addition to application validation.

| Table | Important fields and constraints |
|---|---|
| `companies` | `id`, `name`, `default_currency`, `timezone`, `settings` |
| `branches` | `id`, `company_id`, `code`, `name`, `timezone`, `active`; unique `(company_id, code)` |
| `users` | `id`, identity-provider subject, `active` |
| `user_branch_roles` | `user_id`, `branch_id`, `role_id`; unique `(user_id, branch_id, role_id)` |
| `roles`, `permissions` | Named roles and permission grants; include a controlled head-office scope |
| `customers` | `id`, `company_id`, contact details, consent/preferences; minimize PII |
| `sales` | `id`, `company_id`, `branch_id`, `customer_id` nullable, `status`, `currency`, `created_by`, timestamps, `idempotency_key`; unique scoped idempotency key |
| `sale_lines` | `id`, `sale_id`, product/SKU snapshot, description snapshot, quantity, unit price, discount, tax snapshot, line total |
| `invoices` | `id`, `company_id`, `branch_id`, `sale_id`, `number`, `currency`, subtotal, discount, tax, total, status, issue/void timestamps; unique `(branch_id, number)` (adjust to legal numbering scope) |
| `invoice_lines` | Invoice-time snapshots of description, quantity, price, discounts, tax codes/rates/amounts, and totals |
| `payment_attempts` | `id`, `company_id`, `branch_id`, `currency`, amount, method, provider, provider reference, status, initiated/settled timestamps; unique provider transaction reference where available |
| `payment_allocations` | `payment_id`, `invoice_id`, amount; positive amounts, currency must match, enforce aggregate limits transactionally |
| `refunds` | `id`, `payment_id`, amount, reason, status, provider reference, requested/approved/completed by and timestamps |
| `webhook_inbox` | provider, event ID, payload hash/minimized payload, received/processed timestamps, outcome; unique `(provider, event_id)` |
| `outbox_events` | event ID, aggregate ID, event type, version, payload, created/published timestamps; worker retries safely |
| `notification_deliveries` | event ID, channel, destination reference, template/version, status, attempts, last error, provider reference |
| `audit_log` | actor, company/branch, action, entity type/ID, timestamp, request/correlation ID, redacted before/after summary; append-only |

For high-volume tables, index `(company_id, branch_id, created_at)`, invoice lookup by `(branch_id, number)`, and payment lookups by provider reference/status. Add retention and partitioning only when measured volume warrants it. Reports must always apply authorization scope, even when backed by cached or pre-aggregated data.

### Transaction and concurrency behavior

**Confirm sale:** In one database transaction: validate branch permission; claim idempotency key; validate/price lines; optionally reserve inventory; allocate invoice number; insert sale, line snapshots, invoice, and outbox event; commit. On any failure, roll back all writes. Return the existing result when the same idempotency key is retried.

**Provider payment:** Create a payment attempt before redirect/charge. On signed callback, insert the provider event into `webhook_inbox` with a unique event key; if it already exists, return success without reprocessing. Lock the payment attempt/invoice rows (or use equivalent serializable/optimistic concurrency controls), validate provider reference, amount, and currency, then mark success and create allocations atomically. A separate reconciliation job identifies provider transactions with no matching successful attempt.

**Manual payment:** Require a permission specific to the payment method. Record actor, source/reference, amount, currency, branch, and timestamp. For bank transfer, allow `pending_verification` until a permitted user verifies evidence; do not count unverified transfers as collected.

**Refund:** Check remaining refundable amount under a row lock; record an approval where policy requires it; call provider idempotently; update refund state only from a verified provider result. Keep the original payment and allocation intact and create linked refund/reversal records.

### API outline

All endpoints are authenticated, versioned (for example `/api/v1`), company/branch scoped, and return correlation IDs. Mutating requests accept an idempotency key where retries could duplicate a financial action.

| Method and path | Purpose |
|---|---|
| `GET /branches` | List branches the caller may access |
| `POST /sales` | Create draft sale/quote |
| `POST /sales/{id}/confirm` | Validate and confirm; issue invoice |
| `GET /sales/{id}` | View sale, invoice, payment, and fulfilment summaries |
| `POST /invoices/{id}/payment-attempts` | Start provider checkout or record configured payment intent |
| `POST /invoices/{id}/manual-payments` | Record cash/bank/manual receipt subject to permissions |
| `POST /payments/{id}/refunds` | Request refund with reason and idempotency key |
| `POST /webhooks/{provider}` | Receive signed provider events; acknowledge only after durable inbox write |
| `GET /reports/sales` | Scoped, filterable sales/payment report |
| `GET /reports/reconciliation` | Compare recorded collections with provider/bank settlements |

Use pagination and bounded date ranges for list/report endpoints. Do not accept client-supplied branch scope as authoritative; intersect requested filters with the caller's permissions.

### Notification event contract

Publish versioned domain events such as `sale.confirmed`, `invoice.issued`, `payment.succeeded`, `payment.failed`, `payment.refund_succeeded`, and `fulfilment.updated`. Include event ID, schema version, company/branch IDs, aggregate ID, occurrence time, and only the data required by consumers. Do not include secrets or full card/bank details.

Workers consume each event idempotently, resolve recipient preferences/consent, render a versioned template, and record each channel delivery. Retry transient provider errors with bounded exponential backoff; route exhausted attempts to a dead-letter queue and expose them for operations. Avoid duplicate customer messages by deduplicating on event, recipient, and channel. In-app notification records can be authoritative; email/SMS delivery is best-effort and must not change payment state.

## 6. Roles, controls, and reporting

Suggested roles: **Sales Clerk** (create/confirm within assigned branch, record allowed tenders), **Branch Manager** (approve discounts/refunds and view branch reports), **Finance** (verify bank receipts, reconcile settlements, issue approved credits), **Head Office** (cross-branch reports/configuration), and **System Administrator** (identity/configuration, not automatically financial approval). Separate request and approval for high-risk actions where staffing permits.

Core dashboards should distinguish:

- Gross sales, discounts, tax, net sales, voids, and refunds.
- Collected by tender and settlement status, outstanding invoice balance, and aging.
- Sales by branch, user, product/service, and date range.
- Provider/bank reconciliation mismatches and failed/pending payment attempts.
- Fulfilment status only when the connected inventory/fulfilment data is authoritative.

Define reporting timezone, revenue recognition date, refund treatment, and whether figures are tax-inclusive before implementation. Do not label order value as cash collected.

## 7. Verification plan — “triple-check” gates

No design can be certified “no flaw” by inspection alone. Before release, require at least these independent gates:

1. **Business/accounting review:** Approve state transitions, discount/void/refund approvals, tax and invoice numbering, split tender, cash drawer/bank verification, and reporting definitions.
2. **Engineering review:** Review authorization on every branch-scoped operation, transaction boundaries, idempotency, concurrent payment/refund behavior, audit coverage, and failure recovery.
3. **Automated and operational verification:** Test duplicates/reordered webhooks, provider timeouts, partial payments, overpayment attempts, partial/full refunds, concurrent confirmations, branch isolation, notification retries, and settlement mismatches. Test backup restoration, monitoring alerts, and a production-like payment-provider sandbox before launch.

Release blockers include any duplicate collection/allocation on retry, cross-branch data exposure, mismatch between invoice totals and line snapshots, a pending/failed payment shown as collected, refund above the refundable balance, or financial correction without a traceable audit link.

## 8. Decisions to confirm before implementation

1. Country/jurisdiction, tax regime, invoice/credit-note legal requirements, and branch numbering rules.
2. Sale model: retail POS, B2B orders, field sales, or a combination; whether quotes, returns, inventory, delivery, and offline operation are required.
3. Payment methods/providers, currencies, settlement sources, and whether bank transfers require manual verification.
4. Roles, approval thresholds, who can view cross-branch customer data, and audit/retention obligations.
5. Expected branches/users/transactions, hosting preference, availability target, recovery objectives, and required reports.
6. Customer notification channels, languages, consent rules, and message ownership/cost.

Once these decisions are confirmed, turn this design into an implementation backlog and testable acceptance criteria. Until then, the document is a sound starting architecture, not a finalized jurisdiction-specific specification.
