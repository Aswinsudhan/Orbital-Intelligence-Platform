import { db } from "@workspace/db";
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
  logger.warn(
    "Legacy fabricated collision-event generator detectCollisionEvents() is disabled; no collision_events records modified",
  );
}
