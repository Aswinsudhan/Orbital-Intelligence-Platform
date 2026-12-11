import { fetchAllCatalogs, type FetchCatalogsOptions } from "./celestrak";
import { logger } from "./logger";
import {
  OIP_INGESTION_LOCK_KEY,
  withPgAdvisoryLock,
  type AdvisoryLockPool,
} from "./advisory-lock";
import {
  buildHistoricalRecordsFromCatalog,
  createInitialFeedStore,
  executeRefreshPipeline,
  type RefreshStorageAdapter,
  type RefreshSummary,
} from "./refresh-pipeline";
import type { FeedStatusReport } from "./celestrak";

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

export interface DatabaseUrlValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Validates that a PostgreSQL connection string is syntactically valid and points to a
 * direct/session-mode endpoint (rejecting Neon `-pooler` transaction-pooling hostnames),
 * returning strictly sanitized error messages with zero credentials or full URLs exposed.
 */
export function validateSessionDatabaseUrl(
  rawUrl: string | null | undefined,
): DatabaseUrlValidationResult {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    return {
      valid: false,
      reason: "Database ingestion URL is missing or empty; provide a direct PostgreSQL URI.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      reason: "Malformed PostgreSQL connection URL; expected a valid postgres:// or postgresql:// URI.",
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    return {
      valid: false,
      reason: "Unsupported database URL scheme; expected postgres:// or postgresql://.",
    };
  }

  const host = parsed.hostname.trim().toLowerCase();
  if (!host) {
    return {
      valid: false,
      reason: "Malformed PostgreSQL connection URL: missing hostname.",
    };
  }

  const isNeonPooler = host.includes("-pooler.") || host.endsWith("-pooler");
  const hasPgBouncerParam = parsed.searchParams.get("pgbouncer")?.toLowerCase() === "true";
  if (isNeonPooler || hasPgBouncerParam) {
    return {
      valid: false,
      reason:
        "Transaction-pooled PostgreSQL connections ('-pooler' / pgbouncer) are rejected; provide a direct/unpooled session-mode connection string so pg_try_advisory_lock remains pinned to one session.",
    };
  }

  return { valid: true };
}

export const DEFAULT_WORKER_FETCH_OPTIONS: FetchCatalogsOptions = {
  concurrency: 1,
  interGroupDelayMs: 350,
  sequentialFormats: true,
  maxRetries: 2,
  retryBaseDelayMs: 2000,
};

/**
 * Executes a single isolated OIP orbital catalog ingestion cycle.
 * - In dry-run mode: fetches and validates catalogs without connecting to PostgreSQL.
 * - In persist mode: acquires a session-level PostgreSQL advisory lock, runs `executeRefreshPipeline`,
 *   updates deterministic congestion indices ONLY (never invoking legacy `detectCollisionEvents()`),
 *   and preserves all append-only historical guarantees.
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

  let backend: {
    pool: AdvisoryLockPool;
    storage: RefreshStorageAdapter;
    close: () => Promise<void>;
  };

  if (options.databaseAdapterFactory) {
    backend = await options.databaseAdapterFactory();
  } else {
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

    if (!process.env.DATABASE_URL?.trim()) {
      process.env.DATABASE_URL = ingestUrl;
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
    const lockOutcome = await withPgAdvisoryLock(
      backend.pool,
      OIP_INGESTION_LOCK_KEY,
      async () => {
        logger.info({ triggeredBy }, "Acquired advisory lock; starting persisted OIP worker ingestion");
        return executeRefreshPipeline(
          triggeredBy,
          () => fetchAllCatalogs(fetchFn, referenceUtc, fetchOptions),
          backend.storage,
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
      historicalCounts: null,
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
