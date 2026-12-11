import { db, satellitesTable, debrisTable, collisionEventsTable } from "@workspace/db";
import { logger } from "./logger";
import type { CongestionCatalogInput } from "./congestion-intelligence";
import {
  computeDeterministicRiskFactorsWithDb,
  loadCatalogOrbitalElementsForCongestionWithDb,
} from "./drizzle-storage";

/**
 * Load genuine orbital elements for congestion analysis from `tle_history` + `space_objects`
 * (falling back to TLE line parsing when `tle_history` is unpopulated; never using instantaneous altitude).
 */
export async function loadCatalogOrbitalElementsForCongestion(): Promise<{
  catalog: CongestionCatalogInput[];
  objectIdsByNorad: Map<number, string | null>;
}> {
  return loadCatalogOrbitalElementsForCongestionWithDb(db);
}

/**
 * Updates deterministic per-satellite congestion exposure in `risk_scores` without any
 * Math.random() calls, leaving collision probability & close-approach frequency explicitly null
 * until Phase 2.3.3 physics conjunction screening is implemented.
 */
export async function computeAllRiskScores(): Promise<void> {
  return computeDeterministicRiskFactorsWithDb(db);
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
