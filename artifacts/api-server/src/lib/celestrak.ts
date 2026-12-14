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

export type CelestrakQueryParam = "GROUP" | "INTDES";
export type CelestrakFormat = "json" | "3le";

export interface CelestrakFeedSpec {
  id: string;
  feedKey: string;
  queryParam: CelestrakQueryParam;
  queryValue: string;
  timeoutMs: number;
  category: "satellite" | "debris";
}

/**
 * Authoritative CelesTrak GP feed definitions:
 * - "1999-025" is Fengyun-1C's international designator, so gp.php requires INTDES=1999-025 (GROUP=1999-025 returns HTTP 200 error text).
 * - "last-30-days" (Last 30 Days' Launches) is a supported CelesTrak GROUP carrying newly cataloged 6-digit NORAD IDs (>=100000),
 *   so it must be requested as OMM JSON (FORMAT=json); FORMAT=3le returns HTTP 404 "No GP data found" for 6-digit objects.
 */
export const CELESTRAK_FEEDS: readonly CelestrakFeedSpec[] = [
  { id: "stations", feedKey: "celestrak_stations", queryParam: "GROUP", queryValue: "stations", timeoutMs: 30000, category: "satellite" },
  { id: "visual", feedKey: "celestrak_visual", queryParam: "GROUP", queryValue: "visual", timeoutMs: 30000, category: "satellite" },
  { id: "active", feedKey: "celestrak_active", queryParam: "GROUP", queryValue: "active", timeoutMs: 45000, category: "satellite" },
  { id: "1999-025", feedKey: "celestrak_1999_025", queryParam: "INTDES", queryValue: "1999-025", timeoutMs: 25000, category: "debris" },
  { id: "iridium-33-debris", feedKey: "celestrak_iridium_33_debris", queryParam: "GROUP", queryValue: "iridium-33-debris", timeoutMs: 20000, category: "debris" },
  { id: "cosmos-2251-debris", feedKey: "celestrak_cosmos_2251_debris", queryParam: "GROUP", queryValue: "cosmos-2251-debris", timeoutMs: 20000, category: "debris" },
  { id: "analyst", feedKey: "celestrak_analyst", queryParam: "GROUP", queryValue: "analyst", timeoutMs: 20000, category: "debris" },
  { id: "last-30-days", feedKey: "celestrak_last_30_days", queryParam: "GROUP", queryValue: "last-30-days", timeoutMs: 20000, category: "debris" },
];

const CELESTRAK_FEED_BY_ID = new Map<string, CelestrakFeedSpec>(
  CELESTRAK_FEEDS.map((spec) => [spec.id.toLowerCase(), spec]),
);

export function feedKeyForGroup(group: string): string {
  return `celestrak_${group.replace(/-/g, "_")}`;
}

export function resolveCelestrakFeed(feedId: string): CelestrakFeedSpec | null {
  if (typeof feedId !== "string") return null;
  const normalized = feedId.trim().toLowerCase();
  if (!normalized) return null;
  return CELESTRAK_FEED_BY_ID.get(normalized) ?? null;
}

export function buildCelestrakFeedUrl(
  feedId: string,
  format: CelestrakFormat = "json",
): string | null {
  const spec = resolveCelestrakFeed(feedId);
  if (!spec) return null;
  return `${CELESTRAK_API_BASE}?${spec.queryParam}=${encodeURIComponent(spec.queryValue)}&FORMAT=${encodeURIComponent(format)}`;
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

export interface FetchErrorDiagnostics {
  errorName: string;
  errorMessage: string;
  causeName: string | null;
  causeCode: string | null;
  causeMessage: string | null;
  errno: string | number | null;
  syscall: string | null;
  hostname: string | null;
  address: string | null;
  port: number | null;
  summary: string;
}

const MAX_DIAGNOSTIC_SUMMARY_LEN = 240;

function truncateDiagnosticText(value: string, maxLen: number = MAX_DIAGNOSTIC_SUMMARY_LEN): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, maxLen - 3)}...`;
}

/**
 * Strip userinfo/credentials and sensitive query params from logged URLs.
 */
export function sanitizeRequestUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/^(key|token|secret|password|auth|api_?key)$/i.test(key)) {
        parsed.searchParams.set(key, "[REDACTED]");
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(/\/\/[^/@]+@/g, "//[REDACTED]@");
  }
}

/**
 * Safely extract transport error + nested Undici/Node cause metadata without throwing
 * on non-Error values or missing causes, and without leaking secrets.
 */
export function extractFetchErrorDiagnostics(
  err: unknown,
  fallbackMessage = "Fetch failed",
): FetchErrorDiagnostics {
  if (err === null || err === undefined) {
    return {
      errorName: "UnknownError",
      errorMessage: fallbackMessage,
      causeName: null,
      causeCode: null,
      causeMessage: null,
      errno: null,
      syscall: null,
      hostname: null,
      address: null,
      port: null,
      summary: fallbackMessage,
    };
  }

  if (typeof err === "string") {
    const msg = truncateDiagnosticText(err.trim() || fallbackMessage);
    return {
      errorName: "StringError",
      errorMessage: msg,
      causeName: null,
      causeCode: null,
      causeMessage: null,
      errno: null,
      syscall: null,
      hostname: null,
      address: null,
      port: null,
      summary: msg,
    };
  }

  if (typeof err !== "object") {
    const msg = truncateDiagnosticText(String(err) || fallbackMessage);
    return {
      errorName: typeof err,
      errorMessage: msg,
      causeName: null,
      causeCode: null,
      causeMessage: null,
      errno: null,
      syscall: null,
      hostname: null,
      address: null,
      port: null,
      summary: msg,
    };
  }

  const errRecord = err as Record<string, unknown>;
  const errorName =
    err instanceof Error
      ? err.name
      : typeof errRecord.name === "string" && errRecord.name.trim()
        ? errRecord.name
        : "NonErrorObject";
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof errRecord.message === "string"
        ? errRecord.message
        : "";
  const errorMessage = truncateDiagnosticText(rawMessage.trim() || fallbackMessage);

  const rawCause = errRecord.cause;
  let causeObj: Record<string, unknown> | null =
    rawCause && typeof rawCause === "object" ? (rawCause as Record<string, unknown>) : null;

  // Handle AggregateError inside cause (e.g. Node dual-stack connect attempts)
  if (
    causeObj &&
    !causeObj.code &&
    Array.isArray(causeObj.errors) &&
    causeObj.errors.length > 0 &&
    typeof causeObj.errors[0] === "object" &&
    causeObj.errors[0] !== null
  ) {
    const firstNested = causeObj.errors[0] as Record<string, unknown>;
    causeObj = { ...firstNested, ...causeObj, code: firstNested.code ?? causeObj.code };
  }

  const causeName =
    rawCause instanceof Error
      ? rawCause.name
      : typeof causeObj?.name === "string" && causeObj.name.trim()
        ? causeObj.name
        : null;
  const causeCode =
    typeof causeObj?.code === "string" && causeObj.code.trim() ? causeObj.code.trim() : null;

  const rawCauseMsg =
    rawCause instanceof Error
      ? rawCause.message
      : typeof causeObj?.message === "string"
        ? causeObj.message
        : typeof rawCause === "string"
          ? rawCause
          : null;
  const causeMessage =
    rawCauseMsg && rawCauseMsg.trim() ? truncateDiagnosticText(rawCauseMsg.trim(), 160) : null;

  const errno =
    typeof causeObj?.errno === "number" || typeof causeObj?.errno === "string"
      ? causeObj.errno
      : null;
  const syscall =
    typeof causeObj?.syscall === "string" && causeObj.syscall.trim()
      ? causeObj.syscall.trim()
      : null;
  const hostname =
    typeof causeObj?.hostname === "string" && causeObj.hostname.trim()
      ? causeObj.hostname.trim()
      : null;
  const address =
    typeof causeObj?.address === "string" && causeObj.address.trim()
      ? causeObj.address.trim()
      : null;
  const port =
    typeof causeObj?.port === "number" && Number.isFinite(causeObj.port) ? causeObj.port : null;

  const causeParts: string[] = [];
  if (causeCode) causeParts.push(causeCode);
  if (causeMessage && causeMessage !== errorMessage) causeParts.push(causeMessage);
  else if (!causeCode && causeName && causeName !== errorName) causeParts.push(causeName);

  const summary =
    causeParts.length > 0
      ? truncateDiagnosticText(`${errorMessage} (${causeParts.join(": ")})`)
      : errorMessage;

  return {
    errorName,
    errorMessage,
    causeName,
    causeCode,
    causeMessage,
    errno,
    syscall,
    hostname,
    address,
    port,
    summary,
  };
}

export interface FetchRetryOptions {
  maxRetries?: number;
  retryBaseDelayMs?: number;
}

export interface FetchCatalogsOptions extends FetchRetryOptions {
  /** Maximum CelesTrak groups fetched concurrently (unset preserves legacy parallel behavior). */
  concurrency?: number;
  /** Delay in milliseconds between queued group fetches to avoid burst traffic. */
  interGroupDelayMs?: number;
  /** Fetch JSON and 3LE sequentially within each group rather than concurrently. */
  sequentialFormats?: boolean;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableHttpStatus(status: number): boolean {
  // Never retry auth/rate-limit blocks (403, 429) or client request errors (4xx)
  if (status === 403 || status === 429) return false;
  return status >= 500 && status <= 599;
}

function detectHttp200ProviderError(rawText: string, expectedFormat: CelestrakFormat): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return `Empty HTTP 200 response from CelesTrak ${expectedFormat.toUpperCase()} feed`;
  }

  const singleLine = trimmed.replace(/\s+/g, " ");
  if (
    /^(invalid query|no gp data found|error\b|not found|access denied|forbidden|rate limit|too many requests)/i.test(
      singleLine,
    )
  ) {
    return truncateDiagnosticText(`Provider error in HTTP 200 response: ${singleLine}`);
  }

  if (trimmed.startsWith("<")) {
    return truncateDiagnosticText(`Provider HTML error in HTTP 200 response: ${singleLine}`);
  }

  if (expectedFormat === "json" && !trimmed.startsWith("[") && !trimmed.startsWith("{")) {
    return truncateDiagnosticText(`Unexpected non-JSON HTTP 200 response: ${singleLine}`);
  }

  return null;
}

async function fetchGroupJsonAttempt(
  group: string,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<{ ok: boolean; items: CelestrakGpItem[]; error?: string; retryable: boolean; httpStatus?: number }> {
  const feedSpec = resolveCelestrakFeed(group);
  const url = feedSpec ? buildCelestrakFeedUrl(feedSpec.id, "json") : null;
  if (!feedSpec || !url) {
    const error = `Unsupported or invalid CelesTrak feed identifier: ${truncateDiagnosticText(String(group), 64)}`;
    logger.error(
      {
        group: String(group),
        feedKey: feedKeyForGroup(String(group || "invalid")),
        format: "JSON",
        failureKind: "invalid_feed_identifier",
        errorName: "InvalidFeedError",
        causeCode: null,
        causeMessage: error,
      },
      "Rejected unsupported or invalid CelesTrak feed identifier",
    );
    return { ok: false, items: [], error, retryable: false };
  }

  const feedKey = feedSpec.feedKey;
  const sanitizedUrl = sanitizeRequestUrl(url);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let resp: Response;
  try {
    try {
      resp = await fetchFn(url, {
        signal: controller.signal,
        headers: { ...REQUEST_HEADERS, Accept: "application/json" },
      });
    } catch (err) {
      const diag = extractFetchErrorDiagnostics(err, "JSON fetch failed");
      logger.error(
        {
          group: feedSpec.id,
          feedKey,
          format: "JSON",
          url: sanitizedUrl,
          failureKind: "transport_error",
          phase: "request_headers",
          timeoutMs,
          elapsedMs: Date.now() - startedAt,
          aborted: controller.signal.aborted,
          ...diag,
        },
        "CelesTrak JSON fetch failed",
      );
      return {
        ok: false,
        items: [],
        error: diag.summary,
        retryable: true,
      };
    }

    if (!resp.ok) {
      if (resp.body && !resp.bodyUsed) {
        await resp.body.cancel().catch(() => {});
      }
      const error = `JSON feed HTTP ${resp.status}`;
      logger.error(
        {
          group: feedSpec.id,
          feedKey,
          format: "JSON",
          url: sanitizedUrl,
          failureKind: "http_error",
          httpStatus: resp.status,
          statusText: resp.statusText,
          errorName: "HttpError",
          causeCode: null,
          causeMessage: null,
        },
        "CelesTrak JSON feed returned non-OK HTTP status",
      );
      return {
        ok: false,
        items: [],
        error,
        retryable: isRetryableHttpStatus(resp.status),
        httpStatus: resp.status,
      };
    }

    let rawText: string;
    try {
      rawText = await resp.text();
    } catch (err) {
      if (resp.body && !resp.bodyUsed) {
        await resp.body.cancel().catch(() => {});
      }
      const diag = extractFetchErrorDiagnostics(err, "JSON response body read failed");
      logger.error(
        {
          group: feedSpec.id,
          feedKey,
          format: "JSON",
          url: sanitizedUrl,
          failureKind: "transport_error",
          phase: "response_body",
          httpStatus: resp.status,
          timeoutMs,
          elapsedMs: Date.now() - startedAt,
          aborted: controller.signal.aborted,
          ...diag,
        },
        "CelesTrak JSON response body stream failed",
      );
      return {
        ok: false,
        items: [],
        error: diag.summary,
        retryable: true,
        httpStatus: resp.status,
      };
    }

    const providerError = detectHttp200ProviderError(rawText, "json");
    if (providerError) {
      logger.error(
        {
          group: feedSpec.id,
          feedKey,
          format: "JSON",
          url: sanitizedUrl,
          failureKind: "provider_error",
          httpStatus: resp.status,
          errorName: "ProviderError",
          causeCode: null,
          causeMessage: providerError,
        },
        "CelesTrak JSON feed returned provider error text with HTTP 200",
      );
      return { ok: false, items: [], error: providerError, retryable: false, httpStatus: resp.status };
    }

    let data: unknown;
    try {
      data = JSON.parse(rawText);
    } catch (parseErr) {
      const diag = extractFetchErrorDiagnostics(parseErr, "Invalid JSON payload");
      const error = truncateDiagnosticText(`JSON parse error: ${diag.summary}`);
      logger.error(
        {
          group: feedSpec.id,
          feedKey,
          format: "JSON",
          url: sanitizedUrl,
          failureKind: "json_parse_error",
          httpStatus: resp.status,
          ...diag,
        },
        "CelesTrak JSON feed parsing failed",
      );
      return { ok: false, items: [], error, retryable: false, httpStatus: resp.status };
    }

    if (!Array.isArray(data)) {
      const error = "JSON feed returned non-array payload";
      logger.error(
        {
          group: feedSpec.id,
          feedKey,
          format: "JSON",
          url: sanitizedUrl,
          failureKind: "json_schema_error",
          httpStatus: resp.status,
          errorName: "InvalidPayloadError",
          causeCode: null,
          causeMessage: error,
        },
        "CelesTrak JSON feed returned non-array payload",
      );
      return { ok: false, items: [], error, retryable: false, httpStatus: resp.status };
    }

    return { ok: true, items: data as CelestrakGpItem[], retryable: false, httpStatus: resp.status };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchGroupJson(
  group: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
  retryOptions: FetchRetryOptions = {},
): Promise<{ ok: boolean; items: CelestrakGpItem[]; error?: string }> {
  const maxRetries = Math.max(0, retryOptions.maxRetries ?? 0);
  const baseDelayMs = Math.max(0, retryOptions.retryBaseDelayMs ?? 1500);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetchGroupJsonAttempt(group, timeoutMs, fetchFn);
    if (res.ok || !res.retryable || attempt >= maxRetries) {
      return { ok: res.ok, items: res.items, error: res.error };
    }
    await sleepMs(baseDelayMs * Math.pow(2, attempt));
  }

  return { ok: false, items: [], error: "JSON fetch failed" };
}

async function fetchGroup3leAttempt(
  group: string,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<{ ok: boolean; entries: Map<number, ThreeLeEntry>; rejectedCount: number; error?: string; retryable: boolean }> {
  const feedSpec = resolveCelestrakFeed(group);
  const url = feedSpec ? buildCelestrakFeedUrl(feedSpec.id, "3le") : null;
  if (!feedSpec || !url) {
    const error = `Unsupported or invalid CelesTrak feed identifier: ${truncateDiagnosticText(String(group), 64)}`;
    logger.error(
      {
        group: String(group),
        feedKey: feedKeyForGroup(String(group || "invalid")),
        format: "3LE",
        failureKind: "invalid_feed_identifier",
        errorName: "InvalidFeedError",
        causeCode: null,
        causeMessage: error,
      },
      "Rejected unsupported or invalid CelesTrak feed identifier",
    );
    return { ok: false, entries: new Map(), rejectedCount: 0, error, retryable: false };
  }

  const feedKey = feedSpec.feedKey;
  const sanitizedUrl = sanitizeRequestUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetchFn(url, {
      signal: controller.signal,
      headers: { ...REQUEST_HEADERS, Accept: "text/plain" },
    });
    if (!resp.ok) {
      const error = `3LE feed HTTP ${resp.status}`;
      logger.error(
        {
          group: feedSpec.id,
          feedKey,
          format: "3LE",
          url: sanitizedUrl,
          failureKind: "http_error",
          httpStatus: resp.status,
          statusText: resp.statusText,
          errorName: "HttpError",
          causeCode: null,
          causeMessage: null,
        },
        "CelesTrak 3LE feed returned non-OK HTTP status",
      );
      return {
        ok: false,
        entries: new Map(),
        rejectedCount: 0,
        error,
        retryable: isRetryableHttpStatus(resp.status),
      };
    }
    const text = await resp.text();
    const providerError = detectHttp200ProviderError(text, "3le");
    if (providerError) {
      logger.error(
        {
          group: feedSpec.id,
          feedKey,
          format: "3LE",
          url: sanitizedUrl,
          failureKind: "provider_error",
          httpStatus: resp.status,
          errorName: "ProviderError",
          causeCode: null,
          causeMessage: providerError,
        },
        "CelesTrak 3LE feed returned provider error text with HTTP 200",
      );
      return {
        ok: false,
        entries: new Map(),
        rejectedCount: 0,
        error: providerError,
        retryable: false,
      };
    }
    const parsed = parseThreeLeCatalog(text, feedSpec.id);
    return {
      ok: true,
      entries: parsed.entries,
      rejectedCount: parsed.rejectedCount,
      retryable: false,
    };
  } catch (err) {
    const diag = extractFetchErrorDiagnostics(err, "3LE fetch failed");
    logger.error(
      {
        group: feedSpec.id,
        feedKey,
        format: "3LE",
        url: sanitizedUrl,
        failureKind: "transport_error",
        ...diag,
      },
      "CelesTrak 3LE fetch failed",
    );
    return {
      ok: false,
      entries: new Map(),
      rejectedCount: 0,
      error: diag.summary,
      retryable: true,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchGroup3le(
  group: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
  retryOptions: FetchRetryOptions = {},
): Promise<{ ok: boolean; entries: Map<number, ThreeLeEntry>; rejectedCount: number; error?: string }> {
  const maxRetries = Math.max(0, retryOptions.maxRetries ?? 0);
  const baseDelayMs = Math.max(0, retryOptions.retryBaseDelayMs ?? 1500);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetchGroup3leAttempt(group, timeoutMs, fetchFn);
    if (res.ok || !res.retryable || attempt >= maxRetries) {
      return {
        ok: res.ok,
        entries: res.entries,
        rejectedCount: res.rejectedCount,
        error: res.error,
      };
    }
    await sleepMs(baseDelayMs * Math.pow(2, attempt));
  }

  return { ok: false, entries: new Map(), rejectedCount: 0, error: "3LE fetch failed" };
}

/**
 * Fetch a single CelesTrak dataset once per cycle in CCSDS OMM JSON format.
 * Avoids duplicate JSON + 3LE downloads that violate CelesTrak's usage policy
 * and fail with HTTP 404 for 6-digit catalog IDs (>= 100000).
 */
async function fetchCelestrakFeedJsonOnly(
  group: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
  options: FetchCatalogsOptions = {},
): Promise<GroupFetchOutcome> {
  const retryOpts: FetchRetryOptions = {
    maxRetries: options.maxRetries,
    retryBaseDelayMs: options.retryBaseDelayMs,
  };

  const jsonRes = await fetchGroupJson(group, timeoutMs, fetchFn, retryOpts);

  return {
    group,
    feedKey: feedKeyForGroup(group),
    jsonItems: jsonRes.items,
    threeLeMap: new Map(),
    jsonOk: jsonRes.ok,
    threeLeOk: false,
    rejectedDuringParse: 0,
    errorMessage: !jsonRes.ok ? jsonRes.error : undefined,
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

async function mapGroupsWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number | undefined,
  interGroupDelayMs: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (!concurrency || concurrency >= items.length) {
    return Promise.all(items.map(fn));
  }
  const limit = Math.max(1, Math.floor(concurrency));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      if (idx > 0 && interGroupDelayMs > 0) {
        await sleepMs(interGroupDelayMs);
      }
      results[idx] = await fn(items[idx]);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

/**
 * Fetch and validate satellites and debris/rocket-body catalogs from CelesTrak.
 * Never fabricates orbital parameters or replacement records when feeds fail.
 */
export async function fetchAllCatalogs(
  fetchFn: typeof fetch = fetch,
  referenceUtc: Date = new Date(),
  options: FetchCatalogsOptions = {},
): Promise<CatalogFetchResult> {
  logger.info("Fetching genuine orbital catalogs from CelesTrak GP feeds");

  const satellites: ParsedSatelliteData[] = [];
  const debris: ParsedDebrisData[] = [];
  const feedReports: FeedStatusReport[] = [];
  const seenSatNoradIds = new Set<number>();
  const seenDebrisNoradIds = new Set<number>();
  let totalRejected = 0;

  // 1. Fetch active/station/visual groups
  const satOutcomes = await mapGroupsWithConcurrency(
    SATELLITE_GROUPS,
    options.concurrency,
    options.interGroupDelayMs ?? 0,
    (group) =>
      fetchCelestrakFeedJsonOnly(
        group,
        resolveCelestrakFeed(group)?.timeoutMs ?? 30000,
        fetchFn,
        options,
      ),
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
      if (accepted === 0 && rejected === 0 && outcome.jsonItems.length === 0 && outcome.threeLeMap.size === 0) {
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
      lastSuccessAt: status !== "unavailable" ? referenceUtc.toISOString() : null,
      recordCount: accepted,
      rejectedCount: rejected,
      staleCount,
      errorMessage: outcome.errorMessage,
    });
  }

  // 2. Fetch debris / fragmentation / analyst / recent groups without assuming every item is debris
  if (options.concurrency && (options.interGroupDelayMs ?? 0) > 0) {
    await sleepMs(options.interGroupDelayMs!);
  }
  const debrisOutcomes = await mapGroupsWithConcurrency(
    DEBRIS_GROUPS,
    options.concurrency,
    options.interGroupDelayMs ?? 0,
    (group) =>
      fetchCelestrakFeedJsonOnly(
        group,
        resolveCelestrakFeed(group)?.timeoutMs ?? 20000,
        fetchFn,
        options,
      ),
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
      lastSuccessAt: status !== "unavailable" ? referenceUtc.toISOString() : null,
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
