# CryoHealth demo walkthrough (3 minutes)

This is the script for the demo video requested by CryoHealth-api issue #3.
Record it on a clean machine after the stack is running.

## Before recording

```bash
git clone https://github.com/uExel/CryoHealth-api.git
cd CryoHealth-api
docker compose --profile full up --build
```

Wait until the API is up on `http://localhost:3000`.

## 1) Health and seeded data (30 sec)

- Open `http://localhost:3000/health` and show `{"status":"ok","database":"up"}`.
- Open `http://localhost:3000/lakes` and show the seeded lakes with current tier/score.
- Open `http://localhost:3000/docs` briefly to show the API docs.

## 2) Reviewer login (20 sec)

Log in as the read-only reviewer:

```bash
curl -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"identifier":"reviewer-001","password":"4826"}'
```

Show the returned `accessToken`. This login is seeded by `scripts/seed-users.ts`.

## 3) Real vertical slice (90 sec)

Show the path from satellite observation to tier to alert to CHW app:

1. **Observation/score**: show a lake detail or hazard score data coming from the shared Postgres/PostGIS data written by CryoHealth-geo.
2. **Tier**: point to the lake `currentTier` / hazard score tier (`normal/watch/high/critical`).
3. **Alert**: show the alert created for a tier transition in the alerts feed/API.
4. **CHW app**: show the same alert/case flow in the CryoHealth mobile app (or the dashboard CHW view if app recording is unavailable).

If live satellite-to-alert data is not available during recording, say so clearly and show the seeded/demo data path instead of pretending it is live.

## 4) Close (20 sec)

- Mention this is a demo stack with fixed dev-only secrets; push notifications need Firebase credentials in production.
- Stop with `Ctrl+C`, or remove demo DB with `docker compose --profile full down -v`.
