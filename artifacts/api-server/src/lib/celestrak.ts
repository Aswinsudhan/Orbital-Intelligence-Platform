import { logger } from "./logger";
import { deriveAlpha5Id } from "./historical-service";
import {
  classifyOrbitRegime,
  classifySpaceObject,
  deriveOrbitalGeometry,
  isTleStale,
  parseOmmEpochUtc,
  propagateTemeState,
  validateAndParseOmm,
  validateTleLines,
  type OrbitRegime,
  type SpaceObjectClass,
} from "./orbital-validation";

export interface ParsedSatelliteData {
  noradId: number;
  name: string;
  tle1: string | null;
  tle2: string | null;
  orbitType: OrbitRegime;
  objectType: SpaceObjectClass;
  altitude: number;
  inclination: number;
  velocity: number;
  eccentricity: number;
  raan: number;
  epoch: string;
  isStale: boolean;
  alpha5Id?: string | null;
  objectId?: string | null;
  sourceGroup?: string;
  rawOmmJson?: Record<string, unknown> | null;
  meanMotion?: number;
  argumentOfPerigee?: number;
  meanAnomaly?: number;
  bstar?: number;
  semiMajorAxisKm?: number;
  perigeeAltitudeKm?: number;
  apogeeAltitudeKm?: number;
  orbitalPeriodMinutes?: number;
  validationStatus?: "valid" | "stale_warning";
}

export interface ParsedDebrisData {
  noradId: number;
  name: string;
  tle1: string | null;
  tle2: string | null;
  objectType: SpaceObjectClass;
  orbitType: OrbitRegime;
  altitude: number;
  inclination: number;
  eccentricity: number;
  epoch: string;
  isStale: boolean;
  alpha5Id?: string | null;
  objectId?: string | null;
  sourceGroup?: string;
  rawOmmJson?: Record<string, unknown> | null;
  meanMotion?: number;
  raan?: number;
  argumentOfPerigee?: number;
  meanAnomaly?: number;
  bstar?: number;
  semiMajorAxisKm?: number;
  perigeeAltitudeKm?: number;
  apogeeAltitudeKm?: number;
  orbitalPeriodMinutes?: number;
  validationStatus?: "valid" | "stale_warning";
}

export type FeedConnectionState = "connected" | "unavailable" | "stale" | "not_configured" | "error";

export interface FeedStatusReport {
  feedKey: string;
  group: string;
  status: FeedConnectionState;
  lastAttemptAt: string;
  lastSuccessAt: string | null;
  recordCount: number;
  rejectedCount: number;
  staleCount: number;
  errorMessage?: string;
}

export interface CelestrakGpItem {
  OBJECT_NAME?: string;
  OBJECT_ID?: string;
  OBJECT_TYPE?: string;
  NORAD_CAT_ID?: number | string;
  EPOCH?: string;
  INCLINATION?: number | string;
  ECCENTRICITY?: number | string;
  RA_OF_ASC_NODE?: number | string;
  ARG_OF_PERICENTER?: number | string;
  MEAN_ANOMALY?: number | string;
  MEAN_MOTION?: number | string;
  BSTAR?: number | string;
  MEAN_MOTION_DOT?: number | string;
  MEAN_MOTION_DDOT?: number | string;
  ELEMENT_SET_NO?: number | string;
  REV_AT_EPOCH?: number | string;
  TLE_LINE1?: string;
  TLE_LINE2?: string;
  [key: string]: unknown;
}

export interface ThreeLeEntry {
  noradId: number;
  name: string;
  tle1: string;
  tle2: string;
  epochUtc: Date;
}

const CELESTRAK_API_BASE = "https://celestrak.org/NORAD/elements/gp.php";
const REQUEST_HEADERS = {
  "User-Agent": "OrbitalIntelligencePlatform/1.0",
};

export const SATELLITE_GROUPS = ["stations", "visual", "active"] as const;
export const DEBRIS_GROUPS = [
  "1999-025",
  "iridium-33-debris",
  "cosmos-2251-debris",
  "analyst",
  "last-30-days",
] as const;

export function feedKeyForGroup(group: string): string {
  return `celestrak_${group.replace(/-/g, "_")}`;
}

/**
 * Parse a CelesTrak 3LE text payload into validated TLE entries.
 * Rejects lines with bad lengths, checksums, mismatched NORAD IDs, or SGP4 errors.
 */
export function parseThreeLeCatalog(
  rawText: string,
  groupName = "unknown",
): { entries: Map<number, ThreeLeEntry>; rejectedCount: number } {
  const entries = new Map<number, ThreeLeEntry>();
  let rejectedCount = 0;

  if (!rawText || typeof rawText !== "string") {
    return { entries, rejectedCount };
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.trim().length > 0);

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Standard 3LE block: Name line followed by Line 1 and Line 2
    if (!line.startsWith("1 ") && !line.startsWith("2 ") && i + 2 < lines.length) {
      const name = line.replace(/^0\s+/, "").trim();
      const tle1 = lines[i + 1];
      const tle2 = lines[i + 2];
      const check = validateTleLines(tle1, tle2);
      if (check.valid && check.noradId !== undefined && check.tle1 && check.tle2 && check.epochUtc) {
        entries.set(check.noradId, {
          noradId: check.noradId,
          name: name || `NORAD-${check.noradId}`,
          tle1: check.tle1,
          tle2: check.tle2,
          epochUtc: check.epochUtc,
        });
      } else {
        rejectedCount++;
        logger.warn({ group: groupName, name, reason: check.reason }, "Rejected invalid 3LE record");
      }
      i += 3;
      continue;
    }

    // Fallback: 2LE block without name header
    if (line.startsWith("1 ") && i + 1 < lines.length && lines[i + 1].startsWith("2 ")) {
      const check = validateTleLines(line, lines[i + 1]);
      if (check.valid && check.noradId !== undefined && check.tle1 && check.tle2 && check.epochUtc) {
        entries.set(check.noradId, {
          noradId: check.noradId,
          name: `NORAD-${check.noradId}`,
          tle1: check.tle1,
          tle2: check.tle2,
          epochUtc: check.epochUtc,
        });
      } else {
        rejectedCount++;
        logger.warn({ group: groupName, reason: check.reason }, "Rejected invalid 2LE record");
      }
      i += 2;
      continue;
    }

    i += 1;
  }

  return { entries, rejectedCount };
}

interface GroupFetchOutcome {
  group: string;
  feedKey: string;
  jsonItems: CelestrakGpItem[];
  threeLeMap: Map<number, ThreeLeEntry>;
  jsonOk: boolean;
  threeLeOk: boolean;
  rejectedDuringParse: number;
  errorMessage?: string;
}

async function fetchGroupJson(
  group: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; items: CelestrakGpItem[]; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${CELESTRAK_API_BASE}?GROUP=${encodeURIComponent(group)}&FORMAT=json`;
    const resp = await fetchFn(url, {
      signal: controller.signal,
      headers: { ...REQUEST_HEADERS, Accept: "application/json" },
    });
    if (!resp.ok) {
      return { ok: false, items: [], error: `JSON feed HTTP ${resp.status}` };
    }
    const data = await resp.json();
    if (!Array.isArray(data)) {
      return { ok: false, items: [], error: "JSON feed returned non-array payload" };
    }
    return { ok: true, items: data as CelestrakGpItem[] };
  } catch (err) {
    return {
      ok: false,
      items: [],
      error: err instanceof Error ? err.message : "JSON fetch failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGroup3le(
  group: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; entries: Map<number, ThreeLeEntry>; rejectedCount: number; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${CELESTRAK_API_BASE}?GROUP=${encodeURIComponent(group)}&FORMAT=3le`;
    const resp = await fetchFn(url, {
      signal: controller.signal,
      headers: { ...REQUEST_HEADERS, Accept: "text/plain" },
    });
    if (!resp.ok) {
      return {
        ok: false,
        entries: new Map(),
        rejectedCount: 0,
        error: `3LE feed HTTP ${resp.status}`,
      };
    }
    const text = await resp.text();
    const parsed = parseThreeLeCatalog(text, group);
    return { ok: true, entries: parsed.entries, rejectedCount: parsed.rejectedCount };
  } catch (err) {
    return {
      ok: false,
      entries: new Map(),
      rejectedCount: 0,
      error: err instanceof Error ? err.message : "3LE fetch failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCelestrakGroupBoth(
  group: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<GroupFetchOutcome> {
  const [jsonRes, threeLeRes] = await Promise.all([
    fetchGroupJson(group, timeoutMs, fetchFn),
    fetchGroup3le(group, timeoutMs, fetchFn),
  ]);

  const errors: string[] = [];
  if (!jsonRes.ok && jsonRes.error) errors.push(jsonRes.error);
  if (!threeLeRes.ok && threeLeRes.error) errors.push(threeLeRes.error);

  return {
    group,
    feedKey: feedKeyForGroup(group),
    jsonItems: jsonRes.items,
    threeLeMap: threeLeRes.entries,
    jsonOk: jsonRes.ok,
    threeLeOk: threeLeRes.ok,
    rejectedDuringParse: threeLeRes.rejectedCount,
    errorMessage: errors.length > 0 ? errors.join("; ") : undefined,
  };
}

export interface NormalizedRecordResult {
  valid: boolean;
  reason?: string;
  noradId?: number;
  alpha5Id?: string | null;
  name?: string;
  objectId?: string;
  rawObjectType?: unknown;
  rawOmmJson?: Record<string, unknown> | null;
  tle1?: string | null;
  tle2?: string | null;
  orbitType?: OrbitRegime;
  altitudeKm?: number;
  inclinationDeg?: number;
  velocityKmS?: number;
  eccentricity?: number;
  raanDeg?: number;
  meanMotion?: number;
  argumentOfPerigeeDeg?: number;
  meanAnomalyDeg?: number;
  bstar?: number;
  semiMajorAxisKm?: number;
  perigeeAltitudeKm?: number;
  apogeeAltitudeKm?: number;
  orbitalPeriodMinutes?: number;
  epochIso?: string;
  isStale?: boolean;
  validationStatus?: "valid" | "stale_warning";
}

/**
 * Validate and convert either an OMM JSON item (+ optional genuine 3LE match) or a standalone 3LE entry
 * into verified orbital parameters without synthesizing any orbital elements.
 */
export function buildValidatedOrbitalRecord(
  ommItem: CelestrakGpItem | null,
  threeLeMatch: ThreeLeEntry | null,
  referenceUtc: Date = new Date(),
): NormalizedRecordResult {
  let satrec = undefined;
  let noradId: number | undefined;
  let name: string | undefined;
  let epochUtc: Date | undefined;
  let tle1: string | null = null;
  let tle2: string | null = null;

  // Prefer validated TLE lines if provided directly in OMM JSON or matched from 3LE feed
  const directTle1 = ommItem?.TLE_LINE1;
  const directTle2 = ommItem?.TLE_LINE2;

  if (directTle1 && directTle2) {
    const tleCheck = validateTleLines(directTle1, directTle2);
    if (!tleCheck.valid || !tleCheck.satrec || !tleCheck.noradId || !tleCheck.epochUtc) {
      return { valid: false, reason: tleCheck.reason ?? "Invalid embedded TLE lines" };
    }
    tle1 = tleCheck.tle1 ?? null;
    tle2 = tleCheck.tle2 ?? null;
    satrec = tleCheck.satrec;
    noradId = tleCheck.noradId;
    epochUtc = parseOmmEpochUtc(ommItem?.EPOCH) ?? tleCheck.epochUtc;
  } else if (threeLeMatch) {
    tle1 = threeLeMatch.tle1;
    tle2 = threeLeMatch.tle2;
    noradId = threeLeMatch.noradId;
    name = threeLeMatch.name;
    epochUtc = threeLeMatch.epochUtc;
  }

  if (ommItem) {
    const ommCheck = validateAndParseOmm(ommItem);
    if (!ommCheck.valid || !ommCheck.satrec || !ommCheck.noradId || !ommCheck.epochUtc) {
      // If OMM failed validation, do not silently trust unverified fields
      return { valid: false, reason: ommCheck.reason ?? "Invalid OMM record" };
    }
    if (noradId !== undefined && ommCheck.noradId !== noradId) {
      return {
        valid: false,
        reason: `NORAD ID mismatch between OMM (${ommCheck.noradId}) and TLE (${noradId})`,
      };
    }
    noradId = ommCheck.noradId;
    name = ommCheck.name ?? name;
    epochUtc = ommCheck.epochUtc;
    satrec = ommCheck.satrec;
  } else if (threeLeMatch) {
    const tleCheck = validateTleLines(threeLeMatch.tle1, threeLeMatch.tle2, threeLeMatch.noradId);
    if (!tleCheck.valid || !tleCheck.satrec || !tleCheck.epochUtc) {
      return { valid: false, reason: tleCheck.reason ?? "Invalid 3LE entry" };
    }
    satrec = tleCheck.satrec;
    epochUtc = tleCheck.epochUtc;
  }

  if (!satrec || noradId === undefined || !epochUtc) {
    return { valid: false, reason: "No valid OMM or TLE orbital elements available" };
  }

  const geometry = deriveOrbitalGeometry(satrec);
  if (!geometry) {
    return { valid: false, reason: `Invalid orbital geometry for NORAD ${noradId}` };
  }

  const orbitType = classifyOrbitRegime({
    meanMotionRevPerDay: geometry.meanMotionRevPerDay,
    eccentricity: geometry.eccentricity,
    perigeeKm: geometry.perigeeKm,
    apogeeKm: geometry.apogeeKm,
  });

  if (orbitType === "UNKNOWN") {
    return { valid: false, reason: `Non-physical orbital regime for NORAD ${noradId}` };
  }

  const state = propagateTemeState(satrec, referenceUtc);
  if (
    !state.valid ||
    state.altitudeKm === undefined ||
    state.speedKmS === undefined
  ) {
    return { valid: false, reason: `SGP4 propagation rejected for NORAD ${noradId}: ${state.reason}` };
  }

  const stale = isTleStale(epochUtc, referenceUtc);
  const radToDeg = 180 / Math.PI;
  const argPerigeeDeg = Number.isFinite(satrec.argpo) ? satrec.argpo * radToDeg : 0;
  const meanAnomalyDeg = Number.isFinite(satrec.mo) ? satrec.mo * radToDeg : 0;
  const bstar = Number.isFinite(satrec.bstar) ? satrec.bstar : 0;

  return {
    valid: true,
    noradId,
    alpha5Id: deriveAlpha5Id(noradId),
    name: (name ?? `NORAD-${noradId}`).trim(),
    objectId: typeof ommItem?.OBJECT_ID === "string" ? ommItem.OBJECT_ID : undefined,
    rawObjectType: ommItem?.OBJECT_TYPE,
    rawOmmJson: ommItem ? { ...ommItem } : null,
    tle1,
    tle2,
    orbitType,
    altitudeKm: state.altitudeKm,
    inclinationDeg: Math.round(geometry.inclinationDeg * 100) / 100,
    velocityKmS: Math.round(state.speedKmS * 100) / 100,
    eccentricity: Math.round(geometry.eccentricity * 1e7) / 1e7,
    raanDeg: Math.round(geometry.raanDeg * 100) / 100,
    meanMotion: geometry.meanMotionRevPerDay,
    argumentOfPerigeeDeg: argPerigeeDeg,
    meanAnomalyDeg: meanAnomalyDeg,
    bstar,
    semiMajorAxisKm: geometry.semiMajorAxisKm,
    perigeeAltitudeKm: geometry.perigeeKm,
    apogeeAltitudeKm: geometry.apogeeKm,
    orbitalPeriodMinutes: geometry.periodMinutes,
    epochIso: epochUtc.toISOString(),
    isStale: stale,
    validationStatus: stale ? "stale_warning" : "valid",
  };
}

export interface CatalogFetchResult {
  satellites: ParsedSatelliteData[];
  debris: ParsedDebrisData[];
  feedReports: FeedStatusReport[];
  rejectedRecords: number;
}

/**
 * Fetch and validate satellites and debris/rocket-body catalogs from CelesTrak.
 * Never fabricates orbital parameters or replacement records when feeds fail.
 */
export async function fetchAllCatalogs(
  fetchFn: typeof fetch = fetch,
  referenceUtc: Date = new Date(),
): Promise<CatalogFetchResult> {
  logger.info("Fetching genuine orbital catalogs from CelesTrak GP feeds");

  const satellites: ParsedSatelliteData[] = [];
  const debris: ParsedDebrisData[] = [];
  const feedReports: FeedStatusReport[] = [];
  const seenSatNoradIds = new Set<number>();
  const seenDebrisNoradIds = new Set<number>();
  let totalRejected = 0;

  // 1. Fetch active/station/visual groups
  const satTimeouts: Record<string, number> = {
    stations: 15000,
    visual: 15000,
    active: 45000,
  };

  const satOutcomes = await Promise.all(
    SATELLITE_GROUPS.map((group) => fetchCelestrakGroupBoth(group, satTimeouts[group] ?? 20000, fetchFn)),
  );

  for (const outcome of satOutcomes) {
    let accepted = 0;
    let rejected = outcome.rejectedDuringParse;
    let staleCount = 0;

    const processRecord = (item: CelestrakGpItem | null, threeLe: ThreeLeEntry | null) => {
      const rec = buildValidatedOrbitalRecord(item, threeLe, referenceUtc);
      if (!rec.valid || rec.noradId === undefined || !rec.epochIso || !rec.orbitType) {
        rejected++;
        logger.warn({ group: outcome.group, reason: rec.reason }, "Rejected satellite catalog record");
        return;
      }

      if (rec.isStale) staleCount++;

      const objectClass = classifySpaceObject({
        objectType: rec.rawObjectType,
        name: rec.name,
        objectId: rec.objectId,
        isActiveCatalog: true,
      });

      if (objectClass === "DEBRIS" || objectClass === "ROCKET BODY") {
        if (!seenDebrisNoradIds.has(rec.noradId) && !seenSatNoradIds.has(rec.noradId)) {
          seenDebrisNoradIds.add(rec.noradId);
          debris.push({
            noradId: rec.noradId,
            name: rec.name!,
            tle1: rec.tle1 ?? null,
            tle2: rec.tle2 ?? null,
            objectType: objectClass,
            orbitType: rec.orbitType,
            altitude: rec.altitudeKm!,
            inclination: rec.inclinationDeg!,
            eccentricity: rec.eccentricity!,
            epoch: rec.epochIso,
            isStale: Boolean(rec.isStale),
            alpha5Id: rec.alpha5Id ?? null,
            objectId: rec.objectId ?? null,
            sourceGroup: outcome.group,
            rawOmmJson: rec.rawOmmJson ?? null,
            meanMotion: rec.meanMotion,
            raan: rec.raanDeg,
            argumentOfPerigee: rec.argumentOfPerigeeDeg,
            meanAnomaly: rec.meanAnomalyDeg,
            bstar: rec.bstar,
            semiMajorAxisKm: rec.semiMajorAxisKm,
            perigeeAltitudeKm: rec.perigeeAltitudeKm,
            apogeeAltitudeKm: rec.apogeeAltitudeKm,
            orbitalPeriodMinutes: rec.orbitalPeriodMinutes,
            validationStatus: rec.validationStatus,
          });
          accepted++;
        }
        return;
      }

      if (seenSatNoradIds.has(rec.noradId)) return;
      seenSatNoradIds.add(rec.noradId);

      satellites.push({
        noradId: rec.noradId,
        name: rec.name!,
        tle1: rec.tle1 ?? null,
        tle2: rec.tle2 ?? null,
        orbitType: rec.orbitType,
        objectType: objectClass,
        altitude: rec.altitudeKm!,
        inclination: rec.inclinationDeg!,
        velocity: rec.velocityKmS!,
        eccentricity: rec.eccentricity!,
        raan: rec.raanDeg!,
        epoch: rec.epochIso,
        isStale: Boolean(rec.isStale),
        alpha5Id: rec.alpha5Id ?? null,
        objectId: rec.objectId ?? null,
        sourceGroup: outcome.group,
        rawOmmJson: rec.rawOmmJson ?? null,
        meanMotion: rec.meanMotion,
        argumentOfPerigee: rec.argumentOfPerigeeDeg,
        meanAnomaly: rec.meanAnomalyDeg,
        bstar: rec.bstar,
        semiMajorAxisKm: rec.semiMajorAxisKm,
        perigeeAltitudeKm: rec.perigeeAltitudeKm,
        apogeeAltitudeKm: rec.apogeeAltitudeKm,
        orbitalPeriodMinutes: rec.orbitalPeriodMinutes,
        validationStatus: rec.validationStatus,
      });
      accepted++;
    };

    const matched3leIds = new Set<number>();
    for (const item of outcome.jsonItems) {
      const ommPreview = validateAndParseOmm(item);
      const threeLeMatch =
        ommPreview.noradId !== undefined ? (outcome.threeLeMap.get(ommPreview.noradId) ?? null) : null;
      if (threeLeMatch) matched3leIds.add(threeLeMatch.noradId);
      processRecord(item, threeLeMatch);
    }

    // If JSON omitted items or failed while 3LE succeeded, ingest validated 3LE entries
    for (const [noradId, threeLe] of outcome.threeLeMap.entries()) {
      if (matched3leIds.has(noradId)) continue;
      processRecord(null, threeLe);
    }

    totalRejected += rejected;
    const anyFeedSucceeded = outcome.jsonOk || outcome.threeLeOk;
    let status: FeedConnectionState = "unavailable";
    if (anyFeedSucceeded) {
      if (accepted === 0 && rejected === 0) {
        status = "unavailable";
      } else if (accepted > 0 && staleCount === accepted) {
        status = "stale";
      } else {
        status = "connected";
      }
    } else if (outcome.errorMessage) {
      status = "unavailable";
    }

    feedReports.push({
      feedKey: outcome.feedKey,
      group: outcome.group,
      status,
      lastAttemptAt: referenceUtc.toISOString(),
      lastSuccessAt: anyFeedSucceeded && accepted > 0 ? referenceUtc.toISOString() : null,
      recordCount: accepted,
      rejectedCount: rejected,
      staleCount,
      errorMessage: outcome.errorMessage,
    });
  }

  // 2. Fetch debris / fragmentation / analyst / recent groups without assuming every item is debris
  const debrisOutcomes = await Promise.all(
    DEBRIS_GROUPS.map((group) => fetchCelestrakGroupBoth(group, 20000, fetchFn)),
  );

  for (const outcome of debrisOutcomes) {
    let accepted = 0;
    let rejected = outcome.rejectedDuringParse;
    let staleCount = 0;

    const processDebrisRecord = (item: CelestrakGpItem | null, threeLe: ThreeLeEntry | null) => {
      const rec = buildValidatedOrbitalRecord(item, threeLe, referenceUtc);
      if (!rec.valid || rec.noradId === undefined || !rec.epochIso || !rec.orbitType) {
        rejected++;
        logger.warn({ group: outcome.group, reason: rec.reason }, "Rejected non-payload catalog record");
        return;
      }

      if (rec.isStale) staleCount++;

      // Do not duplicate active payloads already ingested in satellites catalog
      if (seenSatNoradIds.has(rec.noradId) || seenDebrisNoradIds.has(rec.noradId)) {
        return;
      }

      const objectClass = classifySpaceObject({
        objectType: rec.rawObjectType,
        name: rec.name,
        objectId: rec.objectId,
        isActiveCatalog: false,
      });

      seenDebrisNoradIds.add(rec.noradId);
      debris.push({
        noradId: rec.noradId,
        name: rec.name!,
        tle1: rec.tle1 ?? null,
        tle2: rec.tle2 ?? null,
        objectType: objectClass,
        orbitType: rec.orbitType,
        altitude: rec.altitudeKm!,
        inclination: rec.inclinationDeg!,
        eccentricity: rec.eccentricity!,
        epoch: rec.epochIso,
        isStale: Boolean(rec.isStale),
        alpha5Id: rec.alpha5Id ?? null,
        objectId: rec.objectId ?? null,
        sourceGroup: outcome.group,
        rawOmmJson: rec.rawOmmJson ?? null,
        meanMotion: rec.meanMotion,
        raan: rec.raanDeg,
        argumentOfPerigee: rec.argumentOfPerigeeDeg,
        meanAnomaly: rec.meanAnomalyDeg,
        bstar: rec.bstar,
        semiMajorAxisKm: rec.semiMajorAxisKm,
        perigeeAltitudeKm: rec.perigeeAltitudeKm,
        apogeeAltitudeKm: rec.apogeeAltitudeKm,
        orbitalPeriodMinutes: rec.orbitalPeriodMinutes,
        validationStatus: rec.validationStatus,
      });
      accepted++;
    };

    const matched3leIds = new Set<number>();
    for (const item of outcome.jsonItems) {
      const ommPreview = validateAndParseOmm(item);
      const threeLeMatch =
        ommPreview.noradId !== undefined ? (outcome.threeLeMap.get(ommPreview.noradId) ?? null) : null;
      if (threeLeMatch) matched3leIds.add(threeLeMatch.noradId);
      processDebrisRecord(item, threeLeMatch);
    }

    for (const [noradId, threeLe] of outcome.threeLeMap.entries()) {
      if (matched3leIds.has(noradId)) continue;
      processDebrisRecord(null, threeLe);
    }

    totalRejected += rejected;
    const anyFeedSucceeded = outcome.jsonOk || outcome.threeLeOk;
    let status: FeedConnectionState = "unavailable";
    if (anyFeedSucceeded) {
      if (accepted === 0 && rejected === 0 && outcome.jsonItems.length === 0 && outcome.threeLeMap.size === 0) {
        status = "unavailable";
      } else if (accepted > 0 && staleCount === accepted) {
        status = "stale";
      } else {
        status = "connected";
      }
    }

    feedReports.push({
      feedKey: outcome.feedKey,
      group: outcome.group,
      status,
      lastAttemptAt: referenceUtc.toISOString(),
      lastSuccessAt: anyFeedSucceeded ? referenceUtc.toISOString() : null,
      recordCount: accepted,
      rejectedCount: rejected,
      staleCount,
      errorMessage: outcome.errorMessage,
    });
  }

  logger.info(
    {
      satellites: satellites.length,
      debrisAndOther: debris.length,
      rejectedRecords: totalRejected,
    },
    "CelesTrak catalog fetch and validation complete",
  );

  return {
    satellites,
    debris,
    feedReports,
    rejectedRecords: totalRejected,
  };
}

export async function fetchSatellites(fetchFn: typeof fetch = fetch): Promise<ParsedSatelliteData[]> {
  const result = await fetchAllCatalogs(fetchFn);
  return result.satellites;
}

export async function fetchDebris(fetchFn: typeof fetch = fetch): Promise<ParsedDebrisData[]> {
  const result = await fetchAllCatalogs(fetchFn);
  return result.debris;
}
