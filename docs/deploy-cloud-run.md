# Deploying to Google Cloud Run

The API is a stateless container, so it fits Cloud Run well: it scales to zero, and
PostgreSQL lives in Cloud SQL. Secrets come from Secret Manager, never from the image.

```
GitHub Actions ──build──▶ Artifact Registry ──deploy──▶ Cloud Run ──unix socket──▶ Cloud SQL (Postgres 16)
                                                              ▲
                                               Secret Manager (DATABASE_URL, JWT_SECRET)
```

## One-time setup

```bash
PROJECT=my-project REGION=us-central1
gcloud config set project $PROJECT
gcloud services enable run.googleapis.com sqladmin.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com

# 1. Database
gcloud sql instances create medinventory-db --database-version=POSTGRES_16 \
  --region=$REGION --tier=db-f1-micro
gcloud sql databases create medinventory --instance=medinventory-db
gcloud sql users create api --instance=medinventory-db --password="$(openssl rand -base64 24)"

# 2. Secrets (Cloud Run connects to Cloud SQL through a unix socket)
INSTANCE=$PROJECT:$REGION:medinventory-db
printf 'postgres://api:<password>@/medinventory?host=/cloudsql/%s' "$INSTANCE" | \
  gcloud secrets create medinventory-database-url --data-file=-
openssl rand -base64 48 | gcloud secrets create medinventory-jwt-secret --data-file=-

# 3. Image registry
gcloud artifacts repositories create medinventory --repository-format=docker --location=$REGION
```

Grant the Cloud Run runtime service account `roles/cloudsql.client` and
`roles/secretmanager.secretAccessor`.

## Deploy from your machine

```bash
gcloud run deploy medinventory-api --source . --region=$REGION \
  --add-cloudsql-instances=$INSTANCE \
  --set-secrets=DATABASE_URL=medinventory-database-url:latest,JWT_SECRET=medinventory-jwt-secret:latest \
  --set-env-vars=MIGRATE_ON_START=true \
  --allow-unauthenticated
```

`MIGRATE_ON_START=true` applies pending migrations on boot. The migrator takes a Postgres
advisory lock, so several instances starting at once do not race.

## Deploy from GitHub Actions

`.github/workflows/deploy.yml` builds, pushes and deploys on demand (`workflow_dispatch`).
It authenticates with **Workload Identity Federation**, so no service-account JSON key is stored in GitHub.
Set these repository variables: `GCP_PROJECT_ID`, `GCP_REGION`, `GCP_WIF_PROVIDER`,
`GCP_DEPLOY_SA`, `CLOUDSQL_INSTANCE`.

## Production checklist

- `NODE_ENV=production` (set in the image) makes `DATABASE_URL` and `JWT_SECRET` mandatory at boot.
- Cloud Run sends `SIGTERM` before stopping an instance; the server drains requests and closes the pool.
- Logs are JSON (pino), so Cloud Logging indexes `req.id`, status and latency automatically.
- Every response carries `x-request-id`, which is also stored in the audit log, to trace a change end to end.
