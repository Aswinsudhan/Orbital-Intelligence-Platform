import { ALTITUDE_SHELL_BINS, type AltitudeShellBin } from "./historical-service";
import {
  EARTH_MU_KM3_S2,
  WGS84_EARTH_RADIUS_KM,
  type OrbitRegime,
  type SpaceObjectClass,
} from "./orbital-validation";

export const CONGESTION_INTELLIGENCE_VERSION = "deterministic_congestion_v1";
export const FORECAST_METHODOLOGY_VERSION = "ols_linear_trend_v1";
export const MINIMUM_FORECAST_SNAPSHOTS = 7;

export interface CongestionCatalogInput {
  noradId: number;
  objectClass?: SpaceObjectClass | string | null;
  orbitRegime?: OrbitRegime | string | null;
  semiMajorAxisKm?: number | null;
  meanMotionRevPerDay?: number | null;
  eccentricity?: number | null;
  inclinationDeg?: number | null;
  raanDeg?: number | null;
  perigeeAltitudeKm?: number | null;
  apogeeAltitudeKm?: number | null;
}

export interface NormalizedCongestionObject {
  noradId: number;
  objectClass: SpaceObjectClass;
  orbitRegime: OrbitRegime;
  semiMajorAxisKm: number;
  smaAltitudeKm: number;
  eccentricity: number;
  perigeeAltitudeKm: number;
  apogeeAltitudeKm: number;
  inclinationDeg: number | null;
  raanDeg: number | null;
}

export interface ShellIntelligenceRow {
  shellLabel: string;
  altitudeMinKm: number;
  altitudeMaxKm: number | null;
  /** Population whose mean semi-major-axis altitude lies inside [min, max). */
  objectCount: number;
  payloadCount: number;
  debrisCount: number;
  rocketBodyCount: number;
  unknownCount: number;
  /** Distinct count of catalog objects whose [perigee, apogee] orbital path intersects this shell. */
  crossingObjectCount: number;
  crossingPayloadCount: number;
  crossingDebrisCount: number;
  crossingRocketBodyCount: number;
  crossingUnknownCount: number;
  /** Finite spherical shell volume in 10^6 km^3; null for open-ended >40,000 km shell. */
  shellVolumeMillionKm3: number | null;
  /** Simplified spatial density indicator (objects per 10^6 km^3); null when volume is unbounded. */
  volumetricDensityPerMillionKm3: number | null;
}

export interface InclinationBinMetric {
  binLabel: string;
  minDeg: number;
  maxDeg: number;
  count: number;
  percentage: number;
}

export interface RaanBinMetric {
  binLabel: string;
  minDeg: number;
  maxDeg: number;
  count: number;
  percentage: number;
}

export interface RaanDistributionAnalysis {
  validCount: number;
  invalidCount: number;
  circularMeanDeg: number | null;
  meanResultantLength: number | null;
  circularVariance: number | null;
  peakClusterFractionPct: number | null;
  bins: RaanBinMetric[];
  limitation: string;
}

export interface DeterministicCongestionReport {
  methodologyVersion: string;
  totalUniqueInputObjects: number;
  validObjectsEvaluated: number;
  excludedInvalidOrSuborbitalCount: number;
  below160KmCount: number;
  volumetricDensityUnit: "objects per 10^6 km^3";
  disclaimer: string;
  shells: ShellIntelligenceRow[];
  inclinationDistribution: {
    validCount: number;
    invalidCount: number;
    bins: InclinationBinMetric[];
  };
  raanDistribution: RaanDistributionAnalysis;
}

export interface ObjectCongestionExposure {
  noradId: number;
  smaAltitudeKm: number;
  shellLabel: string | null;
  shellSpatialDensityPerMillionKm3: number | null;
  nearbyDebrisCount: number;
  coplanarPlaneCount: number;
  orbitCongestionIndex: number;
}

export function normalizeSpaceObjectClass(raw: string | null | undefined): SpaceObjectClass {
  const upper = (raw ?? "").trim().toUpperCase();
  if (upper === "PAYLOAD" || upper === "ACTIVE") return "PAYLOAD";
  if (upper === "ROCKET BODY" || upper === "R/B") return "ROCKET BODY";
  if (upper === "DEBRIS" || upper === "DEB") return "DEBRIS";
  return "UNKNOWN";
}

function normalizeOrbitRegime(raw: string | null | undefined): OrbitRegime {
  const upper = (raw ?? "").trim().toUpperCase();
  if (upper === "LEO" || upper === "MEO" || upper === "GEO" || upper === "HEO") {
    return upper;
  }
  return "UNKNOWN";
}

/**
 * Normalizes any finite RAAN angle into the canonical half-open interval [0, 360) degrees.
 */
export function normalizeRaanDeg(raw: number | null | undefined): number | null {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return null;
  const mod = ((raw % 360) + 360) % 360;
  return mod >= 360 ? 0 : mod;
}

/**
 * Shortest angular distance between two RAAN values on S^1 in [0, 180] degrees.
 * Ensures e.g. 359° and 1° have distance 2°, not 358°.
 */
export function circularAngleDistanceDeg(aDeg: number, bDeg: number): number {
  const a = normalizeRaanDeg(aDeg);
  const b = normalizeRaanDeg(bDeg);
  if (a === null || b === null) return Number.NaN;
  const diff = Math.abs(a - b);
  return Math.min(diff, 360 - diff);
}

/**
 * Compute finite spherical shell volume in 10^6 km^3.
 * Returns null for open-ended upper shells (altitudeMaxKm === null).
 */
export function computeShellVolumeMillionKm3(
  altitudeMinKm: number,
  altitudeMaxKm: number | null,
): number | null {
  if (altitudeMaxKm === null || !Number.isFinite(altitudeMaxKm) || altitudeMaxKm <= altitudeMinKm) {
    return null;
  }
  if (!Number.isFinite(altitudeMinKm) || altitudeMinKm < 0) return null;

  const rInner = WGS84_EARTH_RADIUS_KM + altitudeMinKm;
  const rOuter = WGS84_EARTH_RADIUS_KM + altitudeMaxKm;
  const volumeKm3 = (4 / 3) * Math.PI * (Math.pow(rOuter, 3) - Math.pow(rInner, 3));
  return volumeKm3 / 1e6;
}

function deriveSemiMajorAxisKm(item: CongestionCatalogInput): number | null {
  if (
    item.semiMajorAxisKm !== null &&
    item.semiMajorAxisKm !== undefined &&
    Number.isFinite(item.semiMajorAxisKm) &&
    item.semiMajorAxisKm > WGS84_EARTH_RADIUS_KM
  ) {
    return item.semiMajorAxisKm;
  }

  if (
    item.meanMotionRevPerDay !== null &&
    item.meanMotionRevPerDay !== undefined &&
    Number.isFinite(item.meanMotionRevPerDay) &&
    item.meanMotionRevPerDay > 0
  ) {
    const nRadS = (item.meanMotionRevPerDay * 2 * Math.PI) / 86400;
    const smaKm = Math.cbrt(EARTH_MU_KM3_S2 / (nRadS * nRadS));
    return Number.isFinite(smaKm) && smaKm > WGS84_EARTH_RADIUS_KM ? smaKm : null;
  }

  return null;
}

function validateAndNormalizeCatalog(items: readonly CongestionCatalogInput[]): {
  objects: NormalizedCongestionObject[];
  uniqueInputCount: number;
  excludedCount: number;
} {
  const deduped = new Map<number, CongestionCatalogInput>();
  for (const item of items) {
    if (!Number.isInteger(item.noradId) || item.noradId <= 0) continue;
    deduped.set(item.noradId, item);
  }

  const objects: NormalizedCongestionObject[] = [];
  let excludedCount = 0;

  for (const item of deduped.values()) {
    const semiMajorAxisKm = deriveSemiMajorAxisKm(item);
    if (semiMajorAxisKm === null) {
      excludedCount++;
      continue;
    }

    const ecc =
      item.eccentricity !== null &&
      item.eccentricity !== undefined &&
      Number.isFinite(item.eccentricity)
        ? item.eccentricity
        : 0;
    if (ecc < 0 || ecc >= 1) {
      excludedCount++;
      continue;
    }

    const smaAltitudeKm = semiMajorAxisKm - WGS84_EARTH_RADIUS_KM;
    const computedPerigee = semiMajorAxisKm * (1 - ecc) - WGS84_EARTH_RADIUS_KM;
    const computedApogee = semiMajorAxisKm * (1 + ecc) - WGS84_EARTH_RADIUS_KM;

    const perigeeAltitudeKm =
      item.perigeeAltitudeKm !== null &&
      item.perigeeAltitudeKm !== undefined &&
      Number.isFinite(item.perigeeAltitudeKm)
        ? item.perigeeAltitudeKm
        : computedPerigee;
    const apogeeAltitudeKm =
      item.apogeeAltitudeKm !== null &&
      item.apogeeAltitudeKm !== undefined &&
      Number.isFinite(item.apogeeAltitudeKm)
        ? item.apogeeAltitudeKm
        : computedApogee;

    if (!Number.isFinite(perigeeAltitudeKm) || !Number.isFinite(apogeeAltitudeKm) || apogeeAltitudeKm < perigeeAltitudeKm) {
      excludedCount++;
      continue;
    }

    const inclinationDeg =
      item.inclinationDeg !== null &&
      item.inclinationDeg !== undefined &&
      Number.isFinite(item.inclinationDeg) &&
      item.inclinationDeg >= 0 &&
      item.inclinationDeg <= 180
        ? item.inclinationDeg
        : null;

    const raanDeg = normalizeRaanDeg(item.raanDeg);

    objects.push({
      noradId: item.noradId,
      objectClass: normalizeSpaceObjectClass(item.objectClass),
      orbitRegime: normalizeOrbitRegime(item.orbitRegime),
      semiMajorAxisKm,
      smaAltitudeKm,
      eccentricity: ecc,
      perigeeAltitudeKm,
      apogeeAltitudeKm,
      inclinationDeg,
      raanDeg,
    });
  }

  return {
    objects,
    uniqueInputCount: deduped.size,
    excludedCount,
  };
}

function matchesSmaShell(smaAltitudeKm: number, bin: AltitudeShellBin): boolean {
  if (bin.altitudeMaxKm === null) return smaAltitudeKm >= bin.altitudeMinKm;
  return smaAltitudeKm >= bin.altitudeMinKm && smaAltitudeKm < bin.altitudeMaxKm;
}

function crossesAltitudeShell(
  perigeeAltitudeKm: number,
  apogeeAltitudeKm: number,
  bin: AltitudeShellBin,
): boolean {
  if (bin.altitudeMaxKm === null) {
    return apogeeAltitudeKm >= bin.altitudeMinKm;
  }
  return perigeeAltitudeKm < bin.altitudeMaxKm && apogeeAltitudeKm >= bin.altitudeMinKm;
}

/**
 * Pure deterministic congestion intelligence calculator over validated orbital elements.
 * Distinguishes SMA shell populations, finite volumetric spatial densities, perigee/apogee
 * crossing counts, inclination bands, and circular RAAN distributions.
 */
export function computeDeterministicCongestionReport(
  items: readonly CongestionCatalogInput[],
): DeterministicCongestionReport {
  const { objects, uniqueInputCount, excludedCount } = validateAndNormalizeCatalog(items);
  let below160KmCount = 0;

  for (const obj of objects) {
    if (obj.smaAltitudeKm < 160) below160KmCount++;
  }

  const shells: ShellIntelligenceRow[] = ALTITUDE_SHELL_BINS.map((bin) => {
    let objectCount = 0;
    let payloadCount = 0;
    let debrisCount = 0;
    let rocketBodyCount = 0;
    let unknownCount = 0;

    let crossingObjectCount = 0;
    let crossingPayloadCount = 0;
    let crossingDebrisCount = 0;
    let crossingRocketBodyCount = 0;
    let crossingUnknownCount = 0;

    for (const obj of objects) {
      if (matchesSmaShell(obj.smaAltitudeKm, bin)) {
        objectCount++;
        if (obj.objectClass === "PAYLOAD") payloadCount++;
        else if (obj.objectClass === "DEBRIS") debrisCount++;
        else if (obj.objectClass === "ROCKET BODY") rocketBodyCount++;
        else unknownCount++;
      }

      if (crossesAltitudeShell(obj.perigeeAltitudeKm, obj.apogeeAltitudeKm, bin)) {
        crossingObjectCount++;
        if (obj.objectClass === "PAYLOAD") crossingPayloadCount++;
        else if (obj.objectClass === "DEBRIS") crossingDebrisCount++;
        else if (obj.objectClass === "ROCKET BODY") crossingRocketBodyCount++;
        else crossingUnknownCount++;
      }
    }

    const shellVolumeMillionKm3 = computeShellVolumeMillionKm3(
      bin.altitudeMinKm,
      bin.altitudeMaxKm,
    );
    const volumetricDensityPerMillionKm3 =
      shellVolumeMillionKm3 !== null && shellVolumeMillionKm3 > 0
        ? Number((objectCount / shellVolumeMillionKm3).toFixed(6))
        : null;

    return {
      shellLabel: bin.shellLabel,
      altitudeMinKm: bin.altitudeMinKm,
      altitudeMaxKm: bin.altitudeMaxKm,
      objectCount,
      payloadCount,
      debrisCount,
      rocketBodyCount,
      unknownCount,
      crossingObjectCount,
      crossingPayloadCount,
      crossingDebrisCount,
      crossingRocketBodyCount,
      crossingUnknownCount,
      shellVolumeMillionKm3:
        shellVolumeMillionKm3 !== null ? Number(shellVolumeMillionKm3.toFixed(4)) : null,
      volumetricDensityPerMillionKm3,
    };
  });

  // Inclination distribution: 12 bins x 15° from 0° to 180° (180° inclusive in last bin)
  const INC_STEP = 15;
  const incCounts = new Array<number>(12).fill(0);
  let validIncCount = 0;
  let invalidIncCount = 0;

  for (const obj of objects) {
    if (obj.inclinationDeg === null) {
      invalidIncCount++;
      continue;
    }
    validIncCount++;
    const idx = Math.min(11, Math.floor(obj.inclinationDeg / INC_STEP));
    incCounts[idx]++;
  }

  const incBins: InclinationBinMetric[] = incCounts.map((count, i) => {
    const minDeg = i * INC_STEP;
    const maxDeg = (i + 1) * INC_STEP;
    return {
      binLabel: `${minDeg}-${maxDeg}°`,
      minDeg,
      maxDeg,
      count,
      percentage: validIncCount > 0 ? Number(((count / validIncCount) * 100).toFixed(2)) : 0,
    };
  });

  // Circular RAAN distribution: 12 sectoral bins x 30° from [0, 360) + circular statistics
  const RAAN_STEP = 30;
  const raanCounts = new Array<number>(12).fill(0);
  const validRaans: number[] = [];
  let invalidRaanCount = 0;

  let sumCos = 0;
  let sumSin = 0;

  for (const obj of objects) {
    if (obj.raanDeg === null) {
      invalidRaanCount++;
      continue;
    }
    validRaans.push(obj.raanDeg);
    const idx = Math.min(11, Math.floor(obj.raanDeg / RAAN_STEP));
    raanCounts[idx]++;
    const rad = (obj.raanDeg * Math.PI) / 180;
    sumCos += Math.cos(rad);
    sumSin += Math.sin(rad);
  }

  const validRaanCount = validRaans.length;
  let circularMeanDeg: number | null = null;
  let meanResultantLength: number | null = null;
  let circularVariance: number | null = null;
  let peakClusterFractionPct: number | null = null;

  if (validRaanCount > 0) {
    const meanCos = sumCos / validRaanCount;
    const meanSin = sumSin / validRaanCount;
    const rLen = Math.min(1, Math.sqrt(meanCos * meanCos + meanSin * meanSin));
    meanResultantLength = Number(rLen.toFixed(6));
    circularVariance = Number((1 - rLen).toFixed(6));
    circularMeanDeg =
      rLen > 1e-12
        ? normalizeRaanDeg((Math.atan2(meanSin, meanCos) * 180) / Math.PI)
        : null;
    if (circularMeanDeg !== null) {
      circularMeanDeg = Number(circularMeanDeg.toFixed(4));
      const clustered = validRaans.filter(
        (deg) => circularAngleDistanceDeg(deg, circularMeanDeg!) <= 15,
      ).length;
      peakClusterFractionPct = Number(((clustered / validRaanCount) * 100).toFixed(2));
    }
  }

  const raanBins: RaanBinMetric[] = raanCounts.map((count, i) => {
    const minDeg = i * RAAN_STEP;
    const maxDeg = (i + 1) * RAAN_STEP;
    return {
      binLabel: `${minDeg}-${maxDeg}°`,
      minDeg,
      maxDeg,
      count,
      percentage: validRaanCount > 0 ? Number(((count / validRaanCount) * 100).toFixed(2)) : 0,
    };
  });

  return {
    methodologyVersion: CONGESTION_INTELLIGENCE_VERSION,
    totalUniqueInputObjects: uniqueInputCount,
    validObjectsEvaluated: objects.length,
    excludedInvalidOrSuborbitalCount: excludedCount,
    below160KmCount,
    volumetricDensityUnit: "objects per 10^6 km^3",
    disclaimer:
      "Simplified volumetric spatial population density and orbital-plane indicators derived from catalog elements; not a collision probability or conjunction forecast.",
    shells,
    inclinationDistribution: {
      validCount: validIncCount,
      invalidCount: invalidIncCount,
      bins: incBins,
    },
    raanDistribution: {
      validCount: validRaanCount,
      invalidCount: invalidRaanCount,
      circularMeanDeg,
      meanResultantLength,
      circularVariance,
      peakClusterFractionPct,
      bins: raanBins,
      limitation:
        "RAAN describes ascending-node plane orientation only; RAAN clustering alone does not imply physical proximity or encounter risk without altitude, inclination, argument of perigee, and phase agreement.",
    },
  };
}

/**
 * Computes deterministic per-object spatial crowding proxies for `satellites` against the
 * full catalog (never using Math.random() and never claiming collision probability).
 */
export function computeDeterministicObjectCongestion(
  targets: readonly CongestionCatalogInput[],
  catalog: readonly CongestionCatalogInput[],
): Map<number, ObjectCongestionExposure> {
  const report = computeDeterministicCongestionReport(catalog);
  const { objects: normTargets } = validateAndNormalizeCatalog(targets);
  const { objects: normCatalog } = validateAndNormalizeCatalog(catalog);

  const nonPayloads = normCatalog.filter((o) => o.objectClass !== "PAYLOAD");
  const finiteDensities = report.shells
    .map((s) => s.volumetricDensityPerMillionKm3)
    .filter((d): d is number => d !== null && Number.isFinite(d));
  const maxCatalogDensity = Math.max(1e-6, ...finiteDensities);

  const shellByLabel = new Map(report.shells.map((s) => [s.shellLabel, s]));
  const result = new Map<number, ObjectCongestionExposure>();

  for (const sat of normTargets) {
    const smaBin = ALTITUDE_SHELL_BINS.find((bin) => matchesSmaShell(sat.smaAltitudeKm, bin)) ?? null;
    const shellStats = smaBin ? (shellByLabel.get(smaBin.shellLabel) ?? null) : null;
    const density = shellStats?.volumetricDensityPerMillionKm3 ?? null;

    // Exact radial envelope overlap with ±50 km margin against non-payload catalog objects
    let nearbyDebrisCount = 0;
    for (const deb of nonPayloads) {
      if (
        deb.perigeeAltitudeKm <= sat.apogeeAltitudeKm + 50 &&
        deb.apogeeAltitudeKm >= sat.perigeeAltitudeKm - 50
      ) {
        nearbyDebrisCount++;
      }
    }

    // Co-planar neighbors within ±5° inclination & ±15° circular RAAN in overlapping altitude band
    let coplanarPlaneCount = 0;
    for (const peer of normCatalog) {
      if (peer.noradId === sat.noradId) continue;
      const radialOverlap =
        peer.perigeeAltitudeKm <= sat.apogeeAltitudeKm + 50 &&
        peer.apogeeAltitudeKm >= sat.perigeeAltitudeKm - 50;
      if (!radialOverlap) continue;

      const incMatch =
        sat.inclinationDeg !== null &&
        peer.inclinationDeg !== null &&
        Math.abs(peer.inclinationDeg - sat.inclinationDeg) <= 5;
      if (!incMatch) continue;

      const raanDist =
        sat.raanDeg !== null && peer.raanDeg !== null
          ? circularAngleDistanceDeg(sat.raanDeg, peer.raanDeg)
          : Number.NaN;
      if (Number.isFinite(raanDist) && raanDist <= 15) {
        coplanarPlaneCount++;
      }
    }

    // Normalized deterministic crowding index in [0, 100]: 50% shell volumetric density + 30% radial overlap fraction + 20% coplanar crowding
    const densityComponent =
      density !== null ? Math.min(100, (density / maxCatalogDensity) * 100) : 0;
    const radialComponent =
      nonPayloads.length > 0
        ? Math.min(100, (nearbyDebrisCount / Math.max(1, nonPayloads.length * 0.25)) * 100)
        : 0;
    const coplanarComponent = Math.min(100, coplanarPlaneCount * 10);

    const orbitCongestionIndex = Number(
      Math.min(
        100,
        Math.max(0, densityComponent * 0.5 + radialComponent * 0.3 + coplanarComponent * 0.2),
      ).toFixed(2),
    );

    result.set(sat.noradId, {
      noradId: sat.noradId,
      smaAltitudeKm: Number(sat.smaAltitudeKm.toFixed(3)),
      shellLabel: smaBin?.shellLabel ?? null,
      shellSpatialDensityPerMillionKm3: density,
      nearbyDebrisCount,
      coplanarPlaneCount,
      orbitCongestionIndex,
    });
  }

  return result;
}

// ============================================================================
// Task 4: Deterministic Historical Population Forecasting
// ============================================================================

export interface HistoricalSnapshotObservationInput {
  /** Exact run identity (e.g. `${snapshotTimeIso}::${methodologyVersion}`). */
  runId: string;
  recordedAt: Date | string;
  totalObjects: number;
  payloadCount?: number | null;
  debrisCount?: number | null;
  rocketBodyCount?: number | null;
  unknownCount?: number | null;
  source?: "congestion_shell_snapshots" | "congestion_history";
}

export interface CleanHistoricalObservation {
  runId: string;
  recordedAt: string;
  totalObjects: number;
  payloadCount: number | null;
  debrisCount: number | null;
  rocketBodyCount: number | null;
  unknownCount: number | null;
  source: string;
}

export interface HistoricalForecastPoint {
  date: string;
  predicted: number;
  lower: null;
  upper: null;
  isProjection: true;
}

export interface DeterministicForecastResult {
  horizon: "30d" | "90d" | "1y";
  methodology: string;
  insufficientData: boolean;
  snapshotCount: number;
  minimumRequiredSnapshots: number;
  historicalObservations: CleanHistoricalObservation[];
  dataPoints: HistoricalForecastPoint[];
  points: HistoricalForecastPoint[];
  trend: "increasing" | "decreasing" | "stable" | "insufficient_data";
  slopePerDay: number | null;
  confidence: null;
  disclaimer: string;
  message: string | null;
}

/**
 * Deduplicates raw snapshot rows by exact run identity (`runId`) and timestamp,
 * rejecting malformed/negative entries and sorting chronologically ascending.
 */
export function deduplicateHistoricalSnapshots(
  raw: readonly HistoricalSnapshotObservationInput[],
): CleanHistoricalObservation[] {
  const byRunId = new Map<string, CleanHistoricalObservation & { ms: number }>();

  for (const row of raw) {
    if (!row.runId || typeof row.runId !== "string") continue;
    if (
      row.totalObjects === null ||
      row.totalObjects === undefined ||
      !Number.isFinite(row.totalObjects) ||
      row.totalObjects < 0
    ) {
      continue;
    }

    const d = row.recordedAt instanceof Date ? row.recordedAt : new Date(row.recordedAt);
    const ms = d.getTime();
    if (!Number.isFinite(ms)) continue;

    if (!byRunId.has(row.runId)) {
      byRunId.set(row.runId, {
        runId: row.runId,
        recordedAt: d.toISOString(),
        totalObjects: Math.round(row.totalObjects),
        payloadCount:
          row.payloadCount !== null && row.payloadCount !== undefined && Number.isFinite(row.payloadCount)
            ? Math.round(row.payloadCount)
            : null,
        debrisCount:
          row.debrisCount !== null && row.debrisCount !== undefined && Number.isFinite(row.debrisCount)
            ? Math.round(row.debrisCount)
            : null,
        rocketBodyCount:
          row.rocketBodyCount !== null &&
          row.rocketBodyCount !== undefined &&
          Number.isFinite(row.rocketBodyCount)
            ? Math.round(row.rocketBodyCount)
            : null,
        unknownCount:
          row.unknownCount !== null && row.unknownCount !== undefined && Number.isFinite(row.unknownCount)
            ? Math.round(row.unknownCount)
            : null,
        source: row.source ?? "congestion_shell_snapshots",
        ms,
      });
    }
  }

  // Deduplicate exact identical timestamps to avoid repeated duplicate sync rows distorting OLS slope
  const byTimestampMs = new Map<number, CleanHistoricalObservation & { ms: number }>();
  for (const item of byRunId.values()) {
    if (!byTimestampMs.has(item.ms)) {
      byTimestampMs.set(item.ms, item);
    }
  }

  return Array.from(byTimestampMs.values())
    .sort((a, b) => a.ms - b.ms)
    .map(({ ms: _ms, ...obs }) => obs);
}

/**
 * Deterministic OLS linear trend extrapolation over deduplicated genuine historical snapshots.
 * Strictly requires >= 7 distinct valid snapshots; otherwise returns insufficientData: true
 * with empty points and never invents fallback baseline counts or confidence intervals.
 */
export function buildDeterministicForecast(
  rawObservations: readonly HistoricalSnapshotObservationInput[],
  horizon: "30d" | "90d" | "1y" = "30d",
): DeterministicForecastResult {
  const historicalObservations = deduplicateHistoricalSnapshots(rawObservations);
  const snapshotCount = historicalObservations.length;

  const baseDisclaimer =
    "Deterministic ordinary least squares (OLS) linear extrapolation of genuine historical snapshots; projections are not guaranteed future populations and omit calibrated confidence intervals.";

  if (snapshotCount < MINIMUM_FORECAST_SNAPSHOTS) {
    return {
      horizon,
      methodology: FORECAST_METHODOLOGY_VERSION,
      insufficientData: true,
      snapshotCount,
      minimumRequiredSnapshots: MINIMUM_FORECAST_SNAPSHOTS,
      historicalObservations,
      dataPoints: [],
      points: [],
      trend: "insufficient_data",
      slopePerDay: null,
      confidence: null,
      disclaimer: baseDisclaimer,
      message: "Historical data is still accumulating.",
    };
  }

  const timesMs = historicalObservations.map((o) => new Date(o.recordedAt).getTime());
  const t0 = timesMs[0];
  const tLast = timesMs[timesMs.length - 1];
  const spanDays = (tLast - t0) / 86_400_000;

  if (!Number.isFinite(spanDays) || spanDays <= 0) {
    return {
      horizon,
      methodology: FORECAST_METHODOLOGY_VERSION,
      insufficientData: true,
      snapshotCount,
      minimumRequiredSnapshots: MINIMUM_FORECAST_SNAPSHOTS,
      historicalObservations,
      dataPoints: [],
      points: [],
      trend: "insufficient_data",
      slopePerDay: null,
      confidence: null,
      disclaimer: baseDisclaimer,
      message: "Historical data is still accumulating.",
    };
  }

  const xs = timesMs.map((t) => (t - t0) / 86_400_000);
  const ys = historicalObservations.map((o) => o.totalObjects);
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;

  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    sxx += dx * dx;
    sxy += dx * (ys[i] - meanY);
  }

  const slopePerDay = sxx > 0 ? sxy / sxx : 0;
  const intercept = meanY - slopePerDay * meanX;

  let trend: "increasing" | "decreasing" | "stable" = "stable";
  if (slopePerDay > 0.05) trend = "increasing";
  else if (slopePerDay < -0.05) trend = "decreasing";

  const horizonDays = horizon === "30d" ? 30 : horizon === "90d" ? 90 : 365;
  const stepDays = Math.max(1, Math.floor(horizonDays / 30));
  const points: HistoricalForecastPoint[] = [];

  for (let dayOffset = stepDays; dayOffset <= horizonDays; dayOffset += stepDays) {
    const targetDate = new Date(tLast + dayOffset * 86_400_000);
    const rawPred = intercept + slopePerDay * (spanDays + dayOffset);
    const predicted = Math.max(0, Math.round(rawPred));
    points.push({
      date: targetDate.toISOString().split("T")[0],
      predicted,
      lower: null,
      upper: null,
      isProjection: true,
    });
  }

  return {
    horizon,
    methodology: FORECAST_METHODOLOGY_VERSION,
    insufficientData: false,
    snapshotCount,
    minimumRequiredSnapshots: MINIMUM_FORECAST_SNAPSHOTS,
    historicalObservations,
    dataPoints: points,
    points,
    trend,
    slopePerDay: Number(slopePerDay.toFixed(6)),
    confidence: null,
    disclaimer: baseDisclaimer,
    message: null,
  };
}

export interface ShellSnapshotAggregationInput {
  snapshotTime: Date | string;
  methodologyVersion: string;
  totalObjectCount: number;
  payloadCount?: number | null;
  debrisCount?: number | null;
  rocketBodyCount?: number | null;
  unknownCount?: number | null;
}

/**
 * Collapses multi-row congestion_shell_snapshots (one row per shell & regime per sync)
 * into one observation per unique run identity (`snapshotTime::methodologyVersion`).
 */
export function aggregateShellSnapshotsToObservations(
  rows: readonly ShellSnapshotAggregationInput[],
): HistoricalSnapshotObservationInput[] {
  const byRun = new Map<
    string,
    {
      snapshotTime: Date;
      total: number;
      payload: number;
      debris: number;
      rocketBody: number;
      unknown: number;
    }
  >();

  for (const r of rows) {
    const d = r.snapshotTime instanceof Date ? r.snapshotTime : new Date(r.snapshotTime);
    if (Number.isNaN(d.getTime())) continue;
    const runId = `${d.toISOString()}::${r.methodologyVersion}`;
    let agg = byRun.get(runId);
    if (!agg) {
      agg = {
        snapshotTime: d,
        total: 0,
        payload: 0,
        debris: 0,
        rocketBody: 0,
        unknown: 0,
      };
      byRun.set(runId, agg);
    }
    agg.total += r.totalObjectCount;
    agg.payload += r.payloadCount ?? 0;
    agg.debris += r.debrisCount ?? 0;
    agg.rocketBody += r.rocketBodyCount ?? 0;
    agg.unknown += r.unknownCount ?? 0;
  }

  return Array.from(byRun.entries()).map(([runId, agg]) => ({
    runId,
    recordedAt: agg.snapshotTime,
    totalObjects: agg.total,
    payloadCount: agg.payload,
    debrisCount: agg.debris,
    rocketBodyCount: agg.rocketBody,
    unknownCount: agg.unknown,
    source: "congestion_shell_snapshots" as const,
  }));
}
