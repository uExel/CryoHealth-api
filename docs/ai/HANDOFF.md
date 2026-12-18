# HANDOFF — CryoHealth-api — 2026-12-18
Session: alert-supersede  Model: claude-opus-5-5  Branch: fix/alert-supersede  Goal: lake tiers follow hazard scores again  Task: a new alert for a lake clears the lake's older active alerts

## State
`main` is at 9c303fa. **4 of 6 lakes are stuck on a tier their score no longer supports** (2026-12-18 run: shishper scores high but shows WATCH; khurdopin and badswat score high but show CRITICAL; passu scores watch but shows HIGH). Cause: alerts were never cleared (all 12 production alerts active, some from August), the active `(lakeId, tier)` unique index deduped every new alert into the old one at that tier, and `recordHazardScore` skips the `currentTier` update on a dedupe. So a lake could never return to a tier it had held before. Product decision (2026-12-18, user): **when a lake gets a new alert, its previous alerts are removed and only the newest is shown.** This branch implements that. Not merged, not deployed. Also open: PR #52 (`fix/lake-last-observed`), which rewrites this file too.

## Done this session
- `AlertsService.recordHazardScore` and `issueManual`: before inserting a new alert for a lake, every active alert on that lake is set to `cleared` (`clearedAt` now), not deleted, so acks and history keep pointing at them. One `alert.supersede` audit row per cleared alert (`actorId` null for the pipeline, the admin for manual issues; `meta.supersededBy`). The public feed already lists only active alerts, so it shows the newest alert per lake.
- Behaviour change: a manual alert at the same tier as an existing active one no longer 409s; it supersedes it. The 409 remains only for a concurrent-insert race.
- Migration `1793800000000-SupersedeOlderActiveAlerts` (data only, irreversible): clears all but each lake's newest active alert with the same audit rows. Run against a throwaway Postgres seeded with the 12 production alerts: 6 cleared, 7 left active (one per lake + one with no lake), rerun is a no-op, and the stuck case (khurdopin back to high) inserts cleanly afterwards.
- 5 new specs in `src/alerts/alerts.service.spec.ts`.

## Not done / deferred
- After deploy the next hazard run moves the 4 stuck lakes to their scored tier and creates real alerts with push/email/in-app notifications — including **Shishper going up to HIGH**. Expected, but tell whoever watches the alerts.
- The migration clears Badswat's older HIGH alert but keeps the manual "Glaciers Burst in Ghizer" CRITICAL alert (newest), which the next run will in turn supersede when it moves Badswat to HIGH.
- Not run: full suite with real deps (3 email suites need `nodemailer`, missing in the borrowed local node_modules; CI is the authority). No live check.
- Whoever merges second of this and #52 resolves the HANDOFF.md conflict by keeping both states.

## Next action
Merge; the deploy runs the migration. Then `POST /admin/health/run-hazard` and check `GET /lakes` tiers match the response tiers and `GET /alerts` shows one alert per lake.

## Open questions for a human
- Should automatic downgrades (e.g. critical → high) need admin confirmation instead of applying directly? Today they apply directly, as every transition did before. — blocking: no

## Failed approaches (do not retry)
- `npm run lint` runs with `--fix` and rewrites files; run `eslint <files>` without `--fix` on the files you changed.

## Loops run
- none

## Files touched
src/alerts/alerts.service.ts, src/alerts/alerts.service.spec.ts, src/database/migrations/1793800000000-SupersedeOlderActiveAlerts.ts, docs/ai/HANDOFF.md

## Verification status
tests: `alerts.service.spec.ts` 22 passed (5 new); migration SQL run against local Postgres  tsc: clean apart from missing `nodemailer` locally  lint: 0 errors on changed files  review: none  qa: no live run

## Resume with
/uexel:orient   (then: gh pr list --head fix/alert-supersede)
