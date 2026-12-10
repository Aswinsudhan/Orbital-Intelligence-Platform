import {
  db,
  satellitesTable,
  debrisTable,
  dataRefreshesTable,
  congestionHistoryTable,
  spaceObjectsTable,
  tleHistoryTable,
  congestionShellSnapshotsTable,
  anomalyEventsTable,
} from "@workspace/db";
import { desc, inArray } from "drizzle-orm";
import { fetchAllCatalogs, type FeedConnectionState, type FeedStatusReport } from "./celestrak";
import { detectDeterministicTleAnomalies, type DetectedAnomalyCandidate } from "./historical-service";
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

export const drizzleStorageAdapter: RefreshStorageAdapter = {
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

  async upsertSpaceObjectsBatch(chunk) {
    if (chunk.length === 0) return 0;
    let written = 0;
    try {
      await db.transaction(async (tx) => {
        await Promise.all(
          chunk.map((obj) =>
            tx
              .insert(spaceObjectsTable)
              .values({
                noradId: obj.noradId,
                alpha5Id: obj.alpha5Id,
                objectId: obj.objectId,
                name: obj.name,
                objectClass: obj.objectClass,
                orbitRegime: obj.orbitRegime,
                firstSeenAt: obj.seenAt,
                lastSeenAt: obj.seenAt,
                updatedAt: obj.seenAt,
              })
              .onConflictDoUpdate({
                target: spaceObjectsTable.noradId,
                set: {
                  alpha5Id: obj.alpha5Id,
                  objectId: obj.objectId,
                  name: obj.name,
                  objectClass: obj.objectClass,
                  orbitRegime: obj.orbitRegime,
                  lastSeenAt: obj.seenAt,
                  updatedAt: obj.seenAt,
                },
              }),
          ),
        );
      });
      written = chunk.length;
    } catch (batchErr) {
      logger.warn({ batchErr }, "space_objects batch transaction failed; isolating rows");
      for (const obj of chunk) {
        try {
          await db
            .insert(spaceObjectsTable)
            .values({
              noradId: obj.noradId,
              alpha5Id: obj.alpha5Id,
              objectId: obj.objectId,
              name: obj.name,
              objectClass: obj.objectClass,
              orbitRegime: obj.orbitRegime,
              firstSeenAt: obj.seenAt,
              lastSeenAt: obj.seenAt,
              updatedAt: obj.seenAt,
            })
            .onConflictDoUpdate({
              target: spaceObjectsTable.noradId,
              set: {
                alpha5Id: obj.alpha5Id,
                objectId: obj.objectId,
                name: obj.name,
                objectClass: obj.objectClass,
                orbitRegime: obj.orbitRegime,
                lastSeenAt: obj.seenAt,
                updatedAt: obj.seenAt,
              },
            });
          written++;
        } catch (rowErr) {
          logger.error({ rowErr, noradId: obj.noradId }, "Failed to upsert space_objects row");
        }
      }
    }
    return written;
  },

  async insertTleHistoryBatch(chunk) {
    if (chunk.length === 0) return 0;
    try {
      const inserted = await db.transaction(async (tx) =>
        tx
          .insert(tleHistoryTable)
          .values(chunk)
          .onConflictDoNothing({
            target: [tleHistoryTable.noradId, tleHistoryTable.contentHash],
          })
          .returning({ id: tleHistoryTable.id }),
      );
      return inserted.length;
    } catch (batchErr) {
      logger.warn({ batchErr }, "tle_history batch transaction failed; isolating rows");
      let insertedCount = 0;
      for (const item of chunk) {
        try {
          const rows = await db
            .insert(tleHistoryTable)
            .values(item)
            .onConflictDoNothing({
              target: [tleHistoryTable.noradId, tleHistoryTable.contentHash],
            })
            .returning({ id: tleHistoryTable.id });
          insertedCount += rows.length;
        } catch (rowErr) {
          logger.error({ rowErr, noradId: item.noradId }, "Failed to append tle_history row");
        }
      }
      return insertedCount;
    }
  },

  async recordCongestionShellSnapshots(rows) {
    if (rows.length === 0) return 0;
    const inserted = await db.transaction(async (tx) =>
      tx
        .insert(congestionShellSnapshotsTable)
        .values(rows)
        .onConflictDoNothing({
          target: [
            congestionShellSnapshotsTable.snapshotTime,
            congestionShellSnapshotsTable.shellLabel,
            congestionShellSnapshotsTable.orbitalRegime,
            congestionShellSnapshotsTable.methodologyVersion,
          ],
        })
        .returning({ id: congestionShellSnapshotsTable.id }),
    );
    return inserted.length;
  },

  async detectAndRecordAnomalies(noradIds, detectedAt) {
    if (noradIds.length === 0) return 0;
    let totalRecorded = 0;
    const CHUNK = 200;

    for (let i = 0; i < noradIds.length; i += CHUNK) {
      const subset = noradIds.slice(i, i + CHUNK);
      const historyRows = await db
        .select({
          id: tleHistoryTable.id,
          noradId: tleHistoryTable.noradId,
          epoch: tleHistoryTable.epoch,
          semiMajorAxisKm: tleHistoryTable.semiMajorAxisKm,
          eccentricity: tleHistoryTable.eccentricity,
          inclination: tleHistoryTable.inclination,
          bstar: tleHistoryTable.bstar,
        })
        .from(tleHistoryTable)
        .where(inArray(tleHistoryTable.noradId, subset))
        .orderBy(desc(tleHistoryTable.epoch), desc(tleHistoryTable.id));

      const grouped = new Map<number, typeof historyRows>();
      for (const row of historyRows) {
        const list = grouped.get(row.noradId) ?? [];
        if (list.length < 2) {
          list.push(row);
          grouped.set(row.noradId, list);
        }
      }

      const candidates: DetectedAnomalyCandidate[] = [];
      for (const list of grouped.values()) {
        if (list.length < 2) continue;
        // list[0] is latest epoch; list[1] is previous epoch
        candidates.push(...detectDeterministicTleAnomalies(list[1], list[0], detectedAt));
      }

      if (candidates.length > 0) {
        const inserted = await db.transaction(async (tx) =>
          tx
            .insert(anomalyEventsTable)
            .values(candidates)
            .onConflictDoNothing({
              target: [
                anomalyEventsTable.noradId,
                anomalyEventsTable.baselineTleHistoryId,
                anomalyEventsTable.comparisonTleHistoryId,
                anomalyEventsTable.anomalyType,
              ],
            })
            .returning({ id: anomalyEventsTable.id }),
        );
        totalRecorded += inserted.length;
      }
    }

    return totalRecorded;
  },

  async runPostIngestionAnalysis() {
    // Legacy current-state tables only; Phase 2 forbids persisting risk-engine.ts
    // Math.random()/heuristic outputs into append-only risk_assessments.
    await computeAllRiskScores();
    await detectCollisionEvents();
    logger.info(
      "Skipped historical risk_assessments persistence because risk-engine.ts uses unvalidated heuristics",
    );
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
