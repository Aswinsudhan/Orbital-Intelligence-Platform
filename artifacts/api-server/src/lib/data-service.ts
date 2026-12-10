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
import { desc, inArray, sql } from "drizzle-orm";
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

const SAFE_MULTIROW_UPSERT_SIZE = 400;

/**
 * Deduplicates incoming items by `noradId` (preserving the latest entry) and splits
 * them into safe sub-chunks so single multi-row INSERT ... ON CONFLICT DO UPDATE
 * statements neither hit PostgreSQL error 21000 nor exceed the 65,535 bind-param limit.
 */
function dedupeAndSubchunkByNoradId<T extends { noradId: number }>(
  items: readonly T[],
  maxRows: number = SAFE_MULTIROW_UPSERT_SIZE,
): { deduplicated: T[]; subchunks: T[][] } {
  const byNorad = new Map<number, T>();
  for (const item of items) {
    byNorad.set(item.noradId, item);
  }
  const deduplicated = Array.from(byNorad.values());
  const subchunks: T[][] = [];
  for (let i = 0; i < deduplicated.length; i += maxRows) {
    subchunks.push(deduplicated.slice(i, i + maxRows));
  }
  return { deduplicated, subchunks };
}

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

export const drizzleStorageAdapter: RefreshStorageAdapter = {
  async upsertSatelliteBatch(chunk) {
    if (chunk.length === 0) return 0;
    const { subchunks } = dedupeAndSubchunkByNoradId(chunk);
    let written = 0;

    for (const subchunk of subchunks) {
      const now = new Date();
      const values = subchunk.map((sat) => ({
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
        lastUpdated: now,
      }));

      try {
        await db.transaction(async (tx) => {
          await tx
            .insert(satellitesTable)
            .values(values)
            .onConflictDoUpdate({
              target: satellitesTable.noradId,
              set: {
                name: sql`excluded.name`,
                orbitType: sql`excluded.orbit_type`,
                altitude: sql`excluded.altitude`,
                inclination: sql`excluded.inclination`,
                velocity: sql`excluded.velocity`,
                eccentricity: sql`excluded.eccentricity`,
                raan: sql`excluded.raan`,
                epoch: sql`excluded.epoch`,
                tle1: sql`excluded.tle1`,
                tle2: sql`excluded.tle2`,
                lastUpdated: sql`excluded.last_updated`,
              },
            });
        });
        written += values.length;
      } catch (batchErr) {
        logger.warn({ batchErr }, "Satellite batch transaction failed; isolating individual records");
        for (const row of values) {
          try {
            await db
              .insert(satellitesTable)
              .values(row)
              .onConflictDoUpdate({
                target: satellitesTable.noradId,
                set: {
                  name: row.name,
                  orbitType: row.orbitType,
                  altitude: row.altitude,
                  inclination: row.inclination,
                  velocity: row.velocity,
                  eccentricity: row.eccentricity,
                  raan: row.raan,
                  epoch: row.epoch,
                  tle1: row.tle1,
                  tle2: row.tle2,
                  lastUpdated: row.lastUpdated,
                },
              });
            written++;
          } catch (rowErr) {
            logger.error({ rowErr, noradId: row.noradId }, "Failed to upsert individual satellite record");
          }
        }
      }
    }

    return written;
  },

  async upsertDebrisBatch(chunk) {
    if (chunk.length === 0) return { debris: 0, rocketBodies: 0, unknown: 0 };
    const { subchunks } = dedupeAndSubchunkByNoradId(chunk);
    let debris = 0;
    let rocketBodies = 0;
    let unknown = 0;

    const tallyClass = (objectType: string) => {
      const upper = (objectType || "").trim().toUpperCase();
      if (upper === "DEBRIS") debris++;
      else if (upper === "ROCKET BODY") rocketBodies++;
      else unknown++;
    };

    for (const subchunk of subchunks) {
      const now = new Date();
      const values = subchunk.map((d) => ({
        noradId: d.noradId,
        name: d.name,
        objectType: d.objectType,
        altitude: d.altitude,
        inclination: d.inclination,
        eccentricity: d.eccentricity,
        epoch: d.epoch,
        tle1: d.tle1,
        tle2: d.tle2,
        lastUpdated: now,
      }));

      try {
        await db.transaction(async (tx) => {
          await tx
            .insert(debrisTable)
            .values(values)
            .onConflictDoUpdate({
              target: debrisTable.noradId,
              set: {
                name: sql`excluded.name`,
                objectType: sql`excluded.object_type`,
                altitude: sql`excluded.altitude`,
                inclination: sql`excluded.inclination`,
                eccentricity: sql`excluded.eccentricity`,
                epoch: sql`excluded.epoch`,
                tle1: sql`excluded.tle1`,
                tle2: sql`excluded.tle2`,
                lastUpdated: sql`excluded.last_updated`,
              },
            });
        });
        for (const row of values) tallyClass(row.objectType);
      } catch (batchErr) {
        logger.warn({ batchErr }, "Debris batch transaction failed; isolating individual records");
        for (const row of values) {
          try {
            await db
              .insert(debrisTable)
              .values(row)
              .onConflictDoUpdate({
                target: debrisTable.noradId,
                set: {
                  name: row.name,
                  objectType: row.objectType,
                  altitude: row.altitude,
                  inclination: row.inclination,
                  eccentricity: row.eccentricity,
                  epoch: row.epoch,
                  tle1: row.tle1,
                  tle2: row.tle2,
                  lastUpdated: row.lastUpdated,
                },
              });
            tallyClass(row.objectType);
          } catch (rowErr) {
            logger.error({ rowErr, noradId: row.noradId }, "Failed to upsert individual debris record");
          }
        }
      }
    }

    return { debris, rocketBodies, unknown };
  },

  async recordCongestionSnapshot(counts) {
    await db.insert(congestionHistoryTable).values({
      ...counts,
      recordedAt: new Date(),
    });
  },

  async upsertSpaceObjectsBatch(chunk) {
    if (chunk.length === 0) return 0;
    const { subchunks } = dedupeAndSubchunkByNoradId(chunk);
    let written = 0;

    for (const subchunk of subchunks) {
      const values = subchunk.map((obj) => ({
        noradId: obj.noradId,
        alpha5Id: obj.alpha5Id,
        objectId: obj.objectId,
        name: obj.name,
        objectClass: obj.objectClass,
        orbitRegime: obj.orbitRegime,
        firstSeenAt: obj.seenAt,
        lastSeenAt: obj.seenAt,
        updatedAt: obj.seenAt,
      }));

      try {
        await db.transaction(async (tx) => {
          await tx
            .insert(spaceObjectsTable)
            .values(values)
            .onConflictDoUpdate({
              target: spaceObjectsTable.noradId,
              set: {
                alpha5Id: sql`excluded.alpha5_id`,
                objectId: sql`excluded.object_id`,
                name: sql`excluded.name`,
                objectClass: sql`excluded.object_class`,
                orbitRegime: sql`excluded.orbit_regime`,
                lastSeenAt: sql`excluded.last_seen_at`,
                updatedAt: sql`excluded.updated_at`,
              },
            });
        });
        written += values.length;
      } catch (batchErr) {
        logger.warn({ batchErr }, "space_objects batch transaction failed; isolating rows");
        for (const row of values) {
          try {
            await db
              .insert(spaceObjectsTable)
              .values(row)
              .onConflictDoUpdate({
                target: spaceObjectsTable.noradId,
                set: {
                  alpha5Id: row.alpha5Id,
                  objectId: row.objectId,
                  name: row.name,
                  objectClass: row.objectClass,
                  orbitRegime: row.orbitRegime,
                  lastSeenAt: row.lastSeenAt,
                  updatedAt: row.updatedAt,
                },
              });
            written++;
          } catch (rowErr) {
            logger.error({ rowErr, noradId: row.noradId }, "Failed to upsert space_objects row");
          }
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
