# ProctorDesk

Fullscreen proctored quiz platform: participants sign in with a Participant ID and receipt number, take a timed exam in a locked-down fullscreen window, and administrators run everything (participants, quiz channels, live monitoring, results, audit trail) from a dashboard. All grading, timing and proctoring decisions are made **on the server**; the browser is never trusted.

**Stack:** React 19 + Vite + Tailwind (frontend) · Express 4 + SQLite (`node:sqlite`) (backend) · TypeScript throughout.

---

## Quick start

Requires **Node.js ≥ 22.18**.

```bash
npm install
cp .env.example .env          # set ADMIN_PASSCODE
npm run dev                   # http://localhost:3000 (Vite dev server + API)
```

In development you may leave `ADMIN_PASSCODE` empty; the first visit to `/admin` shows a one-time password setup screen. **In production the passcode is mandatory** (see below).

## Deploying to production

### Option A — Docker (recommended)

```bash
export ADMIN_PASSCODE="$(node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))")"
echo "$ADMIN_PASSCODE"        # save this somewhere safe
docker compose up -d --build
```

Everything persistent (database, question banks, backups) lives on the single `proctordesk-data` volume mounted at `/app/data`. Put a TLS-terminating reverse proxy (Caddy, nginx, Cloudflare, your PaaS) in front.

### Option B — plain Node

```bash
npm ci
npm run build
ADMIN_PASSCODE='...' npm start          # NODE_ENV=production is set by the script
```

Run it under a process manager (systemd, pm2) that restarts on exit. The server handles `SIGTERM` gracefully (finishes in-flight requests, flushes the SQLite WAL).

### Reverse proxy checklist

- Terminate **HTTPS** at the proxy and forward `X-Forwarded-For` / `X-Forwarded-Proto`. The app then sets `Secure` cookies and HSTS automatically.
- Keep `TRUST_PROXY=1` (one proxy hop). Use `0` only if the app is exposed directly. A wrong value makes client IPs spoofable or wrong.
- Health checks: `GET /api/health` (liveness) and `GET /api/ready` (database + question banks readable).
- **Run exactly one instance.** State is SQLite on local disk and rate limiting is in-process.
- Plain-HTTP exam lab with no TLS? Set `COOKIE_SECURE=never` (and accept that traffic is unencrypted).

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `ADMIN_PASSCODE` | – | **Required in production.** ≥ 10 chars; weak/placeholder values are rejected at boot. |
| `ADMIN_LOGIN_ID` | `ADMIN` | Participant-ID value on the main login form that routes to admin sign-in (also reserved from participants). |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | |
| `TRUST_PROXY` | `1` | Reverse-proxy hops. `0` = none. |
| `DB_PATH` | `./data/agentix.sqlite` | |
| `QUESTION_BANKS_DIR` | `./server/question-banks` | Answer keys live here, never in the DB. Docker sets `/app/data/question-banks`. |
| `BACKUP_ENABLED` / `BACKUP_INTERVAL_HOURS` / `BACKUP_KEEP` / `BACKUP_DIR` | `true` in prod / `6` / `28` / `<db dir>/backups` | |
| `COOKIE_SECURE` | `auto` | `auto` \| `always` \| `never` |
| `COOKIE_SAMESITE` | `Strict` | `Strict` \| `Lax` \| `None` (iframe embedding only) |
| `ALLOW_EMBEDDING` | `false` | Allows framing; otherwise `X-Frame-Options: DENY` + CSP `frame-ancestors 'none'`. |
| `SEED_BUNDLED_BANKS` | `true` in production | On boot, copy the question banks shipped with the app (e.g. the 1,000-question championship bank) into `QUESTION_BANKS_DIR` if missing. Never overwrites existing files. |
| `TRASH_RETENTION_DAYS` | `30` | How long deleted items stay restorable before being purged. |
| `LOG_LEVEL` | `info` | `debug` also logs every request. Logs are JSON lines in production. |

## Running an exam

1. **Sign in** at `/admin` with the admin passcode.
2. **Participants → Import**: upload the Excel/CSV list (download the template from the same screen). Each participant signs in with *Participant ID + Receipt Number* (plus an optional PIN).
3. **Quizzes → Create Quiz Channel**: for the championship paper click **Apply 30-question format** (see below), or build any other configuration by hand. Add your own questions in the editor or as JSON files (`server/question-banks/README.md`). Set proctoring rules, schedule (IST) and eligibility.
4. **Start** the channel. Configuration locks and the question bank is versioned. Participants see it on their portal and start after acknowledging the instructions.
5. **Monitor** live attempts, violations and session locks; force-submit, release a stuck session, or authorize a re-attempt (all audited). The Submissions tab searches, filters and pages on the server, so it stays fast with very large events.
6. **Results & leaderboard** are admin-only. Publish marks and/or correct answers to participants per channel when you choose.
7. **Deleted something by mistake?** Quizzes, participants and reset attempts go to the **Trash** tab, not oblivion. Restore brings back the item together with everything removed with it (a quiz with all of its attempts, a participant with theirs) until the retention period ends. Restores that would conflict (the Participant ID was re-used, or the participant has since started a newer attempt) are refused with an explanation.

## Question bank and the championship paper

The app ships with **`server/question-banks/agentix_ai_bank.json`: 1,000 multiple-choice questions** on AI and data science, held locally in JSON and served from server memory, so loading questions never touches an external database.

| Difficulty | In the bank | Drawn per participant | Marks each |
| --- | --- | --- | --- |
| Basic | 300 | 10 | 1 |
| Intermediate | 350 | 10 | 2 |
| Hard | 200 | 5 | 3 |
| Very hard | 150 | 5 | 4 |

Topics: AI foundations (100), Python/NumPy/pandas (110), mathematics and statistics (120), classical machine learning (150), deep learning (130), NLP/LLMs/generative AI (150), computer vision and reinforcement learning (90), data engineering/SQL/MLOps (110), AI world and history (40).

**Setting it up:** in *Quizzes → Create Quiz Channel*, click **Apply 30-question format**. It selects difficulty-balanced retrieval (10/10/5/5) and difficulty-weighted marking (1/2/3/4). Then set the schedule and start the channel.

**How it works**

- **Auto selection.** When a participant starts, the server draws 10 basic, 10 intermediate, 5 hard and 5 very hard questions at random (cryptographic shuffle), with no repeats within a paper. Option order is shuffled per participant. Tests confirm papers differ between participants and every question is drawn equally often.
- **Fair comparison.** Because every paper has the same mix, every participant's maximum is the same (10x1 + 10x2 + 5x3 + 5x4 = **65**), so scores are directly comparable.
- **Guard rails.** The channel cannot be started if any tier has too few questions ("Insufficient Very Hard questions…"), and a participant is never given a short paper even if a bank file is edited after the start.
- **Auto evaluation.** Answers are graded on the server when the participant submits, the time runs out or the global deadline passes. Optional negative marking per tier.
- **Winner and runners-up.** The *Leaderboard* tab shows a podium (**Winner, 1st runner-up, 2nd runner-up**) and the full ranking with a per-difficulty breakdown (for example `B 10/10 · I 9/10 · H 4/5 · V 3/5`). Ranking order: higher score, then **faster time**, then fewer violations, then earlier submission. Each row says what separated it from the one above, ties on score are marked, and podium entries with proctoring violations are flagged for review before you announce. **Export results (CSV)** downloads the complete final standings.

**Editing or extending the questions.** Questions are authored in `content/questions/*.txt`, one per line (`B|question|correct answer|wrong 1|wrong 2|wrong 3`, tiers `B`/`I`/`H`/`V`; the correct answer is written first and option positions are shuffled by the builder). Then:

```bash
npm run bank         # validates and regenerates server/question-banks/agentix_ai_bank.json
npm run bank:check   # validation only (also enforced by the test suite)
```

The validator checks exact tier counts, duplicate questions and options, four options per question, an even spread of correct positions (A to D), and how often the correct answer is also the longest option. IDs come from line order, so **only append** questions; never reorder or delete lines once an exam has run.

> **Have a subject expert review the questions before the event.** They were written to be unambiguous and accurate and the arithmetic items are machine-verified, but difficulty tiers are judgement calls and a person who knows the syllabus should sanity-check wording and levels. The bank contains answer keys: keep the repository private.

## Backups & restore

Automatic snapshots (default every 6 h, plus one shortly after boot) go to `BACKUP_DIR`. Each is a folder:

```
backup-<timestamp>/agentix.sqlite        consistent copy of the database
backup-<timestamp>/question-banks/*.json the answer keys (not stored in the DB!)
```

Manual backup at any time, even while serving traffic: `npm run backup` (Docker: `docker compose exec proctordesk node scripts/backup.ts`).

**Restore:** stop the app → copy `agentix.sqlite` over `DB_PATH` (delete any `*-wal`/`*-shm` next to it) → copy the JSON files back into `QUESTION_BANKS_DIR` → start the app. Also copy backups **off the machine**; they live next to the data they protect.

## Security model

- **Server-authoritative exam:** the server picks and shuffles questions, grades, and enforces deadlines (a 10 s background sweep auto-submits expired attempts even if the browser is gone). Answer keys and explanations are never sent while an exam is running; they are only revealed if the admin publishes them.
- **Auth:** HttpOnly, `SameSite=Strict`, `Secure`-over-HTTPS session cookies; tokens are stored hashed. CSRF defence via required custom header / same-origin check. 12-hour sliding sessions; changing the admin password revokes all admin sessions.
- **Brute-force protection:** failures-only throttling per participant ID + address, a wider per-address ceiling (a whole classroom behind one campus IP can sign in simultaneously), and strict admin limits. Authenticated traffic is throttled **per session**, never per IP.
- **One device per participant:** concurrent sessions on a live attempt are refused; admins can release a lock.
- **Hardening:** CSP, HSTS (over HTTPS), `X-Frame-Options`, `Permissions-Policy`, no `X-Powered-By`, request IDs, JSON-only errors without stack traces, 100 KB body cap for anonymous routes (large uploads require admin auth first), server/source/DB paths blocked from HTTP.
- **Audit trail:** admin sign-ins (and failures), password changes, participant and quiz create/update/delete, trash restores and purges, imports, deadline extensions, forced submits, session releases and re-attempt authorizations. PINs and receipt numbers are never written to logs.
- **Production refuses to boot** without a strong `ADMIN_PASSCODE`.

## HTTP API (summary)

| Area | Endpoints |
| --- | --- |
| Public | `GET /api/health`, `GET /api/ready`, `GET /api/public/quizzes` |
| Auth | `POST /api/auth/login`, `/api/auth/student/login`, `/api/auth/admin/login`, `/api/auth/logout`, `GET /api/auth/me`, `GET /api/auth/admin-status` |
| Participant | `GET /api/student/quizzes`, `POST /api/student/quizzes/:id/start`, `GET /api/student/attempts/:id`, `POST …/heartbeat`, `PUT …/answer`, `DELETE …/answer/:qid`, `POST …/violation`, `POST …/submit` |
| Admin | `/api/admin/overview`, `/quizzes` (CRUD, `start`, `extend-deadline`, `duplicate`, `leaderboard`), `/students` (CRUD, import, templates, `release-session`, `authorize-retake`), `/attempts` (list, `force-submit`, `release-session`, delete), `/audit-logs`, `/trash` (list, `POST …/restore`, `DELETE` to purge), `/settings/password` |

All mutating cookie-authenticated requests must send `X-Requested-With: AgentixQuiz` (the bundled frontend does).

## Performance

Measured with `scripts/loadtest.ts` against a production build on a deliberately modest machine (**1 shared vCPU, 4 GB RAM**, with the load generator on the *same* core). Every participant signs in at the same instant (the worst case), takes the **real 30-question championship paper** from the 1,000-question bank, sends heartbeats and submits, while an admin keeps the dashboards and leaderboard open. Afterwards the test checks that **every one of the weighted grades is correct**.

| Participants | Errors | Wrong grades | Last participant signed in | Answer save (p50 / p95) | Leaderboard refresh | Server memory |
| --- | --- | --- | --- | --- | --- | --- |
| 300 | 0 | 0 | ~2.4 s | 1 ms / 12 ms | ~60 ms | ~185 MB |
| 1,000 | 0 | 0 | ~10 s | 2 ms / 94 ms | ~180 ms | ~205 MB |

Real exams are far gentler than the test (answers arrive over tens of minutes, not seconds) and your hardware is likely faster, but **run the load test against your own server before an important event**. It takes a couple of minutes:

```bash
# on a throw-away instance (it creates participants and a quiz)
ADMIN_PASSCODE=... node scripts/loadtest.ts --base http://localhost:3000 \
    --championship --students 500 --think-ms 2000 --admin-poll-ms 5000
```

The leaderboard is computed once per change and cached, and the live screens only receive the top 100 rows, so several open admin screens do not slow the exam down. The server logs a warning (`event loop lag`) whenever it falls behind, which is the earliest sign of overload.

## Development

```bash
npm run lint      # tsc --noEmit
npm run build     # production frontend bundle into dist/
npm test          # boots the real server (and a production-mode server) and drives it over HTTP, including a full
                  # championship exam on the real 1,000-question bank
npm run verify    # all of the above, in that order
```

Tests run against throw-away databases and never touch `./data`. A real-browser smoke test (Chromium via Playwright) plays a full 30-question championship paper as a participant, then drives the admin screens (podium, results export, quiz editor preset, submissions, trash) of a **production-mode** server and fails on any Content-Security-Policy violation, page error or failed request:

```bash
pip install playwright && playwright install chromium
ADMIN_PASSCODE=... PORT=3140 NODE_ENV=production node server.ts &     # needs `npm run build` first
BASE_URL=http://localhost:3140 ADMIN_PASSCODE=... python3 tests/e2e/browser_smoke.py
```

## Upgrading from earlier builds

Older databases carried a development `is_mock` flag. On first start, any rows flagged as mock (and their attempts) are deleted, the columns are dropped, and a `pre-mock-purge-*.sqlite` snapshot is written beside the database first. Fresh installs never create those columns, and the "Delete mock data" admin feature no longer exists.

## Known limitations

- **Single instance only** (SQLite + in-memory throttling). Scale vertically; see the load figures above.
- Receipt numbers are stored in plain text so admins can look them up. They act like a shared secret printed on a receipt, not a strong password; add a per-participant **PIN** for sensitive exams.
- Browser-side proctoring (tab switches, fullscreen exit, copy/paste) deters casual cheating but cannot stop a second device or a determined attacker.
- The Quizzes tab still loads each quiz's full question bank (answer keys included) for the editor. That is fine for normal banks but heavy for many very large ones.
- Trash keeps recoverable copies of deleted data (including participant details) for the retention period. Use "Delete forever" for data that must be erased immediately.
- Fonts load from Google Fonts. On a network that blocks it, the UI falls back to system fonts.
