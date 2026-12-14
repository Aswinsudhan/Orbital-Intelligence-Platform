import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import { fetchAllCatalogs, fetchGroup3le, fetchGroupJson } from "../lib/celestrak";
import {
  OIP_INGESTION_LOCK_KEY,
  getAdvisoryLockTag,
  withPgAdvisoryLock,
  type AdvisoryLockPool,
} from "../lib/advisory-lock";
import {
  parseWorkerCliArgs,
  runWorkerIngestion,
  validateSessionDatabaseUrl,
} from "../lib/worker-ingest";
import type { RefreshStorageAdapter } from "../lib/refresh-pipeline";

const VALID_OMM_STATION = {
  OBJECT_NAME: "ISS (ZARYA)",
  OBJECT_ID: "1998-067A",
  NORAD_CAT_ID: 25544,
  OBJECT_TYPE: "PAYLOAD",
  EPOCH: "2026-12-10T12:00:00.000000",
  MEAN_MOTION: 15.5,
  ECCENTRICITY: 0.0005,
  INCLINATION: 51.64,
  RA_OF_ASC_NODE: 120.5,
  ARG_OF_PERICENTER: 80.2,
  MEAN_ANOMALY: 240.1,
  EPHEMERIS_TYPE: 0,
  CLASSIFICATION_TYPE: "U",
  ELEMENT_SET_NO: 999,
  REV_AT_EPOCH: 45000,
  BSTAR: 0.00012,
  MEAN_MOTION_DOT: 0.00004,
  MEAN_MOTION_DDOT: 0,
};

const VALID_ALPHA5_DEBRIS = {
  OBJECT_NAME: "FENGYUN 1C DEB",
  OBJECT_ID: "1999-025DX",
  NORAD_CAT_ID: "A0001", // Alpha-5 -> 100001
  OBJECT_TYPE: "DEBRIS",
  EPOCH: "2026-12-10T10:00:00.000000",
  MEAN_MOTION: 14.1,
  ECCENTRICITY: 0.003,
  INCLINATION: 98.9,
  RA_OF_ASC_NODE: 45.0,
  ARG_OF_PERICENTER: 100.0,
  MEAN_ANOMALY: 200.0,
  EPHEMERIS_TYPE: 0,
  CLASSIFICATION_TYPE: "U",
  ELEMENT_SET_NO: 100,
  REV_AT_EPOCH: 12000,
  BSTAR: 0.0003,
  MEAN_MOTION_DOT: 0.00001,
  MEAN_MOTION_DDOT: 0,
};

test("fetchAllCatalogs respects sequential concurrency=1 and issues one JSON request per dataset", async () => {
  let active = 0;
  let maxActive = 0;
  const requestedUrls: string[] = [];

  const trackedFetch: typeof fetch = async (input) => {
    requestedUrls.push(String(input));
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;

    const url = String(input);
    if (url.includes("GROUP=stations") && url.includes("FORMAT=json")) {
      return new Response(JSON.stringify([VALID_OMM_STATION]), { status: 200 });
    }
    return new Response("[]", { status: 200 });
  };

  const result = await fetchAllCatalogs(trackedFetch, new Date("2026-12-11T00:00:00Z"), {
    concurrency: 1,
    interGroupDelayMs: 0,
    sequentialFormats: true,
    maxRetries: 0,
  });

  assert.equal(requestedUrls.length, 8, "Each of the 8 datasets must be downloaded once");
  assert.equal(new Set(requestedUrls).size, 8, "No duplicate dataset URLs per cycle");
  assert.equal(requestedUrls.some((u) => u.includes("FORMAT=3le")), false);
  assert.equal(maxActive, 1, "Sequential worker config must never run >1 concurrent fetch");
  assert.equal(result.satellites.length, 1);
});

test("fetchGroupJson and fetchGroup3le retry transient 503/transport errors but never retry 403 or 429", async () => {
  let attempt503 = 0;
  const retry503Fetch: typeof fetch = async () => {
    attempt503++;
    if (attempt503 < 3) {
      return new Response("Service Unavailable", { status: 503 });
    }
    return new Response(JSON.stringify([VALID_OMM_STATION]), { status: 200 });
  };

  const recovered = await fetchGroupJson("stations", 5000, retry503Fetch, {
    maxRetries: 2,
    retryBaseDelayMs: 1,
  });
  assert.equal(recovered.ok, true);
  assert.equal(attempt503, 3);

  let attempt429 = 0;
  const block429Fetch: typeof fetch = async () => {
    attempt429++;
    return new Response("Too Many Requests", { status: 429 });
  };
  const noRetry429 = await fetchGroupJson("stations", 5000, block429Fetch, {
    maxRetries: 3,
    retryBaseDelayMs: 1,
  });
  assert.equal(noRetry429.ok, false);
  assert.equal(noRetry429.error, "JSON feed HTTP 429");
  assert.equal(attempt429, 1, "HTTP 429 must never be retried");

  let attempt403 = 0;
  const block403Fetch: typeof fetch = async () => {
    attempt403++;
    return new Response("Forbidden", { status: 403 });
  };
  const noRetry403 = await fetchGroup3le("stations", 5000, block403Fetch, {
    maxRetries: 3,
    retryBaseDelayMs: 1,
  });
  assert.equal(noRetry403.ok, false);
  assert.equal(noRetry403.error, "3LE feed HTTP 403");
  assert.equal(attempt403, 1, "HTTP 403 must never be retried");
});

test("withPgAdvisoryLock pins one session client, skips when busy, and always unlocks/releases", async () => {
  const queries: string[] = [];
  let releases = 0;

  const acquiredPool: AdvisoryLockPool = {
    async connect() {
      return {
        async query(sqlText) {
          queries.push(sqlText);
          if (sqlText.includes("pg_try_advisory_lock")) {
            return { rows: [{ acquired: true }] };
          }
          return { rows: [] };
        },
        release() {
          releases++;
        },
      };
    },
  };

  await assert.rejects(
    withPgAdvisoryLock(acquiredPool, 12345, async () => {
      throw new Error("boom inside critical section");
    }),
    /boom inside critical section/,
  );

  assert.equal(queries.length, 2);
  assert.ok(queries[0].includes("pg_try_advisory_lock"));
  assert.ok(queries[1].includes("pg_advisory_unlock"));
  assert.equal(releases, 1);

  // Busy lock skips fn() and does not call pg_advisory_unlock
  const busyQueries: string[] = [];
  let busyRan = false;
  let busyReleases = 0;
  const busyPool: AdvisoryLockPool = {
    async connect() {
      return {
        async query(sqlText) {
          busyQueries.push(sqlText);
          return { rows: [{ acquired: false }] };
        },
        release() {
          busyReleases++;
        },
      };
    },
  };

  const busyRes = await withPgAdvisoryLock(busyPool, 12345, async () => {
    busyRan = true;
    return "should-not-run";
  });
  assert.equal(busyRes.acquired, false);
  assert.equal(busyRan, false);
  assert.equal(busyQueries.length, 1);
  assert.equal(busyReleases, 1);
});

test("runWorkerIngestion executes dry-run with Alpha-5, six-digit, and nine-digit catalog IDs cleanly without DB", async () => {
  const prevDbUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;

  const sixDigitLaunchObj = {
    ...VALID_OMM_STATION,
    OBJECT_NAME: "TANLUOZHE-1 OBJECT A",
    OBJECT_ID: "2026-254A",
    NORAD_CAT_ID: 101330,
    OBJECT_TYPE: undefined,
  };

  const nineDigitDebrisObj = {
    ...VALID_OMM_STATION,
    OBJECT_NAME: "FUTURE-DEB",
    OBJECT_ID: "2026-255B",
    NORAD_CAT_ID: 999999999,
    OBJECT_TYPE: "DEBRIS",
  };

  try {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("GROUP=stations") && url.includes("FORMAT=json")) {
        return new Response(JSON.stringify([VALID_OMM_STATION]), { status: 200 });
      }
      if (url.includes("INTDES=1999-025") && url.includes("FORMAT=json")) {
        return new Response(
          JSON.stringify([
            VALID_ALPHA5_DEBRIS,
            { OBJECT_NAME: "INVALID", NORAD_CAT_ID: "bad", ECCENTRICITY: 1.9 },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("GROUP=last-30-days") && url.includes("FORMAT=json")) {
        return new Response(JSON.stringify([sixDigitLaunchObj, nineDigitDebrisObj]), { status: 200 });
      }
      return new Response("[]", { status: 200 });
    };

    const outcome = await runWorkerIngestion({
      dryRun: true,
      triggeredBy: "unit-dry-run",
      referenceUtc: new Date("2026-12-11T00:00:00Z"),
      fetchFn: mockFetch,
      fetchOptions: { concurrency: 1, interGroupDelayMs: 0, sequentialFormats: true, maxRetries: 0 },
    });

    assert.equal(requestedUrls.length, 8);
    assert.ok(requestedUrls.some((u) => u.includes("INTDES=1999-025&FORMAT=json")));
    assert.ok(requestedUrls.some((u) => u.includes("GROUP=last-30-days&FORMAT=json")));
    assert.equal(outcome.mode, "dry_run");
    assert.equal(outcome.lockAcquired, false);
    assert.ok(outcome.summary);
    assert.equal(outcome.summary.success, true);
    assert.equal(outcome.summary.satellitesFetched, 1);
    assert.equal(outcome.summary.debrisFetched, 2); // Alpha-5 100001 + 9-digit 999999999
    assert.equal(outcome.summary.unknownFetched, 1); // Six-digit 101330 with omitted OBJECT_TYPE
    assert.ok((outcome.summary.rejectedRecords ?? 0) >= 1);
    assert.ok(outcome.historicalCounts);
    assert.equal(outcome.historicalCounts.spaceObjectsPrepared, 4);
    assert.equal(outcome.historicalCounts.tleHistoryPrepared, 4);
  } finally {
    if (prevDbUrl !== undefined) {
      process.env.DATABASE_URL = prevDbUrl;
    }
  }
});

test("runWorkerIngestion persists atomically with advisory lock, protects stored records on total failure, and omits legacy collisions", async () => {
  let postAnalysisCalls = 0;
  let satUpserts = 0;
  let tleInserts = 0;
  let snapshotInserts = 0;
  let refreshStatusLogged = "";
  let closed = false;

  const mockAdapter: RefreshStorageAdapter = {
    upsertSatelliteBatch: async (chunk) => {
      satUpserts += chunk.length;
      return chunk.length;
    },
    upsertDebrisBatch: async () => ({ debris: 0, rocketBodies: 0, unknown: 0 }),
    upsertSpaceObjectsBatch: async (chunk) => chunk.length,
    insertTleHistoryBatch: async (chunk) => {
      tleInserts += chunk.length;
      return chunk.length;
    },
    recordCongestionShellSnapshots: async (rows) => {
      snapshotInserts += rows.length;
      return rows.length;
    },
    recordCongestionSnapshot: async () => {},
    runPostIngestionAnalysis: async () => {
      postAnalysisCalls++;
    },
    logRefreshOutcome: async (entry) => {
      refreshStatusLogged = entry.status;
    },
  };

  const okFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("GROUP=stations") && url.includes("FORMAT=json")) {
      return new Response(JSON.stringify([VALID_OMM_STATION]), { status: 200 });
    }
    if (url.includes("FORMAT=json")) return new Response("[]", { status: 200 });
    return new Response("", { status: 200 });
  };

  const outcome = await runWorkerIngestion({
    dryRun: false,
    triggeredBy: "unit-persist",
    referenceUtc: new Date("2026-12-11T00:00:00Z"),
    fetchFn: okFetch,
    fetchOptions: { concurrency: 1, interGroupDelayMs: 0, sequentialFormats: true, maxRetries: 0 },
    databaseAdapterFactory: async () => ({
      pool: {
        async connect() {
          return {
            async query(q) {
              return q.includes("pg_try_advisory_lock") ? { rows: [{ acquired: true }] } : { rows: [] };
            },
            release() {},
          };
        },
      },
      storage: mockAdapter,
      close: async () => {
        closed = true;
      },
    }),
  });

  assert.equal(outcome.lockAcquired, true);
  assert.equal(outcome.skippedDueToLock, false);
  assert.equal(satUpserts, 1);
  assert.equal(tleInserts, 1);
  assert.equal(snapshotInserts, 1);
  assert.equal(postAnalysisCalls, 1);
  assert.equal(closed, true);
  assert.equal(refreshStatusLogged, "partial");

  // Contention case: lock busy prevents overlapping write execution
  const busyOutcome = await runWorkerIngestion({
    dryRun: false,
    fetchFn: okFetch,
    databaseAdapterFactory: async () => ({
      pool: {
        async connect() {
          return {
            async query() {
              return { rows: [{ acquired: false }] };
            },
            release() {},
          };
        },
      },
      storage: mockAdapter,
      close: async () => {},
    }),
  });
  assert.equal(busyOutcome.lockAcquired, false);
  assert.equal(busyOutcome.skippedDueToLock, true);

  // Security & isolation check: worker source must never import detectCollisionEvents
  const workerLibSrc = fs.readFileSync(path.resolve(process.cwd(), "src", "lib", "worker-ingest.ts"), "utf8");
  const workerCliSrc = fs.readFileSync(path.resolve(process.cwd(), "src", "worker", "ingest.ts"), "utf8");
  const combinedNonComment = `${workerLibSrc}\n${workerCliSrc}`.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
  assert.equal(combinedNonComment.includes("detectCollisionEvents"), false);
});

test("parseWorkerCliArgs parses dry-run flags cleanly", () => {
  assert.deepStrictEqual(parseWorkerCliArgs(["--dry-run", "--triggered-by=manual-check"]), {
    dryRun: true,
    triggeredBy: "manual-check",
  });
  assert.deepStrictEqual(parseWorkerCliArgs([]), {
    dryRun: false,
    triggeredBy: "github-actions",
  });
});

test("validateSessionDatabaseUrl accepts direct Neon URLs and rejects pooled/malformed URLs without leaking secrets", () => {
  const direct = validateSessionDatabaseUrl(
    "postgresql://oip_ingestor:s3cr3t_pw@ep-demo-unit.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
  );
  assert.equal(direct.valid, true);

  const pooled = validateSessionDatabaseUrl(
    "postgresql://oip_ingestor:SuperSecretPassword99@ep-demo-unit-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
  );
  assert.equal(pooled.valid, false);
  assert.match(pooled.reason ?? "", /Transaction-pooled PostgreSQL connections/);
  assert.equal(pooled.reason?.includes("SuperSecretPassword99"), false);
  assert.equal(pooled.reason?.includes("ep-demo-unit-pooler"), false);
  assert.equal(pooled.reason?.includes("oip_ingestor"), false);

  const pgbouncer = validateSessionDatabaseUrl(
    "postgresql://u:secret_pgb@db.example.com/neondb?pgbouncer=true",
  );
  assert.equal(pgbouncer.valid, false);
  assert.equal(pgbouncer.reason?.includes("secret_pgb"), false);

  const malformed = validateSessionDatabaseUrl("not-a-valid-url-secret_token");
  assert.equal(malformed.valid, false);
  assert.match(malformed.reason ?? "", /Malformed PostgreSQL connection URL/);
  assert.equal(malformed.reason?.includes("secret_token"), false);

  const wrongScheme = validateSessionDatabaseUrl("mysql://u:secret_mysql@host/db");
  assert.equal(wrongScheme.valid, false);
  assert.match(wrongScheme.reason ?? "", /Unsupported database URL scheme/);
  assert.equal(wrongScheme.reason?.includes("secret_mysql"), false);

  const missingHost = validateSessionDatabaseUrl("postgresql:///neondb");
  assert.equal(missingHost.valid, false);
  assert.match(missingHost.reason ?? "", /missing hostname/);
});

test("runWorkerIngestion rejects pooled INGESTOR_DATABASE_URL before importing DB pool or opening any connection", async () => {
  const prevIngestor = process.env.INGESTOR_DATABASE_URL;
  const prevDb = process.env.DATABASE_URL;
  process.env.INGESTOR_DATABASE_URL =
    "postgresql://user:TopSecretPass123@ep-test-pooler.c-5.aws.neon.tech/neondb?sslmode=require";
  delete process.env.DATABASE_URL;

  let fetchCalled = false;
  try {
    let caughtError: Error | null = null;
    try {
      await runWorkerIngestion({
        dryRun: false,
        fetchFn: async () => {
          fetchCalled = true;
          return new Response("[]", { status: 200 });
        },
      });
    } catch (err) {
      caughtError = err as Error;
    }

    assert.ok(caughtError !== null);
    assert.match(caughtError.message, /Transaction-pooled PostgreSQL connections/);
    assert.equal(caughtError.message.includes("TopSecretPass123"), false);
    assert.equal(caughtError.message.includes("ep-test-pooler"), false);
    assert.equal(fetchCalled, false, "Pooled URL must fail fast before fetching or opening a pool");
  } finally {
    if (prevIngestor !== undefined) process.env.INGESTOR_DATABASE_URL = prevIngestor;
    else delete process.env.INGESTOR_DATABASE_URL;
    if (prevDb !== undefined) process.env.DATABASE_URL = prevDb;
    else delete process.env.DATABASE_URL;
  }
});

test("Phase 2.3.9.1: Fetch precedes lock acquisition and dry-run remains isolated from DB", async () => {
  const sequence: string[] = [];

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("GROUP=stations") && url.includes("FORMAT=json")) {
      sequence.push("fetch_stations");
      return new Response(JSON.stringify([VALID_OMM_STATION]), { status: 200 });
    }
    return new Response("[]", { status: 200 });
  };

  let closed = false;
  const mockAdapter: RefreshStorageAdapter = {
    upsertSatelliteBatch: async (chunk) => {
      sequence.push("db_upsert_satellites");
      return chunk.length;
    },
    upsertDebrisBatch: async () => ({ debris: 0, rocketBodies: 0, unknown: 0 }),
    upsertSpaceObjectsBatch: async (chunk) => {
      sequence.push("db_upsert_space_objects");
      return chunk.length;
    },
    insertTleHistoryBatch: async (chunk) => {
      sequence.push("db_insert_tle_history");
      return chunk.length;
    },
    recordCongestionShellSnapshots: async (rows) => rows.length,
    recordCongestionSnapshot: async () => {},
    runPostIngestionAnalysis: async () => {},
    logRefreshOutcome: async () => {
      sequence.push("db_log_refresh");
    },
  };

  const outcome = await runWorkerIngestion({
    dryRun: false,
    fetchFn: mockFetch,
    fetchOptions: { concurrency: 1, interGroupDelayMs: 0, maxRetries: 0 },
    databaseAdapterFactory: async () => {
      sequence.push("db_adapter_created");
      return {
        pool: {
          async connect() {
            sequence.push("db_pool_connect");
            return {
              async query(q) {
                if (q.includes("pg_try_advisory_lock")) {
                  sequence.push("db_lock_acquired");
                  return { rows: [{ acquired: true }] };
                }
                if (q.includes("pg_advisory_unlock")) {
                  sequence.push("db_lock_released");
                }
                return { rows: [] };
              },
              release() {
                sequence.push("db_client_released");
              },
            };
          },
        },
        storage: mockAdapter,
        close: async () => {
          closed = true;
        },
      };
    },
  });

  assert.equal(outcome.lockAcquired, true);
  assert.equal(closed, true);
  assert.ok(outcome.historicalCounts);
  assert.equal(outcome.historicalCounts.spaceObjectsPrepared, 1);

  const fetchIdx = sequence.indexOf("fetch_stations");
  const lockIdx = sequence.indexOf("db_lock_acquired");
  const writeIdx = sequence.indexOf("db_upsert_space_objects");
  const unlockIdx = sequence.indexOf("db_lock_released");
  assert.ok(fetchIdx >= 0 && lockIdx > fetchIdx, "HTTP fetches must complete before acquiring DB advisory lock");
  assert.ok(writeIdx > lockIdx && unlockIdx > writeIdx, "DB writes must execute inside the lock window");
});

test("Phase 2.3.9.1: Shared advisory lock enforces mutual exclusion, rejects poolers, handles unlock errors, and aborts on lost lock", async () => {
  // 1. Pooled URL directly on pool.options must be rejected
  await assert.rejects(
    withPgAdvisoryLock(
      {
        options: { connectionString: "postgresql://u:secret@ep-demo-pooler.aws.neon.tech/neondb?sslmode=require" },
        async connect() {
          throw new Error("should not connect");
        },
      },
      OIP_INGESTION_LOCK_KEY,
      async () => "never",
    ),
    /Transaction-pooled PostgreSQL connections/,
  );

  // 2. Concurrent execution against shared lock state permits only one holder at a time
  let lockHeldInDb = false;
  const sharedPool: AdvisoryLockPool = {
    async connect() {
      let ownsLock = false;
      return {
        async query(sqlText) {
          if (sqlText.includes("pg_try_advisory_lock")) {
            if (lockHeldInDb) return { rows: [{ acquired: false }] };
            lockHeldInDb = true;
            ownsLock = true;
            return { rows: [{ acquired: true }] };
          }
          if (sqlText.includes("pg_advisory_unlock") && ownsLock) {
            lockHeldInDb = false;
            ownsLock = false;
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };

  let releaseFirst!: () => void;
  const firstEntered = new Promise<void>((resolve) => {
    void withPgAdvisoryLock(sharedPool, OIP_INGESTION_LOCK_KEY, async () => {
      resolve();
      await new Promise<void>((done) => {
        releaseFirst = done;
      });
    });
  });

  await firstEntered;
  const concurrentSecond = await withPgAdvisoryLock(sharedPool, OIP_INGESTION_LOCK_KEY, async () => {
    throw new Error("Second concurrent holder must never run");
  });
  assert.equal(concurrentSecond.acquired, false);
  releaseFirst();

  // 3. Unlock failure calls release(true) so broken socket is destroyed
  const releaseArgs: Array<unknown> = [];
  const unlockFailPool: AdvisoryLockPool = {
    async connect() {
      return {
        async query(sqlText) {
          if (sqlText.includes("pg_try_advisory_lock")) return { rows: [{ acquired: true }] };
          if (sqlText.includes("pg_advisory_unlock")) throw new Error("socket closed before unlock");
          return { rows: [] };
        },
        release(destroyArg?: boolean | Error) {
          releaseArgs.push(destroyArg);
        },
      };
    },
  };

  const resUnlockErr = await withPgAdvisoryLock(unlockFailPool, OIP_INGESTION_LOCK_KEY, async () => "ok");
  assert.equal(resUnlockErr.acquired, true);
  assert.equal(releaseArgs[0], true, "Broken/unlock-failed client must pass destroy=true to release()");

  // 4. Mid-run socket disconnect / lost lock prevents further DB persistence calls
  const emitterClient = new EventEmitter() as EventEmitter & {
    query: (q: string) => Promise<{ rows: Array<Record<string, unknown>> }>;
    release: (d?: boolean | Error) => void;
  };
  let dropReleaseArg: unknown;
  emitterClient.query = async (q: string) => {
    if (q.includes("pg_try_advisory_lock")) return { rows: [{ acquired: true }] };
    return { rows: [] };
  };
  emitterClient.release = (d?: boolean | Error) => {
    dropReleaseArg = d;
  };

  let debrisWriteAttempted = false;
  await assert.rejects(
    runWorkerIngestion({
      dryRun: false,
      fetchFn: async (input) => {
        if (String(input).includes("GROUP=stations")) {
          return new Response(JSON.stringify([VALID_OMM_STATION]), { status: 200 });
        }
        return new Response("[]", { status: 200 });
      },
      fetchOptions: { concurrency: 1, interGroupDelayMs: 0, maxRetries: 0 },
      databaseAdapterFactory: async () => ({
        pool: {
          async connect() {
            return emitterClient;
          },
        },
        storage: {
          upsertSatelliteBatch: async () => {
            // Simulate socket disconnect mid-run before subsequent writes
            emitterClient.emit("error", new Error("ECONNRESET"));
            return 1;
          },
          upsertDebrisBatch: async () => {
            debrisWriteAttempted = true;
            return { debris: 0, rocketBodies: 0, unknown: 0 };
          },
          upsertSpaceObjectsBatch: async () => 1,
          insertTleHistoryBatch: async () => 1,
          recordCongestionSnapshot: async () => {
            debrisWriteAttempted = true;
          },
          runPostIngestionAnalysis: async () => {},
          logRefreshOutcome: async () => {},
        },
        close: async () => {},
      }),
    }),
    /advisory lock (was lost|connection was lost|is no longer held)/i,
  );
  assert.equal(debrisWriteAttempted, false, "Lost lock must abort subsequent persistence steps immediately");
  assert.equal(dropReleaseArg, true);
  assert.equal(emitterClient.listenerCount("error"), 0, "Client listeners must be cleaned up in finally");
});

test("Phase 2.3.9.1: Render ingestion is isolated, admin status stays accurate, and legacy detectCollisionEvents is disabled", async () => {
  const prevDbUrl = process.env.DATABASE_URL;
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:5432/oip_test";
  }

  try {
    const {
      RENDER_INGESTION_DISABLED_REASON,
      getRefreshState,
      getTruthfulFeedStatuses,
      performDataRefresh,
      startScheduler,
    } = await import("../lib/data-service");
    const { detectCollisionEvents } = await import("../lib/risk-engine");

    startScheduler(15);
    const state = getRefreshState();
    assert.equal(state.schedulerRunning, false, "Render scheduler must remain disabled");
    assert.equal(state.isRefreshing, false);
    assert.equal(state.nextRefreshAt, null);

    const refreshRes = await performDataRefresh("manual");
    assert.equal(refreshRes.success, false);
    assert.equal(refreshRes.errorMessage, RENDER_INGESTION_DISABLED_REASON);

    // Truthful status reporting must stay intact
    const feedSnapshot = getTruthfulFeedStatuses(new Date("2026-12-14T12:00:00Z"), null);
    assert.equal(Object.keys(feedSnapshot.dataSourceStatus).length, 8);

    // Legacy detectCollisionEvents() must be a safe no-op with zero Math.random()
    await detectCollisionEvents();
    const riskEngineSrc = fs
      .readFileSync(path.resolve(process.cwd(), "src", "lib", "risk-engine.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
    assert.equal(riskEngineSrc.includes("Math.random"), false);

    const dataServiceSrc = fs
      .readFileSync(path.resolve(process.cwd(), "src", "lib", "data-service.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
    assert.equal(dataServiceSrc.includes("detectCollisionEvents"), false);
    assert.equal(dataServiceSrc.includes("fetchAllCatalogs"), false);

    // Legacy collision routes must explicitly mark unverified provenance
    for (const rel of ["collisions.ts", "risk.ts"]) {
      const routeSrc = fs.readFileSync(path.resolve(process.cwd(), "src", "routes", rel), "utf8");
      assert.match(routeSrc, /isVerified:\s*false/);
      assert.match(routeSrc, /verificationStatus:\s*"unverified_legacy"/);
      assert.match(routeSrc, /covarianceAvailable:\s*false/);
    }
  } finally {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
  }
});

test("Phase 2.3.9.1: Dry-run executes without DATABASE_URL and never loads @workspace/db", async () => {
  const prevIngestor = process.env.INGESTOR_DATABASE_URL;
  const prevTestDb = process.env.INGEST_TEST_DATABASE_URL;
  const prevDb = process.env.DATABASE_URL;
  delete process.env.INGESTOR_DATABASE_URL;
  delete process.env.INGEST_TEST_DATABASE_URL;
  delete process.env.DATABASE_URL;

  try {
    const out = await runWorkerIngestion({
      dryRun: true,
      fetchFn: async () => new Response("[]", { status: 200 }),
      fetchOptions: { concurrency: 1, interGroupDelayMs: 0, maxRetries: 0 },
    });
    assert.equal(out.mode, "dry_run");
    assert.equal(out.lockAcquired, false);
    assert.equal(out.summary?.success, false);

    // Ensure @workspace/db static/dynamic dependency stays absent from worker dry-run path
    const workerLibSrc = fs
      .readFileSync(path.resolve(process.cwd(), "src", "lib", "worker-ingest.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
    assert.equal(
      workerLibSrc.indexOf("import(\"@workspace/db\")") > workerLibSrc.indexOf("if (dryRun)"),
      true,
    );
  } finally {
    if (prevIngestor !== undefined) process.env.INGESTOR_DATABASE_URL = prevIngestor;
    if (prevTestDb !== undefined) process.env.INGEST_TEST_DATABASE_URL = prevTestDb;
    if (prevDb !== undefined) process.env.DATABASE_URL = prevDb;
  }
});

test("Phase 2.3.9.1.1: getAdvisoryLockTag splits 64-bit lock keys into exact PostgreSQL pg_locks classid/objid/objsubid", () => {
  assert.deepStrictEqual(getAdvisoryLockTag(OIP_INGESTION_LOCK_KEY), {
    classId: 0,
    objId: 20261211,
    objSubId: 1,
  });

  // High-bit 64-bit key verification: (2 << 32) | 5
  assert.deepStrictEqual(getAdvisoryLockTag((2n << 32n) | 5n), {
    classId: 2,
    objId: 5,
    objSubId: 1,
  });
});

test("Phase 2.3.9.1.1: Healthy application exceptions unlock and release(false), while broken sockets destroy via release(true)", async () => {
  // 1. Application exception on a healthy socket: MUST unlock and call release(false)
  const healthyQueries: string[] = [];
  const healthyReleaseArgs: Array<unknown> = [];
  const healthyPool: AdvisoryLockPool = {
    async connect() {
      return {
        async query(sqlText) {
          healthyQueries.push(sqlText);
          if (sqlText.includes("pg_try_advisory_lock")) return { rows: [{ acquired: true }] };
          return { rows: [] };
        },
        release(destroyArg?: boolean | Error) {
          healthyReleaseArgs.push(destroyArg);
        },
      };
    },
  };

  await assert.rejects(
    withPgAdvisoryLock(healthyPool, OIP_INGESTION_LOCK_KEY, async () => {
      throw new Error("application validation exception");
    }),
    /application validation exception/,
  );

  assert.equal(healthyQueries.length, 2);
  assert.ok(healthyQueries[1].includes("pg_advisory_unlock"));
  assert.equal(healthyReleaseArgs[0], false, "Healthy socket after app error must call release(false)");

  // 2. Broken socket (client 'error' event): MUST skip unlock and call release(true)
  const brokenQueries: string[] = [];
  const brokenReleaseArgs: Array<unknown> = [];
  const brokenClient = new EventEmitter() as EventEmitter & {
    query: (sqlText: string) => Promise<{ rows: Array<Record<string, unknown>> }>;
    release: (destroyArg?: boolean | Error) => void;
  };
  brokenClient.query = async (sqlText) => {
    brokenQueries.push(sqlText);
    if (sqlText.includes("pg_try_advisory_lock")) return { rows: [{ acquired: true }] };
    return { rows: [] };
  };
  brokenClient.release = (destroyArg?: boolean | Error) => {
    brokenReleaseArgs.push(destroyArg);
  };

  await assert.rejects(
    withPgAdvisoryLock(
      { async connect() { return brokenClient; } },
      OIP_INGESTION_LOCK_KEY,
      async () => {
        brokenClient.emit("error", new Error("connection terminated unexpectedly"));
        throw new Error("downstream write aborted");
      },
    ),
    /downstream write aborted/,
  );

  assert.equal(brokenQueries.length, 1, "Broken socket must skip dead pg_advisory_unlock query");
  assert.equal(brokenReleaseArgs[0], true, "Broken socket must pass destroy=true to release()");
});

test("Phase 2.3.9.1.1: Async pg_locks check verifies (classid, objid, objsubid) and blocks subsequent batches on lock loss", async () => {
  const lockCheckCalls: Array<{ sql: string; params?: unknown[] }> = [];
  let lockCurrentlyHeld = true;
  let tleBatchExecuted = false;
  let satelliteBatchExecuted = false;
  const releaseArgs: Array<unknown> = [];

  await assert.rejects(
    runWorkerIngestion({
      dryRun: false,
      fetchFn: async (input) => {
        if (String(input).includes("GROUP=stations")) {
          return new Response(JSON.stringify([VALID_OMM_STATION]), { status: 200 });
        }
        return new Response("[]", { status: 200 });
      },
      fetchOptions: { concurrency: 1, interGroupDelayMs: 0, maxRetries: 0 },
      databaseAdapterFactory: async () => ({
        pool: {
          async connect() {
            return {
              async query(sqlText, params) {
                if (sqlText.includes("pg_try_advisory_lock")) {
                  return { rows: [{ acquired: true }] };
                }
                if (sqlText.includes("FROM pg_locks")) {
                  lockCheckCalls.push({ sql: sqlText, params });
                  return { rows: [{ held: lockCurrentlyHeld }] };
                }
                if (sqlText.includes("pg_advisory_unlock")) {
                  throw new Error("should not unlock when lock ownership was already lost");
                }
                return { rows: [] };
              },
              release(destroyArg?: boolean | Error) {
                releaseArgs.push(destroyArg);
              },
            };
          },
        },
        storage: {
          upsertSpaceObjectsBatch: async () => {
            // Simulate external lock loss without a TCP socket error between batches
            lockCurrentlyHeld = false;
            return 1;
          },
          insertTleHistoryBatch: async () => {
            tleBatchExecuted = true;
            return 1;
          },
          upsertSatelliteBatch: async () => {
            satelliteBatchExecuted = true;
            return 1;
          },
          upsertDebrisBatch: async () => ({ debris: 0, rocketBodies: 0, unknown: 0 }),
          recordCongestionSnapshot: async () => {},
          runPostIngestionAnalysis: async () => {},
          logRefreshOutcome: async () => {},
        },
        close: async () => {},
      }),
    }),
    /advisory lock is no longer held/i,
  );

  // One upfront assertLockHeld + one before upsertSpaceObjectsBatch + one before insertTleHistoryBatch (which fails)
  assert.ok(lockCheckCalls.length >= 3);
  assert.match(lockCheckCalls[0].sql, /classid\s*=\s*\$1::oid/i);
  assert.match(lockCheckCalls[0].sql, /objid\s*=\s*\$2::oid/i);
  assert.match(lockCheckCalls[0].sql, /objsubid\s*=\s*\$3/i);
  assert.deepStrictEqual(lockCheckCalls[0].params, [0, OIP_INGESTION_LOCK_KEY, 1]);
  assert.equal(tleBatchExecuted, false, "Subsequent tle_history batch must not execute after lock loss");
  assert.equal(satelliteBatchExecuted, false, "Subsequent satellites batch must not execute after lock loss");
  assert.equal(releaseArgs[0], false, "Healthy session that lost lock externally returns socket cleanly");
});

test("Phase 2.3.9.1.1: OpenAPI /admin/refresh documents HTTP 409 RefreshDisabledResult matching runtime payload", async () => {
  const repoRoot = path.resolve(process.cwd(), "..", "..");
  const openapiPath = path.join(repoRoot, "lib", "api-spec", "openapi.yaml");
  const yamlDir = fs.readdirSync(path.join(repoRoot, "node_modules", ".pnpm")).find((d) => d.startsWith("yaml@"));
  assert.ok(yamlDir, "yaml parser package must exist in node_modules/.pnpm");
  const { parse } = await import(
    pathToFileURL(
      path.join(repoRoot, "node_modules", ".pnpm", yamlDir, "node_modules", "yaml", "dist", "index.js"),
    ).href
  );

  const spec = parse(fs.readFileSync(openapiPath, "utf8")) as {
    paths: Record<string, { post?: { responses?: Record<string, { content?: { "application/json"?: { schema?: { $ref?: string } } } }> } }>;
    components: { schemas: Record<string, { required?: string[]; properties?: Record<string, unknown> }> };
  };

  const refreshPost = spec.paths["/admin/refresh"]?.post;
  assert.ok(refreshPost?.responses?.["409"], "OpenAPI /admin/refresh must document HTTP 409");
  assert.equal(refreshPost?.responses?.["200"], undefined, "OpenAPI /admin/refresh must not falsely claim 200");
  assert.equal(
    refreshPost.responses["409"]?.content?.["application/json"]?.schema?.$ref,
    "#/components/schemas/RefreshDisabledResult",
  );

  const conflictSchema = spec.components.schemas.RefreshDisabledResult;
  assert.deepStrictEqual(conflictSchema?.required, [
    "success",
    "disabled",
    "ingestionOwner",
    "error",
    "message",
    "startedAt",
  ]);

  const { TriggerRefreshConflictResponse } = await import("@workspace/api-zod");
  const parsed = TriggerRefreshConflictResponse.parse({
    success: false,
    disabled: true,
    ingestionOwner: "github-actions",
    error: "Catalog ingestion is disabled on the Render API.",
    message: "Catalog ingestion is disabled on the Render API.",
    startedAt: "2026-12-14T12:00:00.000Z",
  });
  assert.equal(parsed.success, false);
  assert.equal(parsed.disabled, true);
  assert.equal(parsed.ingestionOwner, "github-actions");
});
