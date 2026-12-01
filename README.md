# MedInventory API

REST API for **medication inventory by lot**, built for the problems a health network actually has:
stock that expires, dispensing that must use the oldest lot first, and an audit trail that
answers *who changed what, and when*.

**Stack:** Node.js 22 · Express 5 · PostgreSQL 16 · JWT · Zod · Vitest + Supertest · Docker · GitHub Actions · Google Cloud Run

## What it does

| Area | Behavior |
| --- | --- |
| **Lots & expiry** | Stock lives in lots (`lot_number`, `expiry_date`, `quantity`) per facility. Already-expired lots cannot be received; a known lot number with a different expiry is rejected. |
| **FEFO dispensing** | `POST /dispensations` takes from the non-expired lots that expire first, splitting across lots, all or nothing. Lots are locked with `SELECT … FOR UPDATE`, so concurrent requests cannot oversell. |
| **Ledger** | Every change is a signed `stock_movement` (receive, dispense, adjust, dispose). Each lot's history is one call away. |
| **Audit trail** | Every write stores user, action, entity, before/after snapshots, request id and IP, **in the same transaction** as the change. A Postgres trigger makes the table append-only. |
| **Roles** | `admin` (catalog, users, stock) · `pharmacist` (stock movements) · `auditor` (read-only + audit log). Deactivated users lose access immediately, even with a valid token. |
| **Controlled drugs** | Medications flagged `controlled` cannot be dispensed without a `prescriptionRef`. |
| **Reports** | Expiring lots with severity (expired / ≤30 days / warning) and low stock per facility, counting only usable units. |
| **Errors** | One JSON shape everywhere: `{ error: { code, message, details, requestId } }`. Postgres constraint errors map to 409/422, never a 500. |

Interactive docs (Swagger UI) at **`/docs`**, raw spec at `/openapi.json`.


## Live demo in 10 minutes (free: Render + Neon)

1. Create a free PostgreSQL database on [Neon](https://neon.tech) and copy its connection string.
2. On [Render](https://render.com): **New > Blueprint**, pick this repository, paste the Neon string as `DATABASE_URL`, and deploy.
3. On first boot the API runs the migrations and loads demo data (`SEED_ON_START=true`). Open `https://<your-service>.onrender.com/docs`, call `POST /api/v1/auth/login` with `admin@demo.local` / `admin-demo-123`, then **Authorize** with the token.

The free Render plan sleeps after 15 minutes idle, so the first request after that takes about a minute. For Google Cloud, see [docs/deploy-cloud-run.md](docs/deploy-cloud-run.md).

## Run it

```bash
docker compose up --build        # API on :8080 + Postgres, migrations applied on boot
docker compose exec api node src/db/seed.js   # demo data
```

Or without Docker (needs a local Postgres):

```bash
cp .env.example .env && npm install
npm run migrate && npm run seed && npm run dev
```

Demo users (seed): `admin@demo.local / admin-demo-123`, `pharma@demo.local / pharma-demo-123`, `audit@demo.local / audit-demo-123`.

```bash
TOKEN=$(curl -s localhost:8080/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"pharma@demo.local","password":"pharma-demo-123"}' | jq -r .token)

curl -s localhost:8080/api/v1/dispensations -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"facilityId":1,"medicationId":1,"quantity":150}'
```

## Tests

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/medinv_test npm test
```

32 integration tests run against a real PostgreSQL (no mocks): auth and roles, validation,
FEFO allocation, all-or-nothing rollback, **concurrent dispensing without overselling**,
audit entries (and their absence when an operation fails), append-only enforcement, and reports.
CI runs lint + tests on every push and PR, then builds the Docker image and smoke-tests it.

## Project layout

```
migrations/          SQL migrations (schema, constraints, append-only trigger)
src/app.js           Express app: logging, security headers, routes, error handling
src/routes/          HTTP layer: validation + authorization per endpoint
src/services/        Inventory rules (receive, FEFO dispense, adjust, dispose) in transactions
src/middleware/      JWT auth, role checks, Zod validation, error mapping
tests/               Vitest + Supertest integration tests
docs/                Cloud Run deployment guide
```

## Deploy

See [docs/deploy-cloud-run.md](docs/deploy-cloud-run.md): Cloud Run + Cloud SQL + Secret Manager,
with a manual GitHub Actions workflow that authenticates through Workload Identity Federation.

## How it was built

Designed and built with **Claude Code** as a pair programmer: I defined the domain rules
(lots, FEFO, traceability) from my experience coordinating medication reporting for a state
health network, then iterated on schema, tests and edge cases with the agent.
