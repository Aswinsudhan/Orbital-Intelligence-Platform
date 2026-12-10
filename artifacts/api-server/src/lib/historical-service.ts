import { createHash } from "node:crypto";
import {
  formatNoradTleField,
  WGS84_EARTH_RADIUS_KM,
  type OrbitRegime,
  type SpaceObjectClass,
} from "./orbital-validation";

export const CONGESTION_METHODOLOGY_VERSION = "sma_altitude_shell_v1";
export const DETERMINISTIC_ANOMALY_METHOD = "deterministic_tle_delta_v1";

export interface CanonicalTleHashInput {
  noradId: number;
  epochIso: string;
  tleLine1: string | null;
  tleLine2: string | null;
  meanMotion: number;
  eccentricity: number;
  inclination: number;
  raan: number;
  argumentOfPerigee: number;
  meanAnomaly: number;
  bstar: number;
  source?: string;
}

/**
 * Deterministic SHA-256 content hash over canonical orbital element content.
 * Intentionally excludes ingestion timestamps and feed wrapper metadata so identical
 * element sets received across multiple feeds or repeated polls deduplicate cleanly.
 */
export function computeCanonicalTleHash(input: CanonicalTleHashInput): string {
  const canonicalPayload = {
    source: (input.source ?? "celestrak").trim().toLowerCase(),
    noradId: input.noradId,
    epochIso: new Date(input.epochIso).toISOString(),
    tleLine1: input.tleLine1 ? input.tleLine1.trim() : null,
    tleLine2: input.tleLine2 ? input.tleLine2.trim() : null,
    meanMotion: Number(input.meanMotion).toFixed(10),
    eccentricity: Number(input.eccentricity).toFixed(10),
    inclination: Number(input.inclination).toFixed(8),
    raan: Number(input.raan).toFixed(8),
    argumentOfPerigee: Number(input.argumentOfPerigee).toFixed(8),
    meanAnomaly: Number(input.meanAnomaly).toFixed(8),
    bstar: Number(input.bstar).toFixed(12),
  };

  return createHash("sha256")
    .update(JSON.stringify(canonicalPayload))
    .digest("hex");
}

export function deriveAlpha5Id(noradId: number): string | null {
  if (!Number.isInteger(noradId) || noradId < 100000) return null;
  return formatNoradTleField(noradId);
}

export interface AltitudeShellBin {
  shellLabel: string;
  altitudeMinKm: number;
  altitudeMaxKm: number | null;
}

/**
 * Analytical altitude bins defined in Phase 2 Step 5.
 * Assignment convention (`sma_altitude_shell_v1`): semiMajorAxisKm - WGS84_EARTH_RADIUS_KM.
 * Eccentric orbits are therefore assigned deterministically by mean semi-major-axis altitude
 * rather than instantaneous geodetic altitude.
 */
export const ALTITUDE_SHELL_BINS: readonly AltitudeShellBin[] = [
  { shellLabel: "160-500 km", altitudeMinKm: 160, altitudeMaxKm: 500 },
  { shellLabel: "500-1000 km", altitudeMinKm: 500, altitudeMaxKm: 1000 },
  { shellLabel: "1000-2000 km", altitudeMinKm: 1000, altitudeMaxKm: 2000 },
  { shellLabel: "2000-8000 km", altitudeMinKm: 2000, altitudeMaxKm: 8000 },
  { shellLabel: "8000-20000 km", altitudeMinKm: 8000, altitudeMaxKm: 20000 },
  { shellLabel: "20000-30000 km", altitudeMinKm: 20000, altitudeMaxKm: 30000 },
  { shellLabel: "30000-40000 km", altitudeMinKm: 30000, altitudeMaxKm: 40000 },
  { shellLabel: ">40000 km", altitudeMinKm: 40000, altitudeMaxKm: null },
];

export function assignAltitudeShell(semiMajorAxisKm: number): AltitudeShellBin | null {
  if (!Number.isFinite(semiMajorAxisKm)) return null;
  const smaAltitudeKm = semiMajorAxisKm - WGS84_EARTH_RADIUS_KM;
  if (!Number.isFinite(smaAltitudeKm) || smaAltitudeKm < 160) {
    return null;
  }

  for (const bin of ALTITUDE_SHELL_BINS) {
    if (bin.altitudeMaxKm === null) {
      if (smaAltitudeKm >= bin.altitudeMinKm) return bin;
    } else if (smaAltitudeKm >= bin.altitudeMinKm && smaAltitudeKm < bin.altitudeMaxKm) {
      return bin;
    }
  }
  return null;
}

export interface CongestionSnapshotObject {
  noradId: number;
  objectClass: SpaceObjectClass | string;
  orbitRegime: OrbitRegime | string;
  semiMajorAxisKm: number;
}

export interface CongestionShellSnapshotRow {
  snapshotTime: Date;
  altitudeMinKm: number;
  altitudeMaxKm: number | null;
  shellLabel: string;
  orbitalRegime: OrbitRegime;
  totalObjectCount: number;
  payloadCount: number;
  debrisCount: number;
  rocketBodyCount: number;
  unknownCount: number;
  sourceMetadata: Record<string, unknown>;
  methodologyVersion: string;
}

function normalizeObjectClass(rawClass: string): SpaceObjectClass {
  const upper = (rawClass || "").trim().toUpperCase();
  if (upper === "PAYLOAD" || upper === "ACTIVE") return "PAYLOAD";
  if (upper === "ROCKET BODY" || upper === "R/B") return "ROCKET BODY";
  if (upper === "DEBRIS" || upper === "DEB") return "DEBRIS";
  return "UNKNOWN";
}

function normalizeOrbitRegime(rawRegime: string): OrbitRegime {
  const upper = (rawRegime || "").trim().toUpperCase();
  if (upper === "LEO" || upper === "MEO" || upper === "GEO" || upper === "HEO") {
    return upper;
  }
  return "UNKNOWN";
}

const CLASS_SPECIFICITY: Record<SpaceObjectClass, number> = {
  UNKNOWN: 0,
  DEBRIS: 1,
  "ROCKET BODY": 2,
  PAYLOAD: 3,
};

/**
 * Computes deduplicated altitude-shell snapshots for a catalog census at `snapshotTime`.
 * Objects appearing across multiple CelesTrak groups are deduplicated by `noradId`.
 */
export function computeCongestionShellSnapshots(
  objects: readonly CongestionSnapshotObject[],
  snapshotTime: Date,
  sourceMetadataExtra: Record<string, unknown> = {},
): {
  rows: CongestionShellSnapshotRow[];
  deduplicatedCount: number;
  duplicatesDropped: number;
  excludedBelow160Km: number;
} {
  const uniqueObjects = new Map<
    number,
    { objectClass: SpaceObjectClass; orbitRegime: OrbitRegime; semiMajorAxisKm: number }
  >();
  let duplicatesDropped = 0;

  for (const item of objects) {
    if (!Number.isInteger(item.noradId) || item.noradId <= 0) continue;
    const normalizedClass = normalizeObjectClass(item.objectClass);
    const normalizedRegime = normalizeOrbitRegime(item.orbitRegime);
    const existing = uniqueObjects.get(item.noradId);
    if (existing) {
      duplicatesDropped++;
      if (CLASS_SPECIFICITY[normalizedClass] > CLASS_SPECIFICITY[existing.objectClass]) {
        existing.objectClass = normalizedClass;
      }
      if (existing.orbitRegime === "UNKNOWN" && normalizedRegime !== "UNKNOWN") {
        existing.orbitRegime = normalizedRegime;
      }
      continue;
    }

    uniqueObjects.set(item.noradId, {
      objectClass: normalizedClass,
      orbitRegime: normalizedRegime,
      semiMajorAxisKm: item.semiMajorAxisKm,
    });
  }

  let excludedBelow160Km = 0;
  const buckets = new Map<
    string,
    {
      bin: AltitudeShellBin;
      orbitalRegime: OrbitRegime;
      payloadCount: number;
      debrisCount: number;
      rocketBodyCount: number;
      unknownCount: number;
    }
  >();

  for (const obj of uniqueObjects.values()) {
    const bin = assignAltitudeShell(obj.semiMajorAxisKm);
    if (!bin) {
      excludedBelow160Km++;
      continue;
    }

    const key = `${bin.shellLabel}::${obj.orbitRegime}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        bin,
        orbitalRegime: obj.orbitRegime,
        payloadCount: 0,
        debrisCount: 0,
        rocketBodyCount: 0,
        unknownCount: 0,
      };
      buckets.set(key, bucket);
    }

    if (obj.objectClass === "PAYLOAD") bucket.payloadCount++;
    else if (obj.objectClass === "DEBRIS") bucket.debrisCount++;
    else if (obj.objectClass === "ROCKET BODY") bucket.rocketBodyCount++;
    else bucket.unknownCount++;
  }

  const baseMetadata = {
    altitudeConvention: "semi_major_axis_km - WGS84_EARTH_RADIUS_KM (6378.137 km)",
    eccentricOrbitHandling:
      "Assigned strictly to the analytical bin containing mean semi-major-axis altitude",
    deduplicatedInputCount: uniqueObjects.size,
    duplicatesDropped,
    excludedBelow160Km,
    ...sourceMetadataExtra,
  };

  const rows: CongestionShellSnapshotRow[] = [];
  for (const bucket of buckets.values()) {
    const totalObjectCount =
      bucket.payloadCount +
      bucket.debrisCount +
      bucket.rocketBodyCount +
      bucket.unknownCount;

    rows.push({
      snapshotTime,
      altitudeMinKm: bucket.bin.altitudeMinKm,
      altitudeMaxKm: bucket.bin.altitudeMaxKm,
      shellLabel: bucket.bin.shellLabel,
      orbitalRegime: bucket.orbitalRegime,
      totalObjectCount,
      payloadCount: bucket.payloadCount,
      debrisCount: bucket.debrisCount,
      rocketBodyCount: bucket.rocketBodyCount,
      unknownCount: bucket.unknownCount,
      sourceMetadata: baseMetadata,
      methodologyVersion: CONGESTION_METHODOLOGY_VERSION,
    });
  }

  return {
    rows,
    deduplicatedCount: uniqueObjects.size,
    duplicatesDropped,
    excludedBelow160Km,
  };
}

export interface TleComparisonSample {
  id: number;
  noradId: number;
  epoch: Date;
  semiMajorAxisKm: number;
  eccentricity: number;
  inclination: number;
  bstar: number;
}

export interface DetectedAnomalyCandidate {
  noradId: number;
  detectedAt: Date;
  anomalyType:
    | "semi_major_axis_jump"
    | "inclination_shift"
    | "eccentricity_shift"
    | "drag_bstar_spike";
  severity: "low" | "medium" | "high" | "critical";
  verificationStatus: "suspected";
  detectionMethod: string;
  baselineTleHistoryId: number;
  comparisonTleHistoryId: number;
  observedValue: number;
  expectedValue: number;
  deviation: number;
  confidence: number;
  explanation: string;
  metadata: Record<string, unknown>;
}

/**
 * Rule-based comparison between two chronological TLE history rows for the same NORAD ID.
 * Emits only `suspected` anomaly records — large TLE element changes are not proof of a maneuver.
 */
export function detectDeterministicTleAnomalies(
  baseline: TleComparisonSample,
  comparison: TleComparisonSample,
  detectedAt: Date = new Date(),
): DetectedAnomalyCandidate[] {
  if (baseline.noradId !== comparison.noradId) return [];
  if (baseline.id === comparison.id) return [];

  const dtDays = (comparison.epoch.getTime() - baseline.epoch.getTime()) / 86_400_000;
  if (!Number.isFinite(dtDays) || dtDays <= 0) return [];

  const anomalies: DetectedAnomalyCandidate[] = [];
  const caveat =
    "Unverified deterministic TLE change; large element deltas do not confirm a maneuver without ephemeris/covariance corroboration.";

  const deltaSmaKm = comparison.semiMajorAxisKm - baseline.semiMajorAxisKm;
  if (Math.abs(deltaSmaKm) >= 5) {
    const absSma = Math.abs(deltaSmaKm);
    const severity: DetectedAnomalyCandidate["severity"] =
      absSma >= 100 ? "critical" : absSma >= 25 ? "high" : "medium";
    const confidence = Math.min(0.95, Number((0.55 + Math.min(absSma, 100) / 250).toFixed(3)));
    anomalies.push({
      noradId: comparison.noradId,
      detectedAt,
      anomalyType: "semi_major_axis_jump",
      severity,
      verificationStatus: "suspected",
      detectionMethod: DETERMINISTIC_ANOMALY_METHOD,
      baselineTleHistoryId: baseline.id,
      comparisonTleHistoryId: comparison.id,
      observedValue: comparison.semiMajorAxisKm,
      expectedValue: baseline.semiMajorAxisKm,
      deviation: deltaSmaKm,
      confidence,
      explanation: `Semi-major axis changed by ${deltaSmaKm.toFixed(3)} km over ${dtDays.toFixed(2)} days. ${caveat}`,
      metadata: {
        baselineEpoch: baseline.epoch.toISOString(),
        comparisonEpoch: comparison.epoch.toISOString(),
        elapsedDays: Number(dtDays.toFixed(4)),
        thresholdKm: 5,
      },
    });
  }

  const deltaIncDeg = comparison.inclination - baseline.inclination;
  if (Math.abs(deltaIncDeg) >= 0.1) {
    const absInc = Math.abs(deltaIncDeg);
    const severity: DetectedAnomalyCandidate["severity"] =
      absInc >= 2 ? "critical" : absInc >= 0.5 ? "high" : "medium";
    const confidence = Math.min(0.95, Number((0.6 + Math.min(absInc, 2) / 6).toFixed(3)));
    anomalies.push({
      noradId: comparison.noradId,
      detectedAt,
      anomalyType: "inclination_shift",
      severity,
      verificationStatus: "suspected",
      detectionMethod: DETERMINISTIC_ANOMALY_METHOD,
      baselineTleHistoryId: baseline.id,
      comparisonTleHistoryId: comparison.id,
      observedValue: comparison.inclination,
      expectedValue: baseline.inclination,
      deviation: deltaIncDeg,
      confidence,
      explanation: `Orbital inclination shifted by ${deltaIncDeg.toFixed(4)} deg over ${dtDays.toFixed(2)} days. ${caveat}`,
      metadata: {
        baselineEpoch: baseline.epoch.toISOString(),
        comparisonEpoch: comparison.epoch.toISOString(),
        elapsedDays: Number(dtDays.toFixed(4)),
        thresholdDeg: 0.1,
      },
    });
  }

  const deltaEcc = comparison.eccentricity - baseline.eccentricity;
  if (Math.abs(deltaEcc) >= 0.005) {
    const absEcc = Math.abs(deltaEcc);
    const severity: DetectedAnomalyCandidate["severity"] = absEcc >= 0.02 ? "high" : "medium";
    const confidence = Math.min(0.9, Number((0.55 + Math.min(absEcc, 0.05) * 6).toFixed(3)));
    anomalies.push({
      noradId: comparison.noradId,
      detectedAt,
      anomalyType: "eccentricity_shift",
      severity,
      verificationStatus: "suspected",
      detectionMethod: DETERMINISTIC_ANOMALY_METHOD,
      baselineTleHistoryId: baseline.id,
      comparisonTleHistoryId: comparison.id,
      observedValue: comparison.eccentricity,
      expectedValue: baseline.eccentricity,
      deviation: deltaEcc,
      confidence,
      explanation: `Eccentricity shifted by ${deltaEcc.toFixed(6)} over ${dtDays.toFixed(2)} days. ${caveat}`,
      metadata: {
        baselineEpoch: baseline.epoch.toISOString(),
        comparisonEpoch: comparison.epoch.toISOString(),
        elapsedDays: Number(dtDays.toFixed(4)),
        thresholdEcc: 0.005,
      },
    });
  }

  const deltaBstar = comparison.bstar - baseline.bstar;
  const baselineAbsBstar = Math.abs(baseline.bstar);
  if (
    Math.abs(deltaBstar) >= 0.001 &&
    baselineAbsBstar >= 1e-5 &&
    Math.abs(comparison.bstar) / baselineAbsBstar >= 5
  ) {
    anomalies.push({
      noradId: comparison.noradId,
      detectedAt,
      anomalyType: "drag_bstar_spike",
      severity: "low",
      verificationStatus: "suspected",
      detectionMethod: DETERMINISTIC_ANOMALY_METHOD,
      baselineTleHistoryId: baseline.id,
      comparisonTleHistoryId: comparison.id,
      observedValue: comparison.bstar,
      expectedValue: baseline.bstar,
      deviation: deltaBstar,
      confidence: 0.5,
      explanation: `BSTAR drag term changed significantly (${baseline.bstar.toExponential(2)} -> ${comparison.bstar.toExponential(2)}). ${caveat}`,
      metadata: {
        baselineEpoch: baseline.epoch.toISOString(),
        comparisonEpoch: comparison.epoch.toISOString(),
        elapsedDays: Number(dtDays.toFixed(4)),
      },
    });
  }

  return anomalies;
}

export interface RiskAssessmentInput {
  noradId: number;
  assessmentVersion: string;
  methodology: string;
  isValidated: boolean;
  riskScore: number | null;
  riskLevel: "low" | "medium" | "high" | "critical" | "experimental" | "unvalidated";
  conjunctionCount: number | null;
  minimumMissDistanceKm: number | null;
  relativeVelocityKmS: number | null;
  tleHistoryId: number | null;
  assessmentMetadata?: Record<string, unknown>;
}

const UNVALIDATED_METHODOLOGY_MARKERS = ["random", "heuristic", "legacy", "experimental"];

/**
 * Guards `risk_assessments` against persisting Math.random()/heuristic outputs as
 * scientifically validated collision assessments.
 */
export function normalizeValidatedRiskAssessment(
  input: RiskAssessmentInput,
): RiskAssessmentInput {
  const lowerMethod = input.methodology.trim().toLowerCase();
  const containsHeuristicMarker = UNVALIDATED_METHODOLOGY_MARKERS.some((marker) =>
    lowerMethod.includes(marker),
  );

  if (input.isValidated && containsHeuristicMarker) {
    throw new Error(
      `Refusing to mark risk assessment '${input.methodology}' as scientifically validated`,
    );
  }

  if (
    input.isValidated &&
    (input.minimumMissDistanceKm === null || input.relativeVelocityKmS === null)
  ) {
    throw new Error(
      "Validated risk assessments require computed minimumMissDistanceKm and relativeVelocityKmS",
    );
  }

  if (!input.isValidated) {
    return {
      ...input,
      riskLevel: input.riskLevel === "experimental" ? "experimental" : "unvalidated",
      assessmentMetadata: {
        ...(input.assessmentMetadata ?? {}),
        scientificStatus: "unvalidated_heuristic",
        covarianceAvailable: false,
      },
    };
  }

  return input;
}
