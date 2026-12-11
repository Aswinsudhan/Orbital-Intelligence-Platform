import { db, satellitesTable, debrisTable, dataRefreshesTable } from "@workspace/db";
import { desc, inArray, sql } from "drizzle-orm";
import { fetchAllCatalogs, type FeedConnectionState, type FeedStatusReport } from "./celestrak";
import { createDrizzleStorageAdapter } from "./drizzle-storage";
import { detectCollisionEvents } from "./risk-engine";
import { logger } from "./logger";
import {
  buildFeedStatusSnapshot,
  computeUpdatedFeedReports,
  createInitialFeedStore,
  executeRefreshPipeline,
  type RefreshStorageAdapter,
  type RefreshSummary,
} from "./refresh-pipeline";

export { computeUpdatedFeedReports, executeRefreshPipeline, type RefreshStorageAdapter, type RefreshSummary };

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
  }
  schedulerIntervalMinutes = intervalMinutes;
  const ms = intervalMinutes * 60 * 1000;

  const tick = async () => {
    logger.info({ intervalMinutes }, "Auto-sync triggered by scheduler");
    nextRefreshAt = new Date(Date.now() + ms);
    await performDataRefresh("scheduler");
    nextRefreshAt = new Date(Date.now() + ms);
  };

  nextRefreshAt = new Date(Date.now() + ms);
  schedulerTimer = setInterval(tick, ms);
  logger.info({ intervalMinutes }, "Auto-sync scheduler started");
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

export const drizzleStorageAdapter: RefreshStorageAdapter = createDrizzleStorageAdapter(db, {
  onPostIngestionLegacyCollisions: detectCollisionEvents,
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
  if (isRefreshing) {
    return {
      success: false,
      satellitesFetched: 0,
      debrisFetched: 0,
      rocketBodiesFetched: 0,
      errorMessage: "Refresh already in progress",
    };
  }

  isRefreshing = true;
  logger.info({ triggeredBy }, "Starting data refresh from CelesTrak");

  try {
    const summary = await executeRefreshPipeline(
      triggeredBy,
      () => fetchAllCatalogs(),
      drizzleStorageAdapter,
      feedStatusStore,
      (date) => {
        lastRefreshAt = date;
      },
    );
    logger.info(summary, "Data refresh finished");
    return summary;
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    logger.error({ err }, "Data refresh failed unexpectedly");

    try {
      await drizzleStorageAdapter.logRefreshOutcome({
        status: "error",
        satellitesFetched: 0,
        debrisFetched: 0,
        rocketBodiesFetched: 0,
        errorMessage,
        triggeredBy,
      });
    } catch {}

    return {
      success: false,
      satellitesFetched: 0,
      debrisFetched: 0,
      rocketBodiesFetched: 0,
      errorMessage,
    };
  } finally {
    isRefreshing = false;
  }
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
