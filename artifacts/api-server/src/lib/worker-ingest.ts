import { fetchAllCatalogs, type FetchCatalogsOptions } from "./celestrak";
import { logger } from "./logger";
import {
  OIP_INGESTION_LOCK_KEY,
  validateSessionDatabaseUrl,
  withPgAdvisoryLock,
  type AdvisoryLockContext,
  type AdvisoryLockPool,
  type DatabaseUrlValidationResult,
} from "./advisory-lock";
import {
  buildHistoricalRecordsFromCatalog,
  createInitialFeedStore,
  executeRefreshPipeline,
  type RefreshStorageAdapter,
  type RefreshSummary,
} from "./refresh-pipeline";
import type { FeedStatusReport } from "./celestrak";

export { validateSessionDatabaseUrl, type DatabaseUrlValidationResult };

export interface WorkerIngestionOptions {
  dryRun?: boolean;
  triggeredBy?: string;
  referenceUtc?: Date;
  fetchFn?: typeof fetch;
  fetchOptions?: FetchCatalogsOptions;
  /** Optional injected storage/lock backend for isolated database integration or unit tests. */
  databaseAdapterFactory?: () => Promise<{
    pool: AdvisoryLockPool;
    storage: RefreshStorageAdapter;
    close: () => Promise<void>;
  }>;
}

export interface WorkerIngestionOutcome {
  mode: "dry_run" | "persist";
  lockAcquired: boolean;
  skippedDueToLock: boolean;
  summary: RefreshSummary | null;
  feedReports: FeedStatusReport[];
  historicalCounts: {
    spaceObjectsPrepared: number;
    tleHistoryPrepared: number;
    snapshotObjectsPrepared: number;
  } | null;
}

export const DEFAULT_WORKER_FETCH_OPTIONS: FetchCatalogsOptions = {
  concurrency: 1,
  interGroupDelayMs: 350,
  sequentialFormats: true,
  maxRetries: 2,
  retryBaseDelayMs: 2000,
};

/**
 * Guards every persistence batch/stage with an asynchronous PostgreSQL advisory-lock ownership check
 * before starting the next DB operation. NOTE: If a batch query is already executing on a separate
 * pooled connection when the advisory lock is dropped, that in-flight SQL call is not cancelled
 * mid-statement; `assertLockHeld()` immediately prevents all subsequent batches from running.
 */
function guardStorageWithLock(
  storage: RefreshStorageAdapter,
  lockCtx: AdvisoryLockContext,
): RefreshStorageAdapter {
  const ensureActive = async () => {
    await lockCtx.assertLockHeld();
  };

  return {
    upsertSatelliteBatch: async (chunk) => {
      await ensureActive();
      return storage.upsertSatelliteBatch(chunk);
    },
    upsertDebrisBatch: async (chunk) => {
      await ensureActive();
      return storage.upsertDebrisBatch(chunk);
    },
    upsertSpaceObjectsBatch: storage.upsertSpaceObjectsBatch
      ? async (chunk) => {
          await ensureActive();
          return storage.upsertSpaceObjectsBatch!(chunk);
        }
      : undefined,
    insertTleHistoryBatch: storage.insertTleHistoryBatch
      ? async (chunk) => {
          await ensureActive();
          return storage.insertTleHistoryBatch!(chunk);
        }
      : undefined,
    recordCongestionShellSnapshots: storage.recordCongestionShellSnapshots
      ? async (rows) => {
          await ensureActive();
          return storage.recordCongestionShellSnapshots!(rows);
        }
      : undefined,
    detectAndRecordAnomalies: storage.detectAndRecordAnomalies
      ? async (noradIds, detectedAt) => {
          await ensureActive();
          return storage.detectAndRecordAnomalies!(noradIds, detectedAt);
        }
      : undefined,
    recordCongestionSnapshot: async (counts) => {
      await ensureActive();
      return storage.recordCongestionSnapshot(counts);
    },
    runPostIngestionAnalysis: async () => {
      await ensureActive();
      return storage.runPostIngestionAnalysis();
    },
    logRefreshOutcome: async (entry) => {
      await ensureActive();
      return storage.logRefreshOutcome(entry);
    },
  };
}

/**
 * Executes a single isolated OIP orbital catalog ingestion cycle.
 * - In dry-run mode: fetches and validates catalogs without connecting to PostgreSQL.
 * - In persist mode:
 *   1) Validates direct session-mode DB URI upfront (fail fast before external calls),
 *   2) Fetches & validates all CelesTrak catalogs outside any database lock,
 *   3) Acquires shared session advisory lock (key 20261211), verifies lock health,
 *      persists prepared deterministic records, and always releases lock & pool cleanly.
 */
export async function runWorkerIngestion(
  options: WorkerIngestionOptions = {},
): Promise<WorkerIngestionOutcome> {
  const dryRun = options.dryRun ?? false;
  const triggeredBy = options.triggeredBy ?? "github-actions";
  const referenceUtc = options.referenceUtc ?? new Date();
  const fetchFn = options.fetchFn ?? fetch;
  const fetchOptions = options.fetchOptions ?? DEFAULT_WORKER_FETCH_OPTIONS;
  const feedStore = createInitialFeedStore();

  if (dryRun) {
    logger.info({ triggeredBy, dryRun: true }, "Starting OIP worker ingestion dry-run");
    const catalog = await fetchAllCatalogs(fetchFn, referenceUtc, fetchOptions);
    const drySummary: RefreshSummary = {
      success: catalog.satellites.length > 0 || catalog.debris.length > 0,
      partial: catalog.feedReports.some((f) => f.status === "unavailable" || f.status === "error"),
      satellitesFetched: catalog.satellites.length,
      debrisFetched: catalog.debris.filter((d) => d.objectType === "DEBRIS").length,
      rocketBodiesFetched: catalog.debris.filter((d) => d.objectType === "ROCKET BODY").length,
      unknownFetched: catalog.debris.filter((d) => d.objectType === "UNKNOWN").length,
      rejectedRecords: catalog.rejectedRecords,
      errorMessage:
        catalog.satellites.length === 0 && catalog.debris.length === 0
          ? "All upstream feeds returned 0 valid records during dry-run."
          : undefined,
    };

    const prepared = buildHistoricalRecordsFromCatalog(catalog, referenceUtc);

    logger.info(
      {
        dryRun: true,
        summary: drySummary,
        feedReports: catalog.feedReports.map((f) => ({
          feedKey: f.feedKey,
          status: f.status,
          recordCount: f.recordCount,
          rejectedCount: f.rejectedCount,
          staleCount: f.staleCount,
          errorMessage: f.errorMessage ?? null,
        })),
      },
      "OIP worker ingestion dry-run completed",
    );

    return {
      mode: "dry_run",
      lockAcquired: false,
      skippedDueToLock: false,
      summary: drySummary,
      feedReports: catalog.feedReports,
      historicalCounts: {
        spaceObjectsPrepared: prepared.spaceObjects.length,
        tleHistoryPrepared: prepared.tleHistory.length,
        snapshotObjectsPrepared: prepared.snapshotObjects.length,
      },
    };
  }

  let validatedIngestUrl: string | null = null;
  if (!options.databaseAdapterFactory) {
    const ingestUrl =
      process.env.INGESTOR_DATABASE_URL?.trim() ||
      process.env.INGEST_TEST_DATABASE_URL?.trim() ||
      process.env.DATABASE_URL?.trim();

    if (!ingestUrl) {
      throw new Error(
        "Database ingestion requires INGESTOR_DATABASE_URL (or INGEST_TEST_DATABASE_URL / DATABASE_URL), or pass --dry-run.",
      );
    }

    const urlValidation = validateSessionDatabaseUrl(ingestUrl);
    if (!urlValidation.valid) {
      throw new Error(urlValidation.reason ?? "Invalid PostgreSQL connection URL.");
    }
    validatedIngestUrl = ingestUrl;
  }

  // Step 1-3: Fetch, validate orbital elements, and pre-stage deterministic data before holding DB lock
  const catalog = await fetchAllCatalogs(fetchFn, referenceUtc, fetchOptions);
  const preparedHistorical = buildHistoricalRecordsFromCatalog(catalog, referenceUtc);

  let backend: {
    pool: AdvisoryLockPool;
    storage: RefreshStorageAdapter;
    close: () => Promise<void>;
  };

  if (options.databaseAdapterFactory) {
    backend = await options.databaseAdapterFactory();
  } else {
    if (!process.env.DATABASE_URL?.trim() && validatedIngestUrl) {
      process.env.DATABASE_URL = validatedIngestUrl;
    }

    const [{ db, pool }, { createDrizzleStorageAdapter }] = await Promise.all([
      import("@workspace/db"),
      import("./drizzle-storage"),
    ]);

    const storage = createDrizzleStorageAdapter(db, {
      onPostIngestionLegacyCollisions: undefined,
    });

    backend = {
      pool,
      storage,
      close: () => pool.end(),
    };
  }

  try {
    // Step 4-6: Acquire shared session-level advisory lock strictly around persistence
    const lockOutcome = await withPgAdvisoryLock(
      backend.pool,
      OIP_INGESTION_LOCK_KEY,
      async (lockCtx) => {
        await lockCtx.assertLockHeld();
        logger.info({ triggeredBy }, "Acquired advisory lock; starting persisted OIP worker ingestion");
        const guardedStorage = guardStorageWithLock(backend.storage, lockCtx);
        return executeRefreshPipeline(
          triggeredBy,
          async () => catalog,
          guardedStorage,
          feedStore,
        );
      },
    );

    if (!lockOutcome.acquired) {
      logger.warn(
        { lockKey: OIP_INGESTION_LOCK_KEY },
        "Another OIP ingestion process holds the advisory lock; skipping overlapping run",
      );
      return {
        mode: "persist",
        lockAcquired: false,
        skippedDueToLock: true,
        summary: null,
        feedReports: Array.from(feedStore.values()),
        historicalCounts: null,
      };
    }

    const summary = lockOutcome.result ?? null;
    const reports = Array.from(feedStore.values());

    logger.info(
      {
        summary,
        feedReports: reports.map((f) => ({
          feedKey: f.feedKey,
          status: f.status,
          recordCount: f.recordCount,
          rejectedCount: f.rejectedCount,
          staleCount: f.staleCount,
          errorMessage: f.errorMessage ?? null,
        })),
      },
      "Persisted OIP worker ingestion run finished",
    );

    return {
      mode: "persist",
      lockAcquired: true,
      skippedDueToLock: false,
      summary,
      feedReports: reports,
      historicalCounts: {
        spaceObjectsPrepared: preparedHistorical.spaceObjects.length,
        tleHistoryPrepared: preparedHistorical.tleHistory.length,
        snapshotObjectsPrepared: preparedHistorical.snapshotObjects.length,
      },
    };
  } finally {
    await backend.close();
  }
}

export function parseWorkerCliArgs(argv: readonly string[]): {
  dryRun: boolean;
  triggeredBy: string;
} {
  const dryRun =
    argv.includes("--dry-run") ||
    process.env.INGEST_DRY_RUN === "true" ||
    process.env.INGEST_DRY_RUN === "1";

  const trigArg = argv.find((a) => a.startsWith("--triggered-by="));
  const triggeredBy = trigArg ? trigArg.slice("--triggered-by=".length).trim() || "github-actions" : "github-actions";

  return { dryRun, triggeredBy };
}
