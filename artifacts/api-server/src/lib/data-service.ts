import { db, satellitesTable, debrisTable, dataRefreshesTable, congestionHistoryTable } from "@workspace/db";
import { fetchAllCatalogs, type FeedConnectionState, type FeedStatusReport } from "./celestrak";
import { computeAllRiskScores, detectCollisionEvents } from "./risk-engine";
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

const drizzleStorageAdapter: RefreshStorageAdapter = {
  async upsertSatelliteBatch(chunk) {
    let written = 0;
    try {
      await db.transaction(async (tx) => {
        await Promise.all(
          chunk.map((sat) =>
            tx
              .insert(satellitesTable)
              .values({
                noradId: sat.noradId,
                name: sat.name,
                orbitType: sat.orbitType,
                altitude: sat.altitude,
                inclination: sat.inclination,
                velocity: sat.velocity,
                eccentricity: sat.eccentricity,
                raan: sat.raan,
                epoch: sat.epoch,
                tle1: sat.tle1,
                tle2: sat.tle2,
                lastUpdated: new Date(),
              })
              .onConflictDoUpdate({
                target: satellitesTable.noradId,
                set: {
                  name: sat.name,
                  orbitType: sat.orbitType,
                  altitude: sat.altitude,
                  inclination: sat.inclination,
                  velocity: sat.velocity,
                  eccentricity: sat.eccentricity,
                  raan: sat.raan,
                  epoch: sat.epoch,
                  tle1: sat.tle1,
                  tle2: sat.tle2,
                  lastUpdated: new Date(),
                },
              }),
          ),
        );
      });
      written = chunk.length;
    } catch (batchErr) {
      logger.warn({ batchErr }, "Satellite batch transaction failed; isolating individual records");
      for (const sat of chunk) {
        try {
          await db
            .insert(satellitesTable)
            .values({
              noradId: sat.noradId,
              name: sat.name,
              orbitType: sat.orbitType,
              altitude: sat.altitude,
              inclination: sat.inclination,
              velocity: sat.velocity,
              eccentricity: sat.eccentricity,
              raan: sat.raan,
              epoch: sat.epoch,
              tle1: sat.tle1,
              tle2: sat.tle2,
              lastUpdated: new Date(),
            })
            .onConflictDoUpdate({
              target: satellitesTable.noradId,
              set: {
                name: sat.name,
                orbitType: sat.orbitType,
                altitude: sat.altitude,
                inclination: sat.inclination,
                velocity: sat.velocity,
                eccentricity: sat.eccentricity,
                raan: sat.raan,
                epoch: sat.epoch,
                tle1: sat.tle1,
                tle2: sat.tle2,
                lastUpdated: new Date(),
              },
            });
          written++;
        } catch (rowErr) {
          logger.error({ rowErr, noradId: sat.noradId }, "Failed to upsert individual satellite record");
        }
      }
    }
    return written;
  },

  async upsertDebrisBatch(chunk) {
    let debris = 0;
    let rocketBodies = 0;
    try {
      await db.transaction(async (tx) => {
        await Promise.all(
          chunk.map((d) =>
            tx
              .insert(debrisTable)
              .values({
                noradId: d.noradId,
                name: d.name,
                objectType: d.objectType,
                altitude: d.altitude,
                inclination: d.inclination,
                eccentricity: d.eccentricity,
                epoch: d.epoch,
                tle1: d.tle1,
                tle2: d.tle2,
                lastUpdated: new Date(),
              })
              .onConflictDoUpdate({
                target: debrisTable.noradId,
                set: {
                  name: d.name,
                  objectType: d.objectType,
                  altitude: d.altitude,
                  inclination: d.inclination,
                  eccentricity: d.eccentricity,
                  epoch: d.epoch,
                  tle1: d.tle1,
                  tle2: d.tle2,
                  lastUpdated: new Date(),
                },
              }),
          ),
        );
      });
      for (const d of chunk) {
        if (d.objectType === "DEBRIS") debris++;
        else if (d.objectType === "ROCKET BODY") rocketBodies++;
      }
    } catch (batchErr) {
      logger.warn({ batchErr }, "Debris batch transaction failed; isolating individual records");
      for (const d of chunk) {
        try {
          await db
            .insert(debrisTable)
            .values({
              noradId: d.noradId,
              name: d.name,
              objectType: d.objectType,
              altitude: d.altitude,
              inclination: d.inclination,
              eccentricity: d.eccentricity,
              epoch: d.epoch,
              tle1: d.tle1,
              tle2: d.tle2,
              lastUpdated: new Date(),
            })
            .onConflictDoUpdate({
              target: debrisTable.noradId,
              set: {
                name: d.name,
                objectType: d.objectType,
                altitude: d.altitude,
                inclination: d.inclination,
                eccentricity: d.eccentricity,
                epoch: d.epoch,
                tle1: d.tle1,
                tle2: d.tle2,
                lastUpdated: new Date(),
              },
            });
          if (d.objectType === "DEBRIS") debris++;
          else if (d.objectType === "ROCKET BODY") rocketBodies++;
        } catch (rowErr) {
          logger.error({ rowErr, noradId: d.noradId }, "Failed to upsert individual debris record");
        }
      }
    }
    return { debris, rocketBodies };
  },

  async recordCongestionSnapshot(counts) {
    await db.insert(congestionHistoryTable).values({
      ...counts,
      recordedAt: new Date(),
    });
  },

  async runPostIngestionAnalysis() {
    await computeAllRiskScores();
    await detectCollisionEvents();
  },

  async logRefreshOutcome(entry) {
    await db.insert(dataRefreshesTable).values({
      status: entry.status,
      satellitesFetched: entry.satellitesFetched,
      debrisFetched: entry.debrisFetched,
      rocketBodiesFetched: entry.rocketBodiesFetched,
      errorMessage: entry.errorMessage,
      triggeredBy: entry.triggeredBy,
      completedAt: new Date(),
    });
  },
};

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
