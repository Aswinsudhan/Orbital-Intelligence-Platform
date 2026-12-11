# OIP Dedicated GitHub Actions Ingestion Worker

## Overview

The dedicated ingestion worker (`artifacts/api-server/src/worker/ingest.ts`, compiled to `artifacts/api-server/dist/worker/ingest.mjs`) fetches CelesTrak GP feeds (`stations`, `visual`, `active`, `1999-025`, `iridium-33-debris`, `cosmos-2251-debris`, `analyst`, `last-30-days`) from GitHub Actions runners outside Render's outbound TCP restrictions and persists validated records into Neon PostgreSQL.

- **Trigger:** `workflow_dispatch` only (`.github/workflows/celestrak-ingest.yml`); no scheduled cron trigger is enabled in this phase.
- **No Legacy Collision Overwrites:** Reuses OIP validation, Alpha-5 NORAD IDs, append-only `tle_history`, deduplicated `congestion_shell_snapshots`, suspected-only `anomaly_events`, and deterministic `computeDeterministicObjectCongestion()` — **never calling** legacy `detectCollisionEvents()`.
- **Network Throttling & Retries:** Fetches groups sequentially (`concurrency: 1`, `350 ms` inter-group delay, sequential JSON/3LE within each group), retries up to `2` times with exponential backoff on transient transport/5xx errors, and **never retries** HTTP `403` or `429`.

---

## Required GitHub Secrets

Configure one repository or environment secret before running persisted ingestion (`dry_run: false`):

| Secret Name | Value | Notes |
| :--- | :--- | :--- |
| `INGESTOR_DATABASE_URL` | Neon **direct/unpooled** PostgreSQL TLS URI for the `oip_ingestor` role (`?sslmode=require&channel_binding=require`) | Direct session-mode connection is required so `pg_try_advisory_lock(20261211)` stays pinned to one PostgreSQL session throughout ingestion. Never commit this value or grant `neondb_owner` to the worker. |

> Dry-run execution (`dry_run: true`, default) requires **no secrets** and opens **no database connection**.

---

## Least-Privilege PostgreSQL Role (`oip_ingestor`)

Run the following SQL once as the Neon database owner (`neondb_owner`) when provisioning the dedicated ingestor role:

```sql
-- 1. Create dedicated login role (supply strong generated password outside source control)
CREATE ROLE oip_ingestor WITH LOGIN PASSWORD '<STRONG_GENERATED_PASSWORD>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;

-- 2. Schema usage (no CREATE / DDL privileges)
REVOKE ALL ON SCHEMA public FROM oip_ingestor;
GRANT USAGE ON SCHEMA public TO oip_ingestor;

-- 3. Operational current-state & telemetry tables: SELECT, INSERT, UPDATE only (no DELETE / TRUNCATE)
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.space_objects,
  public.satellites,
  public.debris,
  public.risk_scores,
  public.congestion_history,
  public.data_refreshes
TO oip_ingestor;

-- 4. Append-only Phase 2 historical tables: SELECT, INSERT only (physically prevents UPDATE / DELETE)
GRANT SELECT, INSERT ON TABLE
  public.tle_history,
  public.congestion_shell_snapshots,
  public.anomaly_events
TO oip_ingestor;

-- 5. Sequence access required for serial/bigserial inserts
GRANT USAGE, SELECT ON SEQUENCE
  public.satellites_id_seq,
  public.debris_id_seq,
  public.risk_scores_id_seq,
  public.congestion_history_id_seq,
  public.data_refreshes_id_seq,
  public.tle_history_id_seq,
  public.congestion_shell_snapshots_id_seq,
  public.anomaly_events_id_seq
TO oip_ingestor;

-- 6. Strictly forbid writes to future SGP4 risk assessments, ML predictions, and legacy collisions
REVOKE ALL ON TABLE
  public.risk_assessments,
  public.model_predictions,
  public.collision_events
FROM oip_ingestor;
```

---

## Separate Test Database Configuration

To test persisted ingestion against a **staging or local test PostgreSQL database** (never production Neon):

```powershell
$env:INGEST_TEST_DATABASE_URL = "postgresql://<test_user>:<test_pass>@<test_host>/<test_db>"
pnpm.cmd --filter @workspace/api-server run ingest -- --triggered-by=local-staging-test
```

To execute a network validation **dry-run** locally without any database:

```powershell
pnpm.cmd --filter @workspace/api-server run ingest -- --dry-run
```
