import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { desc, inArray, sql } from "drizzle-orm";
import * as schema from "@workspace/db/schema";
import {
  satellitesTable,
  debrisTable,
  riskScoresTable,
  dataRefreshesTable,
  congestionHistoryTable,
  spaceObjectsTable,
  tleHistoryTable,
  congestionShellSnapshotsTable,
  anomalyEventsTable,
} from "@workspace/db/schema";
import {
  computeDeterministicObjectCongestion,
  type CongestionCatalogInput,
} from "./congestion-intelligence";
import {
  detectDeterministicTleAnomalies,
  type DetectedAnomalyCandidate,
} from "./historical-service";
import { logger } from "./logger";
import { deriveOrbitalGeometry, validateTleLines } from "./orbital-validation";
import type { RefreshStorageAdapter } from "./refresh-pipeline";

export type OipDbClient = NodePgDatabase<typeof schema>;

export const SAFE_MULTIROW_UPSERT_SIZE = 400;

/**
 * Deduplicates incoming items by `noradId` (preserving the latest entry) and splits
 * them into safe sub-chunks so single multi-row INSERT ... ON CONFLICT DO UPDATE
 * statements neither hit PostgreSQL error 21000 nor exceed the 65,535 bind-param limit.
 */
export function dedupeAndSubchunkByNoradId<T extends { noradId: number }>(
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

/**
 * Derive physical spacecraft age in fractional years from international designator (`YYYY-NNNP`)
 * when available; returns null if launch year is unavailable (never substitutes TLE epoch age).
 */
export function parseLaunchAgeYears(
  objectId: string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!objectId || typeof objectId !== "string") return null;
  const m = objectId.trim().match(/^(\d{4})-/);
  if (!m) return null;
  const year = Number.parseInt(m[1], 10);
  if (!Number.isInteger(year) || year < 1957 || year > now.getUTCFullYear() + 1) return null;
  const midYearMs = Date.UTC(year, 6, 1);
  const ageYears = Math.max(0, (now.getTime() - midYearMs) / (365.25 * 86_400_000));
  return Number(ageYears.toFixed(2));
}

/**
 * Load genuine orbital elements for congestion analysis from `tle_history` + `space_objects`
 * (falling back to TLE line parsing when `tle_history` is unpopulated; never using instantaneous altitude).
 */
export async function loadCatalogOrbitalElementsForCongestionWithDb(
  dbClient: OipDbClient,
): Promise<{
  catalog: CongestionCatalogInput[];
  objectIdsByNorad: Map<number, string | null>;
}> {
  const objectIdsByNorad = new Map<number, string | null>();
  const byNorad = new Map<number, CongestionCatalogInput>();

  const latestTleRows = await dbClient.execute<{
    norad_id: number;
    object_id: string | null;
    object_class: string;
    orbit_regime: string;
    semi_major_axis_km: number;
    eccentricity: number;
    inclination: number;
    raan: number;
    perigee_altitude_km: number;
    apogee_altitude_km: number;
    mean_motion: number;
  }>(sql`
    SELECT DISTINCT ON (t.norad_id)
      t.norad_id,
      COALESCE(t.object_id, s.object_id) AS object_id,
      s.object_class,
      s.orbit_regime,
      t.semi_major_axis_km,
      t.eccentricity,
      t.inclination,
      t.raan,
      t.perigee_altitude_km,
      t.apogee_altitude_km,
      t.mean_motion
    FROM ${tleHistoryTable} t
    INNER JOIN ${spaceObjectsTable} s ON s.norad_id = t.norad_id
    ORDER BY t.norad_id, t.epoch DESC, t.id DESC
  `);

  for (const row of latestTleRows.rows) {
    objectIdsByNorad.set(row.norad_id, row.object_id);
    byNorad.set(row.norad_id, {
      noradId: row.norad_id,
      objectClass: row.object_class,
      orbitRegime: row.orbit_regime,
      semiMajorAxisKm: row.semi_major_axis_km,
      meanMotionRevPerDay: row.mean_motion,
      eccentricity: row.eccentricity,
      inclinationDeg: row.inclination,
      raanDeg: row.raan,
      perigeeAltitudeKm: row.perigee_altitude_km,
      apogeeAltitudeKm: row.apogee_altitude_km,
    });
  }

  if (byNorad.size === 0) {
    const [satRows, debRows] = await Promise.all([
      dbClient.select().from(satellitesTable),
      dbClient.select().from(debrisTable),
    ]);

    const addTleFallback = (
      noradId: number,
      objectClass: string,
      orbitRegime: string,
      tle1: string | null,
      tle2: string | null,
      inclination: number | null,
      eccentricity: number | null,
      raan: number | null,
    ) => {
      if (byNorad.has(noradId) || !tle1 || !tle2) return;
      const check = validateTleLines(tle1, tle2, noradId);
      if (!check.valid || !check.satrec) return;
      const geom = deriveOrbitalGeometry(check.satrec);
      if (!geom) return;
      byNorad.set(noradId, {
        noradId,
        objectClass,
        orbitRegime,
        semiMajorAxisKm: geom.semiMajorAxisKm,
        meanMotionRevPerDay: geom.meanMotionRevPerDay,
        eccentricity: eccentricity ?? geom.eccentricity,
        inclinationDeg: inclination ?? geom.inclinationDeg,
        raanDeg: raan ?? geom.raanDeg,
        perigeeAltitudeKm: geom.perigeeKm,
        apogeeAltitudeKm: geom.apogeeKm,
      });
    };

    for (const s of satRows) {
      addTleFallback(s.noradId, "PAYLOAD", s.orbitType, s.tle1, s.tle2, s.inclination, s.eccentricity, s.raan);
    }
    for (const d of debRows) {
      addTleFallback(d.noradId, d.objectType, "UNKNOWN", d.tle1, d.tle2, d.inclination, d.eccentricity, null);
    }
  }

  return { catalog: Array.from(byNorad.values()), objectIdsByNorad };
}

/**
 * Updates deterministic per-satellite congestion exposure in `risk_scores` without any
 * Math.random() calls or fabricated collision probabilities. Never writes to `risk_assessments`.
 */
export async function computeDeterministicRiskFactorsWithDb(dbClient: OipDbClient): Promise<void> {
  logger.info("Computing deterministic congestion metrics for satellites");

  const now = new Date();
  const [satellites, { catalog, objectIdsByNorad }] = await Promise.all([
    dbClient.select().from(satellitesTable).limit(2000),
    loadCatalogOrbitalElementsForCongestionWithDb(dbClient),
  ]);

  const catalogByNorad = new Map(catalog.map((c) => [c.noradId, c]));
  const targetInputs: CongestionCatalogInput[] = [];
  for (const sat of satellites) {
    const entry = catalogByNorad.get(sat.noradId);
    if (entry) targetInputs.push(entry);
  }

  const exposures = computeDeterministicObjectCongestion(targetInputs, catalog);

  for (const sat of satellites) {
    try {
      const exposure = exposures.get(sat.noradId);
      const nearbyDebrisCount = exposure?.nearbyDebrisCount ?? 0;
      const orbitCongestion = exposure?.orbitCongestionIndex ?? 0;
      const satelliteAge = parseLaunchAgeYears(objectIdsByNorad.get(sat.noradId), now);

      await dbClient
        .insert(riskScoresTable)
        .values({
          noradId: sat.noradId,
          name: sat.name,
          score: 0,
          category: "unavailable",
          nearbyDebrisCount,
          orbitCongestion,
          collisionProbability: null,
          satelliteAge,
          closeApproachFrequency: null,
          lastCalculated: now,
        })
        .onConflictDoUpdate({
          target: riskScoresTable.noradId,
          set: {
            name: sat.name,
            score: 0,
            category: "unavailable",
            nearbyDebrisCount,
            orbitCongestion,
            collisionProbability: null,
            satelliteAge,
            closeApproachFrequency: null,
            lastCalculated: now,
          },
        });
    } catch (err) {
      logger.error({ err, noradId: sat.noradId }, "Failed to store deterministic congestion factors");
    }
  }

  logger.info({ evaluated: satellites.length }, "Deterministic congestion computation complete");
}

export interface DrizzleStorageAdapterOptions {
  /**
   * Optional legacy hook executed after deterministic congestion factors.
   * The GitHub Actions worker intentionally omits legacy `detectCollisionEvents()`.
   */
  onPostIngestionLegacyCollisions?: () => Promise<void>;
}

/**
 * Reusable transactional RefreshStorageAdapter backed by Drizzle ORM and Neon PostgreSQL.
 * Enforces idempotent batch upserts, append-only `tle_history`, deduplicated `congestion_shell_snapshots`,
 * and suspected-only `anomaly_events` without modifying `risk_assessments` or `model_predictions`.
 */
export function createDrizzleStorageAdapter(
  dbClient: OipDbClient,
  options: DrizzleStorageAdapterOptions = {},
): RefreshStorageAdapter {
  return {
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
          await dbClient.transaction(async (tx) => {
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
              await dbClient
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
          await dbClient.transaction(async (tx) => {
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
              await dbClient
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
      await dbClient.insert(congestionHistoryTable).values({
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
          await dbClient.transaction(async (tx) => {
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
              await dbClient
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
        const inserted = await dbClient.transaction(async (tx) =>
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
            const rows = await dbClient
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
      const inserted = await dbClient.transaction(async (tx) =>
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
        const historyRows = await dbClient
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
          candidates.push(...detectDeterministicTleAnomalies(list[1], list[0], detectedAt));
        }

        if (candidates.length > 0) {
          const inserted = await dbClient.transaction(async (tx) =>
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
      await computeDeterministicRiskFactorsWithDb(dbClient);
      if (options.onPostIngestionLegacyCollisions) {
        await options.onPostIngestionLegacyCollisions();
      }
      logger.info(
        "Skipped historical risk_assessments persistence because SGP4 conjunction screening is deferred to Phase 2.3.3",
      );
    },

    async logRefreshOutcome(entry) {
      await dbClient.insert(dataRefreshesTable).values({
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
}
