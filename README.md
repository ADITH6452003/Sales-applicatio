# Branchline Sales Desk

A multi-branch sales tracking application with a browser frontend, a Spring Boot core API, a FastAPI navigation assistant, and MySQL.

## Technology and structure

| Area | Technology | Responsibility |
|---|---|---|
| Frontend | HTML, CSS, browser JavaScript | Dashboard, branch comparison, sales register, payments, notifications, and navigation UI. Spring Boot serves `public/` at the site root. |
| Core API | Java 21, Spring Boot 3.5, Spring JDBC | Authentication, branch permissions, financial transactions, reports, audit logging, health, and Swagger UI. |
| Assistant API | Python 3.12, FastAPI, HTTPX | Navigation-only local guidance or optional Gemini routing. The service has no database access and is not published to the host. |
| Data | MySQL 8.4 / InnoDB | Branches, users, products, sales, sale snapshots, payments, refunds, notifications, and audit history. |
| Authentication | JWT + BCrypt | The Spring API signs an expiring JWT and stores it in the `HttpOnly`, `SameSite=Strict` `branchline_session` cookie. |
| Local infrastructure | Docker Compose | Runs MySQL, Spring Boot, and the internal assistant with health dependencies and persistent MySQL storage. |

### Source layout

- `public/` — static browser application.
- `backend/src/main/java/com/branchline/sales/` — Spring API controller, JWT filter/service, database seeding, assistant client, error handling, and OpenAPI configuration.
- `backend/src/main/resources/application.yml` — environment-driven Spring, database, JWT, assistant, and Swagger configuration.
- `backend/schema.sql` — MySQL schema, sample branches, and product catalogue.
- `assistant/main.py` — internal FastAPI endpoints and optional Gemini adapter.
- `docker-compose.yml` — local MySQL, API, and assistant services.
- `sales-tracking-workflow.md` — application HLD/LLD and business workflow.

## Request and transaction flow

1. The browser loads from Spring Boot and calls `/api/...` on the same origin. Sign-in validates the BCrypt password and sets the JWT cookie.
2. The Spring filter validates the JWT and restricts data and writes to the user's authorized branches. Financial writes use parameterized SQL and database transactions; idempotency keys protect sale/payment/refund creation.
3. Spring writes financial records, audit events, and in-app notifications together. Bank transfers and card entries stay pending until confirmed; the application does not process a real card payment.
4. For navigation, Spring sends only the user's question to FastAPI over the internal Compose network. FastAPI has no business-data access. Gemini is optional and receives the question only when configured; without a key, a local route matcher is used. It can suggest only an allowlisted screen and does not perform actions.

## Run with Docker Compose

Requirements: Docker Engine and Docker Compose.

```sh
cp .env.example .env
# Set unique local JWT_SECRET and ASSISTANT_SERVICE_TOKEN values in .env.
docker compose up --build -d
```

Open [http://localhost:3000](http://localhost:3000). The default first-run demo sign-in is `admin@demo.local` / `demo12345`. The demo user and sample invoices are inserted only if the database is empty for those records. Existing MySQL data is preserved in the `sales_mysql_data` volume.

```sh
docker compose logs -f api assistant
docker compose down
```

`docker compose down` keeps the database volume. Do not remove that volume unless you intentionally want to erase local data. The API and MySQL host ports bind to loopback; FastAPI is internal-only.

## Run services separately

Run MySQL with `docker compose up -d mysql`. Start the assistant in a Python environment with `pip install -r assistant/requirements.txt`, then run:

```sh
ASSISTANT_SERVICE_TOKEN=local-assistant-service-token uvicorn assistant.main:app --host 127.0.0.1 --port 8000
```

In another terminal, with Java 21 and Maven installed:

```sh
mvn -f backend/pom.xml spring-boot:run
```

The browser frontend is served by Spring Boot at `http://localhost:3000`; no separate frontend dev server or npm build is required. To run Spring directly against the Compose MySQL container, use the default local database settings in `.env.example`.

## API documentation

With the API running, open [Swagger UI](http://localhost:3000/api-docs). The generated OpenAPI document is at [http://localhost:3000/api-docs/openapi.json](http://localhost:3000/api-docs/openapi.json). Authenticated operations use the HttpOnly cookie; sign in through the application or `POST /api/auth/login` first.

Key endpoints:

- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `GET /api/health`, `/api/dashboard`, `/api/branches`, `/api/products`
- `GET|POST /api/sales`, `GET /api/sales/{id}`
- `GET /api/payments`, `POST /api/sales/{id}/payments`
- `POST /api/payments/{id}/refunds`, `POST /api/refunds/{id}/review`, `POST /api/refunds/{id}/complete`
- `POST /api/payments/{id}/verify-bank-transfer`
- `GET /api/notifications`, `PATCH /api/notifications/{id}/read`
- `GET /api/reports/sales`
- `GET /api/assistant/status`, `POST /api/assistant/navigation`

## Gemini navigation assistant

Set these values in the ignored local `.env`, then recreate the assistant container:

```env
GEMINI_API_KEY=your-key
GEMINI_MODEL=gemini-2.5-flash
```

```sh
docker compose up --build -d assistant api
```

Never put the key in frontend code or commit it. The assistant sends navigation questions to Gemini when enabled; do not enter customer or payment details into the navigation assistant. With no key, local navigation guidance remains available.

## Configuration and checks

Use `.env.example` as the local configuration template. Before sharing/deploying, set unique strong values for `JWT_SECRET`, `ASSISTANT_SERVICE_TOKEN`, database credentials, and the demo password. Use TLS and `COOKIE_SECURE=true` behind HTTPS. The default credentials and local Compose configuration are for development only.

Run the backend build/tests with:

```sh
mvn -f backend/pom.xml test
python3 -m unittest discover -s assistant -p 'test_*.py'
```

Payments are recorded for operational tracking only. Live card processing, provider webhooks, email/SMS/push delivery, tax rules, jurisdiction-compliant invoice numbering, and inventory are not enabled. Review those requirements and run production security, accounting, backup, and recovery checks before deployment.
