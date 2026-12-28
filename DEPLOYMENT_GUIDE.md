# DEPLOYMENT GUIDE

**Project:** ProctorDesk — Full-Stack Proctored Quiz Platform  
**Date:** 2026-12-28  
**Branch:** `remediation/production-readiness`

---

## Table of Contents

1. Overview
2. Prerequisites
3. Configuration
4. Deployment Options
5. Database Setup
6. Security Checklist
7. Health Checks
8. Backup and Recovery
9. Rollback Procedures
10. Monitoring and Logging
11. Known Limitations

---

## Overview

ProctorDesk is a full-stack TypeScript application with:
- **Frontend:** React 19 + Vite + Tailwind CSS (served as static assets)
- **Backend:** Express 4 + `node:sqlite` (built-in SQLite)
- **Database:** SQLite (primary) or Supabase PostgreSQL (optional via `DB_DRIVER=supabase`)
- **Deployment:** Docker container or plain Node.js process

The application is designed for single-instance deployment. SQLite is file-based and does not support horizontal scaling.

---

## Prerequisites

| Requirement | Version |
|-------------|---------|
| Node.js | >= 22.18.0 |
| npm | Bundled with Node.js |
| Docker (optional) | Any recent version |
| Memory | 512 MB minimum (1 GB recommended) |
| Disk | 2 GB minimum (for database + backups) |

---

## Configuration

### Step 1: Create `.env` from `.env.example`

```bash
cp .env.example .env
```

### Step 2: Set Required Values

Edit `.env` and set at minimum:

| Variable | Required | Description |
|----------|----------|-------------|
| `ADMIN_PASSCODE` | YES | Administrator password (min 10 chars, not weak/placeholder) |
| `SUPABASE_URL` | Only if `DB_DRIVER=supabase` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Only if `DB_DRIVER=supabase` | Supabase service-role key (server-side only) |

**Important:** Never commit `.env` to version control. It is gitignored via `.env*` pattern.

### Step 3: Optional Values

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | 3000 | Server listen port |
| `HOST` | 0.0.0.0 | Server listen host |
| `DB_DRIVER` | sqlite | `sqlite` or `supabase` |
| `DB_PATH` | ./data/agentix.sqlite | SQLite database file path |
| `QUESTION_BANKS_DIR` | ./server/question-banks | Question bank JSON files directory |
| `BACKUP_ENABLED` | true (production) | Enable automatic backups |
| `BACKUP_INTERVAL_HOURS` | 6 | Automatic backup interval |
| `BACKUP_KEEP` | 28 | Number of backups to retain |
| `COOKIE_SECURE` | auto | `always` (HTTPS), `never` (HTTP), or `auto` |
| `COOKIE_SAMESITE` | Strict | `Strict`, `Lax`, or `None` |
| `TRUST_PROXY` | 1 | Number of reverse proxy hops |
| `LOG_LEVEL` | info | `debug`, `info`, `warn`, `error` |

---

## Deployment Options

### Option A: Docker (Recommended)

```bash
# Generate a strong admin passcode
export ADMIN_PASSCODE="$(node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))")"
echo "$ADMIN_PASSCODE"  # Save this securely

# Build and start
docker compose up -d --build
```

The Dockerfile:
- Build stage: compiles frontend with Vite
- Runtime stage: serves built assets + Express backend
- Health check: `GET /api/ready` every 30 seconds
- Volume: `/app/data` for database, question banks, and backups

### Option B: Plain Node.js

```bash
# Install dependencies
npm ci

# Build frontend
npm run build

# Start production server
ADMIN_PASSCODE='your-strong-passcode' npm start
```

The `start` script sets `NODE_ENV=production` and runs `node server.ts`.

**Recommended:** Use a process manager (systemd, pm2) that restarts on exit. The server handles `SIGTERM` gracefully.

---

## Database Setup

### SQLite (Default)

The SQLite database is created automatically on first boot at `DB_PATH` (default: `./data/agentix.sqlite`).

**Persistent storage:** The `data/` directory must be persisted across restarts. In Docker, this is the `/app/data` volume.

**Migrations:** The `initSchema()` method in `server/db.ts` creates all tables automatically on startup. No manual migration steps are required for SQLite.

### Supabase PostgreSQL (Optional)

Set `DB_DRIVER=supabase` and provide `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.

**Important:** The Supabase driver has NOT been independently tested in this environment. The `initSchema()` method is a no-op for Supabase — migrations must be applied externally via the Supabase SQL editor using the files in `migrations/`.

**RLS Policies:** Migration `016_indexes_rls.sql` enables Row Level Security with deny-all policies. The backend uses the service-role key which bypasses RLS. Authorization is enforced in backend business logic via `requireAdmin()`/`requireStudent()` middleware.

---

## Security Checklist

Before production deployment, verify:

- [ ] `ADMIN_PASSCODE` is set to a strong, unique value (min 10 chars)
- [ ] `COOKIE_SECURE=always` (when behind HTTPS termination)
- [ ] `COOKIE_SAMESITE=Strict`
- [ ] `.env` is NOT committed to git
- [ ] Supabase service-role key is rotated (treat previously exposed key as compromised)
- [ ] HTTPS is terminated at reverse proxy (Caddy, nginx, Cloudflare, etc.)
- [ ] `TRUST_PROXY` is set correctly for your proxy topology
- [ ] Reverse proxy forwards `X-Forwarded-For` and `X-Forwarded-Proto`
- [ ] Database backups are configured and tested
- [ ] Offsite backup copy is maintained

---

## Health Checks

| Endpoint | Purpose | Expected Response |
|----------|---------|-------------------|
| `GET /api/health` | Liveness probe | `{"ok": true}` — HTTP 200 |
| `GET /api/ready` | Readiness probe (database + question banks) | `{"ready": true}` — HTTP 200 |

**Docker health check:** Configured in `docker-compose.yml` and `Dockerfile` to call `GET /api/ready`.

---

## Backup and Recovery

### Automatic Backups

When `BACKUP_ENABLED=true` (default in production):
- First backup 15 seconds after boot
- Subsequent backups every `BACKUP_INTERVAL_HOURS` (default: 6 hours)
- Retains `BACKUP_KEEP` backups (default: 28)
- Each backup contains: `agentix.sqlite` + `question-banks/*.json`

### Manual Backup

```bash
npm run backup
```

### Restore Procedure

1. Stop the application
2. Copy `agentix.sqlite` from backup over `DB_PATH`
3. Delete any `*-wal`/`*-shm` files next to the database
4. Copy question bank JSON files back to `QUESTION_BANKS_DIR`
5. Start the application

**Important:** Copy backups off the machine — they live next to the data they protect.

---

## Rollback Procedures

### Application Rollback

1. Stop the current container/process
2. Deploy the previous Docker image or code version
3. The database schema is backward-compatible (migrations are additive)
4. Start the previous version
5. Verify with `GET /api/health` and `GET /api/ready`

### Database Rollback

1. Stop the application
2. Restore `agentix.sqlite` from the desired backup
3. Delete `*-wal`/`*-shm` files
4. Start the application

**Note:** There is no automated rollback script. Manual procedure above must be followed.

---

## Monitoring and Logging

### Logging

- Format: JSON lines in production, plain text in development
- Level: Controlled by `LOG_LEVEL` (default: `info`)
- Output: stdout/stderr
- Contents: Request IDs, timing, errors, audit events
- Sensitive data: Never logged (PINs, receipt numbers, passwords excluded)

### Event Loop Monitoring

The server monitors event loop delay and logs warnings when:
- Max delay > 1000ms, or
- p99 delay > 250ms

This is the earliest sign of overload.

### No External Error Tracking

No Sentry, Rollbar, or similar error tracking service is integrated. Errors are logged to stderr.

---

## Known Limitations

| Limitation | Description | Mitigation |
|------------|-------------|------------|
| Single instance only | SQLite + in-memory rate limiting cannot scale horizontally | Vertical scaling; documented load figures (300-1000 participants) |
| No API versioning | All endpoints under `/api/` without version prefix | Coordinated frontend/backend deployment |
| No CORS configuration | Same-origin only | Deploy behind same-origin proxy |
| No frontend component tests | React component testing not implemented | Manual QA + E2E testing required |
| No Playwright E2E tests | Browser automation referenced but not implemented | Manual QA required |
| No load testing | Documented results not independently verified | Execute k6 load tests before production |
| Supabase driver untested | `DB_DRIVER=supabase` path not independently tested | Use SQLite driver for production until tested |
| Receipt numbers plain text | Stored in plain text for admin lookup | Add per-participant PIN for sensitive exams |
| Google Fonts external | Fonts load from Google Fonts | UI falls back to system fonts if blocked |

---

## Reverse Proxy Configuration (nginx example)

```nginx
server {
    listen 443 ssl;
    server_name proctordesk.example.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
    }
}
```

Set `TRUST_PROXY=1` and `COOKIE_SECURE=always` in `.env`.

---

## CI/CD Pipeline

A minimal CI workflow exists at `.github/workflows/ci.yml`. It should be expanded to include:
1. `npm run lint` (TypeScript type check)
2. `npm run build` (production frontend build)
3. `npm test` (all test suites)
4. `npm run bank:check` (question bank validation)
5. Docker build test

---

## Support

For production deployment issues:
1. Check `GET /api/health` and `GET /api/ready`
2. Review server logs (JSON structured)
3. Verify `.env` configuration
4. Ensure `ADMIN_PASSCODE` is set and strong
5. Confirm database file is writable and persistent
