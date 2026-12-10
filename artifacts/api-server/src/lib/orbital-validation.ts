import * as satellite from "satellite.js";

export type OrbitRegime = "LEO" | "MEO" | "GEO" | "HEO" | "UNKNOWN";
export type SpaceObjectClass = "PAYLOAD" | "ROCKET BODY" | "DEBRIS" | "UNKNOWN";

export const WGS84_EARTH_RADIUS_KM = 6378.137;
export const EARTH_MU_KM3_S2 = 398600.4418;
export const DEFAULT_STALE_TLE_DAYS = 7;

/**
 * Alpha-5 leading character table (USSPACECOM / CelesTrak).
 * Letters 'I' and 'O' are omitted to avoid confusion with '1' and '0'.
 */
const ALPHA5_PREFIXES = "ABCDEFGHJKLMNPQRSTUVWXYZ";

/**
 * Parse a NORAD catalog identifier from either a numeric value or a 5-char TLE field
 * (supporting standard 5-digit numbers 1..99999 and Alpha-5 100000..339999).
 */
export function parseNoradCatalogId(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;

  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 ? raw : null;
  }

  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
  }

  if (/^[A-HJ-NP-Z]\d{4}$/.test(trimmed)) {
    const idx = ALPHA5_PREFIXES.indexOf(trimmed[0]);
    if (idx === -1) return null;
    const prefixValue = 10 + idx;
    const tail = Number.parseInt(trimmed.slice(1), 10);
    return prefixValue * 10000 + tail;
  }

  return null;
}

/**
 * Format a numeric NORAD catalog ID into its 5-character TLE field representation.
 * Supports 1..99999 and Alpha-5 (100000..339999). Returns null if out of TLE range.
 */
export function formatNoradTleField(noradId: number): string | null {
  if (!Number.isInteger(noradId) || noradId < 1) return null;
  if (noradId <= 99999) {
    return String(noradId).padStart(5, "0");
  }
  const block = Math.floor(noradId / 10000) - 10;
  if (block < 0 || block >= ALPHA5_PREFIXES.length) return null;
  const tail = String(noradId % 10000).padStart(4, "0");
  return `${ALPHA5_PREFIXES[block]}${tail}`;
}

/**
 * Compute modulo-10 TLE checksum over characters 0..67.
 */
export function computeTleChecksum(line: string): number {
  let sum = 0;
  for (let i = 0; i < 68 && i < line.length; i++) {
    const ch = line[i];
    if (ch >= "0" && ch <= "9") {
      sum += ch.charCodeAt(0) - 48;
    } else if (ch === "-") {
      sum += 1;
    }
  }
  return sum % 10;
}

/**
 * Validate the checksum digit (character index 68) of a 69-character TLE line.
 */
export function validateTleChecksum(line: string): boolean {
  if (line.length !== 69) return false;
  const checkChar = line[68];
  if (checkChar < "0" || checkChar > "9") return false;
  const expected = computeTleChecksum(line);
  return Number.parseInt(checkChar, 10) === expected;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Convert two-digit TLE year + fractional day-of-year into an exact UTC Date.
 * Uses Date.UTC exclusively so results are identical across all server timezones.
 */
export function parseTleEpochUtc(epochYr: number, epochDays: number): Date | null {
  if (!Number.isInteger(epochYr) || epochYr < 0 || epochYr > 99) return null;
  if (!Number.isFinite(epochDays) || epochDays < 1) return null;

  const fullYear = epochYr < 57 ? 2000 + epochYr : 1900 + epochYr;
  const maxDayExclusive = isLeapYear(fullYear) ? 367 : 366;
  if (epochDays >= maxDayExclusive) return null;

  const jan1UtcMs = Date.UTC(fullYear, 0, 1, 0, 0, 0, 0);
  const epochMs = jan1UtcMs + Math.round((epochDays - 1) * 86400 * 1000);
  const date = new Date(epochMs);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Parse an OMM ISO-8601 epoch timestamp strictly as UTC.
 * CelesTrak GP JSON omits trailing 'Z' on UTC timestamps (e.g. "2026-12-09T21:44:06.443232").
 */
export function parseOmmEpochUtc(rawEpoch: unknown): Date | null {
  if (typeof rawEpoch !== "string") return null;
  const trimmed = rawEpoch.trim();
  if (!trimmed) return null;

  // Reject plain invalid strings and normalize missing timezone suffix to UTC ('Z')
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const isoCandidate = hasTz ? trimmed : `${trimmed}Z`;
  const parsed = new Date(isoCandidate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

export interface TleValidationResult {
  valid: boolean;
  reason?: string;
  noradId?: number;
  tle1?: string;
  tle2?: string;
  epochUtc?: Date;
  satrec?: satellite.SatRec;
}

/**
 * Validate two TLE lines (length, line numbers, catalog ID match, Alpha-5 support,
 * modulo-10 checksums, UTC epoch, satellite.js initialization, and error === 0).
 */
export function validateTleLines(
  rawTle1: unknown,
  rawTle2: unknown,
  expectedNoradId?: number,
): TleValidationResult {
  if (typeof rawTle1 !== "string" || typeof rawTle2 !== "string") {
    return { valid: false, reason: "TLE lines must be strings" };
  }

  const tle1 = rawTle1.replace(/\r?\n$/, "");
  const tle2 = rawTle2.replace(/\r?\n$/, "");

  if (!tle1 || !tle2) {
    return { valid: false, reason: "Empty TLE line" };
  }

  if (tle1.includes("\n") || tle2.includes("\n")) {
    return { valid: false, reason: "Unexpected newline inside TLE line" };
  }

  if (tle1.length !== 69 || tle2.length !== 69) {
    return {
      valid: false,
      reason: `Invalid TLE line length (line1=${tle1.length}, line2=${tle2.length}, expected 69)`,
    };
  }

  if (!tle1.startsWith("1 ") || !tle2.startsWith("2 ")) {
    return { valid: false, reason: "Invalid TLE line numbering (expected '1 ' and '2 ')" };
  }

  if (!validateTleChecksum(tle1) || !validateTleChecksum(tle2)) {
    return { valid: false, reason: "TLE checksum mismatch" };
  }

  const norad1 = parseNoradCatalogId(tle1.slice(2, 7));
  const norad2 = parseNoradCatalogId(tle2.slice(2, 7));
  if (norad1 === null || norad2 === null) {
    return { valid: false, reason: "Invalid NORAD catalog ID in TLE" };
  }
  if (norad1 !== norad2) {
    return { valid: false, reason: `Mismatched NORAD IDs between TLE lines (${norad1} vs ${norad2})` };
  }
  if (expectedNoradId !== undefined && norad1 !== expectedNoradId) {
    return { valid: false, reason: `TLE NORAD ID ${norad1} does not match expected ${expectedNoradId}` };
  }

  const yrStr = tle1.slice(18, 20);
  const daysStr = tle1.slice(20, 32).trim();
  if (!/^\d{2}$/.test(yrStr)) {
    return { valid: false, reason: "Invalid TLE epoch year field" };
  }
  const epochYr = Number.parseInt(yrStr, 10);
  const epochDays = Number.parseFloat(daysStr);
  const epochUtc = parseTleEpochUtc(epochYr, epochDays);
  if (!epochUtc) {
    return { valid: false, reason: "Invalid TLE epoch day-of-year field" };
  }

  let satrec: satellite.SatRec;
  try {
    satrec = satellite.twoline2satrec(tle1, tle2);
  } catch (err) {
    return {
      valid: false,
      reason: `satellite.twoline2satrec threw: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!satrec || satrec.error !== satellite.SatRecError.None) {
    return {
      valid: false,
      reason: `SGP4 initialization error code ${satrec?.error ?? "unknown"}`,
    };
  }

  if (
    !Number.isFinite(satrec.no) ||
    satrec.no <= 0 ||
    !Number.isFinite(satrec.ecco) ||
    satrec.ecco < 0 ||
    satrec.ecco >= 1 ||
    !Number.isFinite(satrec.inclo) ||
    !Number.isFinite(satrec.nodeo)
  ) {
    return { valid: false, reason: "Non-finite or out-of-range orbital elements in SatRec" };
  }

  return {
    valid: true,
    noradId: norad1,
    tle1,
    tle2,
    epochUtc,
    satrec,
  };
}

export interface OmmValidationResult {
  valid: boolean;
  reason?: string;
  noradId?: number;
  name?: string;
  objectId?: string;
  epochUtc?: Date;
  satrec?: satellite.SatRec;
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Validate a CelesTrak/CCSDS OMM JSON record and initialize a SatRec via satellite.json2satrec().
 */
export function validateAndParseOmm(raw: Record<string, unknown>): OmmValidationResult {
  const noradId = parseNoradCatalogId(raw.NORAD_CAT_ID as string | number | undefined);
  if (noradId === null) {
    return { valid: false, reason: "Missing or invalid NORAD_CAT_ID" };
  }

  const epochUtc = parseOmmEpochUtc(raw.EPOCH);
  if (!epochUtc) {
    return { valid: false, reason: `Invalid or missing EPOCH for NORAD ${noradId}` };
  }

  const meanMotion = toFiniteNumber(raw.MEAN_MOTION);
  const eccentricity = toFiniteNumber(raw.ECCENTRICITY);
  const inclination = toFiniteNumber(raw.INCLINATION);
  const raan = toFiniteNumber(raw.RA_OF_ASC_NODE);
  const argPericenter = toFiniteNumber(raw.ARG_OF_PERICENTER);
  const meanAnomaly = toFiniteNumber(raw.MEAN_ANOMALY);
  const bstar = toFiniteNumber(raw.BSTAR);
  const meanMotionDot = toFiniteNumber(raw.MEAN_MOTION_DOT);
  const meanMotionDdot = toFiniteNumber(raw.MEAN_MOTION_DDOT);

  if (
    meanMotion === null ||
    meanMotion <= 0 ||
    eccentricity === null ||
    eccentricity < 0 ||
    eccentricity >= 1 ||
    inclination === null ||
    inclination < 0 ||
    inclination > 180 ||
    raan === null ||
    raan < 0 ||
    raan > 360 ||
    argPericenter === null ||
    argPericenter < 0 ||
    argPericenter > 360 ||
    meanAnomaly === null ||
    meanAnomaly < 0 ||
    meanAnomaly > 360 ||
    bstar === null ||
    meanMotionDot === null ||
    meanMotionDdot === null
  ) {
    return { valid: false, reason: `Missing or out-of-range OMM orbital elements for NORAD ${noradId}` };
  }

  const objectName =
    typeof raw.OBJECT_NAME === "string" && raw.OBJECT_NAME.trim()
      ? raw.OBJECT_NAME.trim()
      : `NORAD-${noradId}`;
  const objectId = typeof raw.OBJECT_ID === "string" ? raw.OBJECT_ID.trim() : "";

  const normalizedOmm: satellite.OMMJsonObject = {
    ...(raw as Record<string, unknown>),
    OBJECT_NAME: objectName,
    OBJECT_ID: objectId,
    NORAD_CAT_ID: noradId,
    EPOCH: epochUtc.toISOString(),
    MEAN_MOTION: meanMotion,
    ECCENTRICITY: eccentricity,
    INCLINATION: inclination,
    RA_OF_ASC_NODE: raan,
    ARG_OF_PERICENTER: argPericenter,
    MEAN_ANOMALY: meanAnomaly,
    BSTAR: bstar,
    MEAN_MOTION_DOT: meanMotionDot,
    MEAN_MOTION_DDOT: meanMotionDdot,
    ELEMENT_SET_NO: (raw.ELEMENT_SET_NO as string | number | undefined) ?? 0,
  };

  let satrec: satellite.SatRec;
  try {
    satrec = satellite.json2satrec(normalizedOmm);
  } catch (err) {
    return {
      valid: false,
      reason: `satellite.json2satrec threw for NORAD ${noradId}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!satrec || satrec.error !== satellite.SatRecError.None) {
    return {
      valid: false,
      reason: `OMM SGP4 initialization error ${satrec?.error ?? "unknown"} for NORAD ${noradId}`,
    };
  }

  return {
    valid: true,
    noradId,
    name: objectName,
    objectId,
    epochUtc,
    satrec,
  };
}

export interface OrbitalElementSummary {
  semiMajorAxisKm: number;
  perigeeKm: number;
  apogeeKm: number;
  meanAltitudeKm: number;
  meanMotionRevPerDay: number;
  periodMinutes: number;
  eccentricity: number;
  inclinationDeg: number;
  raanDeg: number;
}

/**
 * Derive Keplerian geometry (semi-major axis, apogee/perigee altitude over WGS-84,
 * orbital period, inclination, RAAN) directly from a validated SatRec.
 */
export function deriveOrbitalGeometry(satrec: satellite.SatRec): OrbitalElementSummary | null {
  if (!satrec || satrec.error !== satellite.SatRecError.None) return null;
  if (!Number.isFinite(satrec.no) || satrec.no <= 0) return null;
  if (!Number.isFinite(satrec.ecco) || satrec.ecco < 0 || satrec.ecco >= 1) return null;

  const meanMotionRadPerSec = satrec.no / 60;
  const meanMotionRevPerDay = (satrec.no * 1440) / (2 * Math.PI);
  const periodMinutes = (2 * Math.PI) / satrec.no;
  const semiMajorAxisKm = Math.cbrt(EARTH_MU_KM3_S2 / (meanMotionRadPerSec * meanMotionRadPerSec));
  const perigeeKm = semiMajorAxisKm * (1 - satrec.ecco) - WGS84_EARTH_RADIUS_KM;
  const apogeeKm = semiMajorAxisKm * (1 + satrec.ecco) - WGS84_EARTH_RADIUS_KM;
  const meanAltitudeKm = semiMajorAxisKm - WGS84_EARTH_RADIUS_KM;

  return {
    semiMajorAxisKm,
    perigeeKm,
    apogeeKm,
    meanAltitudeKm,
    meanMotionRevPerDay,
    periodMinutes,
    eccentricity: satrec.ecco,
    inclinationDeg: satrec.inclo * (180 / Math.PI),
    raanDeg: satrec.nodeo * (180 / Math.PI),
  };
}

/**
 * Classify orbital regime using semi-major axis, eccentricity, perigee, apogee, and period.
 * Thresholds (WGS-84 equatorial radius 6378.137 km):
 * - UNKNOWN: invalid/non-physical elements (e < 0, e >= 1, n <= 0, perigee < -100 km).
 * - HEO: eccentric orbits (e >= 0.25) or high-apogee transfer/Molniya orbits
 *        (apogee > 20,000 km with perigee < 2,000 km), or super-GEO outside protected GEO zone.
 * - GEO: near-synchronous (0.90 <= n <= 1.10 rev/day, perigee >= 33,786 km, apogee <= 37,786 km, e < 0.15).
 * - LEO: low-eccentricity orbits with apogee <= 2,000 km (e < 0.25).
 * - MEO: remaining non-HEO orbits above LEO and below GEO (apogee > 2,000 km, e < 0.25).
 */
export function classifyOrbitRegime(params: {
  meanMotionRevPerDay: number;
  eccentricity: number;
  perigeeKm: number;
  apogeeKm: number;
}): OrbitRegime {
  const { meanMotionRevPerDay, eccentricity, perigeeKm, apogeeKm } = params;

  if (
    !Number.isFinite(meanMotionRevPerDay) ||
    !Number.isFinite(eccentricity) ||
    !Number.isFinite(perigeeKm) ||
    !Number.isFinite(apogeeKm) ||
    meanMotionRevPerDay <= 0 ||
    eccentricity < 0 ||
    eccentricity >= 1 ||
    perigeeKm < -100
  ) {
    return "UNKNOWN";
  }

  // Highly elliptical / GTO / Molniya / Tundra / super-GEO eccentric
  if (eccentricity >= 0.25 || (apogeeKm > 20000 && perigeeKm < 2000)) {
    return "HEO";
  }

  // Geosynchronous / Geostationary + protected GEO graveyard belt (~35,786 +/- 2,000 km)
  if (
    eccentricity < 0.15 &&
    meanMotionRevPerDay >= 0.9 &&
    meanMotionRevPerDay <= 1.1 &&
    perigeeKm >= 33786 &&
    apogeeKm <= 37786
  ) {
    return "GEO";
  }

  // Low Earth Orbit
  if (apogeeKm <= 2000) {
    return "LEO";
  }

  // Super-GEO high-altitude orbits above GEO belt
  if (perigeeKm > 37786) {
    return "HEO";
  }

  return "MEO";
}

export interface PropagatedTemeState {
  valid: boolean;
  reason?: string;
  errorCode: satellite.SatRecError;
  coordinateFrame: "TEME";
  positionTemeKm?: satellite.EciVec3<satellite.Kilometer>;
  velocityTemeKmS?: satellite.EciVec3<satellite.KilometerPerSecond>;
  speedKmS?: number;
  latitudeDeg?: number;
  longitudeDeg?: number;
  altitudeKm?: number;
}

/**
 * Propagate a validated SatRec at a UTC Date in the TEME reference frame.
 * Checks satrec.error and rejects non-finite or underground states without fallback values.
 */
export function propagateTemeState(satrec: satellite.SatRec, dateUtc: Date): PropagatedTemeState {
  if (!satrec || satrec.error !== satellite.SatRecError.None) {
    return {
      valid: false,
      errorCode: satrec?.error ?? satellite.SatRecError.MeanEccentricityOutOfRange,
      coordinateFrame: "TEME",
      reason: `Cannot propagate invalid SatRec (error=${satrec?.error ?? "null"})`,
    };
  }

  const posVel = satellite.propagate(satrec, dateUtc);

  if (satrec.error !== satellite.SatRecError.None) {
    return {
      valid: false,
      errorCode: satrec.error,
      coordinateFrame: "TEME",
      reason: `SGP4 propagation failed with SatRecError=${satrec.error}`,
    };
  }

  if (
    !posVel ||
    !posVel.position ||
    typeof posVel.position === "boolean" ||
    !posVel.velocity ||
    typeof posVel.velocity === "boolean"
  ) {
    return {
      valid: false,
      errorCode: satrec.error,
      coordinateFrame: "TEME",
      reason: "SGP4 returned empty position/velocity state",
    };
  }

  const pos = posVel.position as satellite.EciVec3<satellite.Kilometer>;
  const vel = posVel.velocity as satellite.EciVec3<satellite.KilometerPerSecond>;

  if (
    !Number.isFinite(pos.x) ||
    !Number.isFinite(pos.y) ||
    !Number.isFinite(pos.z) ||
    !Number.isFinite(vel.x) ||
    !Number.isFinite(vel.y) ||
    !Number.isFinite(vel.z)
  ) {
    return {
      valid: false,
      errorCode: satrec.error,
      coordinateFrame: "TEME",
      reason: "Propagated TEME state contains non-finite values",
    };
  }

  const gmst = satellite.gstime(dateUtc);
  const geo = satellite.eciToGeodetic(pos, gmst);
  const latitudeDeg = satellite.degreesLat(geo.latitude);
  const longitudeDeg = satellite.degreesLong(geo.longitude);
  const altitudeKm = geo.height;

  if (
    !Number.isFinite(latitudeDeg) ||
    !Number.isFinite(longitudeDeg) ||
    !Number.isFinite(altitudeKm) ||
    altitudeKm < -100
  ) {
    return {
      valid: false,
      errorCode: satrec.error,
      coordinateFrame: "TEME",
      reason: "Geodetic conversion yielded invalid or decayed altitude",
    };
  }

  const speedKmS = Math.sqrt(vel.x ** 2 + vel.y ** 2 + vel.z ** 2);

  return {
    valid: true,
    errorCode: satellite.SatRecError.None,
    coordinateFrame: "TEME",
    positionTemeKm: pos,
    velocityTemeKmS: vel,
    speedKmS: Math.round(speedKmS * 1000) / 1000,
    latitudeDeg: Math.round(latitudeDeg * 10000) / 10000,
    longitudeDeg: Math.round(longitudeDeg * 10000) / 10000,
    altitudeKm: Math.round(altitudeKm * 10) / 10,
  };
}

/**
 * Determine whether a TLE epoch is stale relative to a reference UTC time.
 */
export function isTleStale(
  epochUtc: Date,
  referenceUtc: Date = new Date(),
  staleThresholdDays: number = DEFAULT_STALE_TLE_DAYS,
): boolean {
  const ageDays = (referenceUtc.getTime() - epochUtc.getTime()) / 86400000;
  return ageDays > staleThresholdDays;
}

/**
 * Classify a cataloged space object based on reliable metadata rather than source group alone.
 * Returns one of: PAYLOAD, ROCKET BODY, DEBRIS, UNKNOWN.
 */
export function classifySpaceObject(meta: {
  objectType?: unknown;
  name?: string | null;
  objectId?: string | null;
  isActiveCatalog?: boolean;
}): SpaceObjectClass {
  const rawType = typeof meta.objectType === "string" ? meta.objectType.trim().toUpperCase() : "";
  if (rawType === "PAYLOAD" || rawType === "PAY") return "PAYLOAD";
  if (rawType === "ROCKET BODY" || rawType === "R/B") return "ROCKET BODY";
  if (rawType === "DEBRIS" || rawType === "DEB") return "DEBRIS";
  if (rawType === "UNKNOWN" || rawType === "TBA") return "UNKNOWN";

  const upperName = (meta.name ?? "").trim().toUpperCase();
  if (/\bR\/B\b/.test(upperName) || /\bROCKET BODY\b/.test(upperName)) {
    return "ROCKET BODY";
  }
  if (/\bDEB\b/.test(upperName) || /\bDEBRIS\b/.test(upperName)) {
    return "DEBRIS";
  }

  // Unattributed / placeholder objects with no valid international designator cannot be assumed debris
  const objectId = (meta.objectId ?? "").trim().toUpperCase();
  if (objectId === "UNKNOWN" || upperName.startsWith("OBJECT ") || upperName === "TBA - TO BE ASSIGNED") {
    return "UNKNOWN";
  }

  if (meta.isActiveCatalog) {
    return "PAYLOAD";
  }

  return "UNKNOWN";
}
