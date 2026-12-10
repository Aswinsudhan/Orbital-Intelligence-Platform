import {
  DEBRIS_GROUPS,
  SATELLITE_GROUPS,
  feedKeyForGroup,
  type CatalogFetchResult,
  type FeedConnectionState,
  type FeedStatusReport,
} from "./celestrak";
import { logger } from "./logger";

export const STALE_FEED_THRESHOLD_MS = 24 * 60 * 60 * 1000;

export interface RefreshSummary {
  success: boolean;
  partial?: boolean;
  satellitesFetched: number;
  debrisFetched: number;
  rocketBodiesFetched: number;
  rejectedRecords?: number;
  errorMessage?: string;
}

export interface RefreshStorageAdapter {
  upsertSatelliteBatch: (chunk: CatalogFetchResult["satellites"]) => Promise<number>;
  upsertDebrisBatch: (chunk: CatalogFetchResult["debris"]) => Promise<{ debris: number; rocketBodies: number }>;
  recordCongestionSnapshot: (counts: {
    totalObjects: number;
    satellites: number;
    debris: number;
    rocketBodies: number;
  }) => Promise<void>;
  runPostIngestionAnalysis: () => Promise<void>;
  logRefreshOutcome: (entry: {
    status: "success" | "partial" | "error";
    satellitesFetched: number;
    debrisFetched: number;
    rocketBodiesFetched: number;
    errorMessage?: string;
    triggeredBy: string;
  }) => Promise<void>;
}

export function createInitialFeedStore(): Map<string, FeedStatusReport> {
  const store = new Map<string, FeedStatusReport>();
  for (const group of [...SATELLITE_GROUPS, ...DEBRIS_GROUPS]) {
    const feedKey = feedKeyForGroup(group);
    store.set(feedKey, {
      feedKey,
      group,
      status: "unavailable",
      lastAttemptAt: "",
      lastSuccessAt: null,
      recordCount: 0,
      rejectedCount: 0,
      staleCount: 0,
      errorMessage: "Not synced since server start",
    });
  }
  return store;
}

/**
 * Pure helper to merge new feed fetch reports with prior timestamps and apply staleness checks.
 */
export function computeUpdatedFeedReports(
  incoming: FeedStatusReport[],
  previous: Map<string, FeedStatusReport>,
  now: Date = new Date(),
  staleThresholdMs: number = STALE_FEED_THRESHOLD_MS,
): Map<string, FeedStatusReport> {
  const next = new Map(previous);

  for (const report of incoming) {
    const prev = next.get(report.feedKey);
    const lastSuccessAt = report.lastSuccessAt ?? prev?.lastSuccessAt ?? null;
    let status: FeedConnectionState = report.status;

    if (status === "connected" && lastSuccessAt) {
      const ageMs = now.getTime() - new Date(lastSuccessAt).getTime();
      if (Number.isFinite(ageMs) && ageMs > staleThresholdMs) {
        status = "stale";
      }
    }

    next.set(report.feedKey, {
      ...report,
      status,
      lastSuccessAt,
    });
  }

  return next;
}

export function buildFeedStatusSnapshot(
  store: Map<string, FeedStatusReport>,
  now: Date = new Date(),
  lastKnownDbRefreshAt: Date | null = null,
  staleThresholdMs: number = STALE_FEED_THRESHOLD_MS,
): {
  dataSourceStatus: Record<string, FeedConnectionState>;
  feedDetails: FeedStatusReport[];
} {
  const dataSourceStatus: Record<string, FeedConnectionState> = {};
  const feedDetails: FeedStatusReport[] = [];

  for (const [feedKey, report] of store.entries()) {
    let status: FeedConnectionState = report.status;

    if (report.lastSuccessAt) {
      const ageMs = now.getTime() - new Date(report.lastSuccessAt).getTime();
      if (status === "connected" && Number.isFinite(ageMs) && ageMs > staleThresholdMs) {
        status = "stale";
      }
    } else if (!report.lastAttemptAt && lastKnownDbRefreshAt) {
      const ageMs = now.getTime() - lastKnownDbRefreshAt.getTime();
      status = Number.isFinite(ageMs) && ageMs > staleThresholdMs ? "stale" : "unavailable";
    }

    dataSourceStatus[feedKey] = status;
    feedDetails.push({
      ...report,
      status,
    });
  }

  return { dataSourceStatus, feedDetails };
}

/**
 * Execute catalog refresh cleanly with injected fetcher/storage for testability.
 * Preserves existing valid stored records whenever upstream feeds fail or return 0 valid objects.
 */
export async function executeRefreshPipeline(
  triggeredBy: string,
  fetcher: () => Promise<CatalogFetchResult>,
  storage: RefreshStorageAdapter,
  feedStore: Map<string, FeedStatusReport>,
  onSuccessTimestamp?: (date: Date) => void,
): Promise<RefreshSummary> {
  const catalog = await fetcher();
  const updatedFeeds = computeUpdatedFeedReports(catalog.feedReports, feedStore);
  for (const [k, v] of updatedFeeds.entries()) {
    feedStore.set(k, v);
  }

  const failedFeeds = catalog.feedReports.filter(
    (f) => f.status === "unavailable" || f.status === "error",
  );

  // Never delete or overwrite existing valid stored data if all feeds failed
  if (catalog.satellites.length === 0 && catalog.debris.length === 0) {
    const errorMessage =
      failedFeeds.length > 0
        ? `Upstream feeds unavailable (${failedFeeds.map((f) => f.group).join(", ")}); retained existing stored data.`
        : "No valid orbital records returned; retained existing stored data.";

    await storage.logRefreshOutcome({
      status: "error",
      satellitesFetched: 0,
      debrisFetched: 0,
      rocketBodiesFetched: 0,
      errorMessage,
      triggeredBy,
    });

    return {
      success: false,
      satellitesFetched: 0,
      debrisFetched: 0,
      rocketBodiesFetched: 0,
      rejectedRecords: catalog.rejectedRecords,
      errorMessage,
    };
  }

  const BATCH_SIZE = 50;
  let satellitesFetched = 0;
  for (let i = 0; i < catalog.satellites.length; i += BATCH_SIZE) {
    const chunk = catalog.satellites.slice(i, i + BATCH_SIZE);
    satellitesFetched += await storage.upsertSatelliteBatch(chunk);
  }

  let debrisFetched = 0;
  let rocketBodiesFetched = 0;
  for (let i = 0; i < catalog.debris.length; i += BATCH_SIZE) {
    const chunk = catalog.debris.slice(i, i + BATCH_SIZE);
    const counts = await storage.upsertDebrisBatch(chunk);
    debrisFetched += counts.debris;
    rocketBodiesFetched += counts.rocketBodies;
  }

  await storage.recordCongestionSnapshot({
    totalObjects: satellitesFetched + catalog.debris.length,
    satellites: satellitesFetched,
    debris: debrisFetched,
    rocketBodies: rocketBodiesFetched,
  });

  try {
    await storage.runPostIngestionAnalysis();
  } catch (analysisErr) {
    logger.error({ analysisErr }, "Post-ingestion risk/collision analysis encountered an error");
  }

  onSuccessTimestamp?.(new Date());
  const isPartial = failedFeeds.length > 0;
  const partialMessage = isPartial
    ? `Partial feed failure: ${failedFeeds.map((f) => f.group).join(", ")}`
    : undefined;

  await storage.logRefreshOutcome({
    status: isPartial ? "partial" : "success",
    satellitesFetched,
    debrisFetched,
    rocketBodiesFetched,
    errorMessage: partialMessage,
    triggeredBy,
  });

  return {
    success: true,
    partial: isPartial,
    satellitesFetched,
    debrisFetched,
    rocketBodiesFetched,
    rejectedRecords: catalog.rejectedRecords,
    errorMessage: partialMessage,
  };
}
