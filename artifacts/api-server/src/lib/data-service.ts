import { db, satellitesTable, debrisTable, dataRefreshesTable } from "@workspace/db";
import { desc, inArray, sql } from "drizzle-orm";
import { type FeedConnectionState, type FeedStatusReport } from "./celestrak";
import { createDrizzleStorageAdapter } from "./drizzle-storage";
import { logger } from "./logger";
import {
  buildFeedStatusSnapshot,
  computeUpdatedFeedReports,
  createInitialFeedStore,
  executeRefreshPipeline,
  type RefreshStorageAdapter,
  type RefreshSummary,
} from "./refresh-pipeline";

// Retained for existing test suites (`phase1.test.ts`, `phase2.test.ts`); Render routes never call `executeRefreshPipeline`.
export { computeUpdatedFeedReports, executeRefreshPipeline, type RefreshStorageAdapter, type RefreshSummary };

export const RENDER_INGESTION_DISABLED_REASON =
  "Catalog ingestion is disabled on the Render API; CelesTrak ingestion is delegated exclusively to the GitHub Actions ingestion worker.";

let isRefreshing = false;
let lastRefreshAt: Date | null = null;
let nextRefreshAt: Date | null = null;
let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let schedulerIntervalMinutes = 30;

const feedStatusStore = createInitialFeedStore();

export function getTruthfulFeedStatuses(
  now: Date = new Date(),
  lastKnownDbRefreshAt: Date | null = lastRefreshAt,
): {
  dataSourceStatus: Record<string, FeedConnectionState>;
  feedDetails: FeedStatusReport[];
} {
  return buildFeedStatusSnapshot(feedStatusStore, now, lastKnownDbRefreshAt);
}

export function getRefreshState() {
  return {
    isRefreshing,
    lastRefreshAt,
    nextRefreshAt,
    schedulerRunning: schedulerTimer !== null,
    schedulerIntervalMinutes,
  };
}

export function startScheduler(intervalMinutes: number) {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  schedulerIntervalMinutes = intervalMinutes;
  nextRefreshAt = null;
  logger.warn(
    { intervalMinutes },
    "Ignored Render auto-sync scheduler start; CelesTrak ingestion is handled exclusively by the GitHub Actions worker",
  );
}

export function stopScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  nextRefreshAt = null;
  logger.info("Auto-sync scheduler stopped");
}

export function setNextRefresh(date: Date) {
  nextRefreshAt = date;
}

// Retained for live DB integration tests (`live-postgres.integration.ts`); Render ingestion paths never invoke this adapter.
export const drizzleStorageAdapter: RefreshStorageAdapter = createDrizzleStorageAdapter(db, {
  onPostIngestionLegacyCollisions: undefined,
});

export interface CatalogObjectCounts {
  satelliteCount: number;
  debrisCount: number;
  rocketBodyCount: number;
  unknownCount: number;
  totalCatalogObjects: number;
}

/**
 * Authoritative 4-class catalog count across satellites (PAYLOAD) and non-overlapping debris rows.
 * Invariant: totalCatalogObjects = satelliteCount + debrisCount + rocketBodyCount + unknownCount.
 */
export async function getCatalogObjectCounts(): Promise<CatalogObjectCounts> {
  const [satRows, nonPayloadRows] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(satellitesTable),
    db
      .select({
        objectType: debrisTable.objectType,
        count: sql<number>`count(*)::int`,
      })
      .from(debrisTable)
      .where(
        sql`NOT EXISTS (SELECT 1 FROM ${satellitesTable} s WHERE s.norad_id = ${debrisTable.noradId})`,
      )
      .groupBy(debrisTable.objectType),
  ]);

  const satelliteCount = satRows[0]?.count ?? 0;
  let debrisCount = 0;
  let rocketBodyCount = 0;
  let unknownCount = 0;

  for (const row of nonPayloadRows) {
    const cls = (row.objectType || "").trim().toUpperCase();
    if (cls === "DEBRIS") debrisCount += row.count;
    else if (cls === "ROCKET BODY") rocketBodyCount += row.count;
    else if (cls === "UNKNOWN") unknownCount += row.count;
    else if (cls !== "PAYLOAD") unknownCount += row.count;
  }

  return {
    satelliteCount,
    debrisCount,
    rocketBodyCount,
    unknownCount,
    totalCatalogObjects: satelliteCount + debrisCount + rocketBodyCount + unknownCount,
  };
}

export async function performDataRefresh(triggeredBy = "scheduler"): Promise<RefreshSummary> {
  logger.warn(
    { triggeredBy },
    "Rejected Render catalog refresh request; CelesTrak ingestion is delegated exclusively to the GitHub Actions worker",
  );
  return {
    success: false,
    satellitesFetched: 0,
    debrisFetched: 0,
    rocketBodiesFetched: 0,
    unknownFetched: 0,
    errorMessage: RENDER_INGESTION_DISABLED_REASON,
  };
}

export async function hydrateSchedulerStateFromDb(): Promise<Date | null> {
  try {
    const latest = await db
      .select({ completedAt: dataRefreshesTable.completedAt })
      .from(dataRefreshesTable)
      .where(inArray(dataRefreshesTable.status, ["success", "partial"]))
      .orderBy(desc(dataRefreshesTable.completedAt))
      .limit(1);
    if (latest[0]?.completedAt) {
      lastRefreshAt = new Date(latest[0].completedAt);
      return lastRefreshAt;
    }
  } catch (err) {
    logger.warn({ err }, "Could not hydrate scheduler state from PostgreSQL");
  }
  return null;
}
