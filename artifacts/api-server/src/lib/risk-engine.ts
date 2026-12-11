import {
  db,
  satellitesTable,
  debrisTable,
  riskScoresTable,
  collisionEventsTable,
  tleHistoryTable,
  spaceObjectsTable,
} from "@workspace/db";
import { sql } from "drizzle-orm";
import { logger } from "./logger";
import {
  computeDeterministicObjectCongestion,
  type CongestionCatalogInput,
} from "./congestion-intelligence";
import { deriveOrbitalGeometry, validateTleLines } from "./orbital-validation";

/**
 * Derive physical spacecraft age in fractional years from international designator (`YYYY-NNNP`)
 * when available; returns null if launch year is unavailable (never substitutes TLE epoch age).
 */
function parseLaunchAgeYears(objectId: string | null | undefined, now: Date = new Date()): number | null {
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
export async function loadCatalogOrbitalElementsForCongestion(): Promise<{
  catalog: CongestionCatalogInput[];
  objectIdsByNorad: Map<number, string | null>;
}> {
  const objectIdsByNorad = new Map<number, string | null>();
  const byNorad = new Map<number, CongestionCatalogInput>();

  const latestTleRows = await db.execute<{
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

  // Fallback for any current-state satellite/debris without a tle_history row yet
  if (byNorad.size === 0) {
    const [satRows, debRows] = await Promise.all([
      db.select().from(satellitesTable),
      db.select().from(debrisTable),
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
 * Math.random() calls, leaving collision probability & close-approach frequency explicitly null
 * until Phase 2.3.3 physics conjunction screening is implemented.
 */
export async function computeAllRiskScores(): Promise<void> {
  logger.info("Computing deterministic congestion metrics for satellites");

  const now = new Date();
  const [satellites, { catalog, objectIdsByNorad }] = await Promise.all([
    db.select().from(satellitesTable).limit(2000),
    loadCatalogOrbitalElementsForCongestion(),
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

      await db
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

export async function detectCollisionEvents(): Promise<void> {
  logger.info("Detecting collision events");

  const satellites = await db.select().from(satellitesTable).limit(200);
  const debris = await db.select().from(debrisTable).limit(500);

  const newEvents: Array<{
    object1NoradId: number;
    object1Name: string;
    object2NoradId: number;
    object2Name: string;
    missDistanceKm: number;
    riskLevel: string;
    probability: number;
  }> = [];

  for (const sat of satellites) {
    if (sat.altitude === null) continue;

    const nearbyDebris = debris.filter((d) => {
      if (d.altitude === null) return false;
      const altDiff = Math.abs(d.altitude - (sat.altitude ?? 0));
      const incDiff = sat.inclination !== null && d.inclination !== null
        ? Math.abs(d.inclination - sat.inclination)
        : 999;
      return altDiff < 20 && incDiff < 10;
    });

    for (const d of nearbyDebris.slice(0, 3)) {
      if (d.altitude === null) continue;
      const altDiff = Math.abs(d.altitude - (sat.altitude ?? 0));
      const missDistance = Math.max(0.1, altDiff * 0.3 + Math.random() * 5);

      let riskLevel: string;
      let probability: number;
      if (missDistance < 0.5) { riskLevel = "critical"; probability = 0.8 + Math.random() * 0.2; }
      else if (missDistance < 2) { riskLevel = "high"; probability = 0.4 + Math.random() * 0.4; }
      else if (missDistance < 5) { riskLevel = "medium"; probability = 0.1 + Math.random() * 0.3; }
      else { riskLevel = "low"; probability = Math.random() * 0.1; }

      newEvents.push({
        object1NoradId: sat.noradId,
        object1Name: sat.name,
        object2NoradId: d.noradId,
        object2Name: d.name,
        missDistanceKm: Math.round(missDistance * 100) / 100,
        riskLevel,
        probability: Math.round(probability * 1000) / 1000,
      });
    }
  }

  if (newEvents.length > 0) {
    await db.delete(collisionEventsTable);
    await db.insert(collisionEventsTable).values(
      newEvents.slice(0, 500).map((e) => ({
        ...e,
        detectedAt: new Date(),
      }))
    );
  }

  logger.info({ count: newEvents.length }, "Collision event detection complete");
}
