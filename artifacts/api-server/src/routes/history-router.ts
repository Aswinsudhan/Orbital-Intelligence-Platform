import { Router, type IRouter, type Request, type Response } from "express";
import { parseNoradCatalogId } from "../lib/orbital-validation";

export const MAX_HISTORY_PAGE_SIZE = 100;
export const INSUFFICIENT_HISTORY_MESSAGE = "Historical data is still accumulating.";

type QueryDict = Record<string, unknown>;

function firstString(val: unknown): string | undefined {
  if (typeof val === "string") return val;
  if (Array.isArray(val) && typeof val[0] === "string") return val[0];
  return undefined;
}

function parseIntParam(
  query: QueryDict,
  key: string,
  defaultVal: number,
  min: number,
  max?: number,
): { ok: true; value: number } | { ok: false; error: string } {
  const raw = firstString(query[key]);
  if (raw === undefined || raw.trim() === "") {
    return { ok: true, value: defaultVal };
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min) {
    return { ok: false, error: `'${key}' must be an integer >= ${min}` };
  }
  if (max !== undefined && num > max) {
    return { ok: false, error: `'${key}' cannot exceed ${max} records per request` };
  }
  return { ok: true, value: num };
}

function parseIsoParam(
  query: QueryDict,
  key: string,
): { ok: true; value: Date | undefined } | { ok: false; error: string } {
  const raw = firstString(query[key]);
  if (raw === undefined || raw.trim() === "") {
    return { ok: true, value: undefined };
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    return { ok: false, error: `'${key}' must be a valid ISO timestamp` };
  }
  return { ok: true, value: new Date(ms) };
}

function parseOptionalString(
  query: QueryDict,
  key: string,
  maxLen: number = 100,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  const raw = firstString(query[key]);
  if (raw === undefined) return { ok: true, value: undefined };
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    return { ok: false, error: `'${key}' must be between 1 and ${maxLen} characters` };
  }
  return { ok: true, value: trimmed };
}

function parseOptionalEnum<T extends string>(
  query: QueryDict,
  key: string,
  allowed: readonly T[],
): { ok: true; value: T | undefined } | { ok: false; error: string } {
  const raw = firstString(query[key]);
  if (raw === undefined) return { ok: true, value: undefined };
  if (!(allowed as readonly string[]).includes(raw)) {
    return { ok: false, error: `'${key}' must be one of: ${allowed.join(", ")}` };
  }
  return { ok: true, value: raw as T };
}

function parseOptionalNumber(
  query: QueryDict,
  key: string,
  min: number,
  exclusiveMin: boolean = false,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const raw = firstString(query[key]);
  if (raw === undefined || raw.trim() === "") return { ok: true, value: undefined };
  const num = Number(raw);
  if (!Number.isFinite(num) || (exclusiveMin ? num <= min : num < min)) {
    return { ok: false, error: `'${key}' must be a finite number ${exclusiveMin ? ">" : ">="} ${min}` };
  }
  return { ok: true, value: num };
}

function parsePaginationAndDates(
  query: QueryDict,
  defaultLimit: number = 25,
):
  | { ok: true; page: number; limit: number; from?: Date; to?: Date }
  | { ok: false; error: string } {
  const pageRes = parseIntParam(query, "page", 1, 1);
  if (!pageRes.ok) return pageRes;
  const limitRes = parseIntParam(query, "limit", defaultLimit, 1, MAX_HISTORY_PAGE_SIZE);
  if (!limitRes.ok) return limitRes;
  const fromRes = parseIsoParam(query, "from");
  if (!fromRes.ok) return fromRes;
  const toRes = parseIsoParam(query, "to");
  if (!toRes.ok) return toRes;

  const dateErr = validateDateOrder(fromRes.value, toRes.value);
  if (dateErr) return { ok: false, error: dateErr };

  return {
    ok: true,
    page: pageRes.value,
    limit: limitRes.value,
    from: fromRes.value,
    to: toRes.value,
  };
}

export interface TleHistoryRecord {
  id: number;
  noradId: number;
  objectId: string | null;
  epoch: Date | string;
  ingestedAt: Date | string;
  source: string;
  sourceGroup: string;
  tleLine1: string | null;
  tleLine2: string | null;
  rawOmmJson: unknown;
  meanMotion: number;
  eccentricity: number;
  inclination: number;
  raan: number;
  argumentOfPerigee: number;
  meanAnomaly: number;
  bstar: number;
  semiMajorAxisKm: number;
  perigeeAltitudeKm: number;
  apogeeAltitudeKm: number;
  orbitalPeriodMinutes: number;
  validationStatus: string;
  contentHash: string;
}

export interface RiskHistoryRecord {
  id: number;
  noradId: number;
  assessmentTime: Date | string;
  assessmentVersion: string;
  riskScore: number | null;
  riskLevel: string;
  conjunctionCount: number | null;
  minimumMissDistanceKm: number | null;
  relativeVelocityKmS: number | null;
  tleHistoryId: number | null;
  methodology: string;
  isValidated: boolean;
  assessmentMetadata: unknown;
}

export interface CongestionShellSnapshotItem {
  id: number;
  snapshotTime: Date | string;
  altitudeMinKm: number;
  altitudeMaxKm: number | null;
  shellLabel: string;
  orbitalRegime: string;
  totalObjectCount: number;
  payloadCount: number;
  debrisCount: number;
  rocketBodyCount: number;
  unknownCount: number;
  methodologyVersion: string;
  sourceMetadata: unknown;
}

export interface AnomalyHistoryItem {
  id: number;
  noradId: number;
  detectedAt: Date | string;
  anomalyType: string;
  severity: string;
  verificationStatus: string;
  detectionMethod: string;
  baselineTleHistoryId: number;
  comparisonTleHistoryId: number;
  observedValue: number;
  expectedValue: number;
  deviation: number;
  confidence: number | null;
  explanation: string;
  metadata: unknown;
}

export interface PredictionHistoryItem {
  id: number;
  modelName: string;
  modelVersion: string;
  predictionType: string;
  noradId: number | null;
  predictedAt: Date | string;
  predictionHorizon: string;
  predictionTargetTime: Date | string;
  predictionValue: number;
  predictionMetadata: unknown;
  confidence: number | null;
  featureSnapshot: unknown;
  trainingDatasetVersion: string;
}

export interface PaginatedResult<T> {
  total: number;
  records: T[];
}

export interface HistoryQueryStore {
  queryTleHistory: (params: {
    noradId: number;
    page: number;
    limit: number;
    from?: Date;
    to?: Date;
  }) => Promise<PaginatedResult<TleHistoryRecord>>;

  queryRiskHistory: (params: {
    noradId: number;
    page: number;
    limit: number;
    from?: Date;
    to?: Date;
    assessmentVersion?: string;
    includeUnvalidated: boolean;
  }) => Promise<PaginatedResult<RiskHistoryRecord>>;

  queryCongestionHistory: (params: {
    page: number;
    limit: number;
    from?: Date;
    to?: Date;
    altitudeMinKm?: number;
    altitudeMaxKm?: number;
    orbitalRegime?: string;
  }) => Promise<PaginatedResult<CongestionShellSnapshotItem> & { distinctSnapshots: number }>;

  queryAnomalyHistory: (params: {
    page: number;
    limit: number;
    noradId?: number;
    severity?: string;
    anomalyType?: string;
    from?: Date;
    to?: Date;
  }) => Promise<PaginatedResult<AnomalyHistoryItem>>;

  queryPredictionHistory: (params: {
    page: number;
    limit: number;
    modelName?: string;
    modelVersion?: string;
    predictionType?: string;
    noradId?: number;
    predictionHorizon?: string;
    from?: Date;
    to?: Date;
  }) => Promise<PaginatedResult<PredictionHistoryItem>>;
}

function validateDateOrder(from?: Date, to?: Date): string | null {
  if (from && to && from.getTime() > to.getTime()) {
    return "'from' timestamp must be less than or equal to 'to' timestamp";
  }
  return null;
}

function sendValidationError(res: Response, message: string, details?: unknown): void {
  res.status(400).json({
    error: "Invalid query parameters",
    message,
    ...(details ? { details } : {}),
  });
}

export function createHistoryRouter(store: HistoryQueryStore): IRouter {
  const router: IRouter = Router();

  /**
   * GET /api/history/tle/:noradId
   * Paginated, chronological (latest-first) TLE/OMM history for a catalog object (supports Alpha-5).
   */
  router.get("/tle/:noradId", async (req: Request, res: Response) => {
    try {
      const parsedNorad = parseNoradCatalogId(firstString(req.params.noradId));
      if (parsedNorad === null) {
        return sendValidationError(res, "Invalid NORAD catalog identifier");
      }

      const q = req.query as QueryDict;
      const base = parsePaginationAndDates(q, 25);
      if (!base.ok) return sendValidationError(res, base.error);

      const { page, limit, from, to } = base;

      const { total, records } = await store.queryTleHistory({
        noradId: parsedNorad,
        page,
        limit,
        from,
        to,
      });

      const insufficientData = total === 0;
      res.json({
        noradId: parsedNorad,
        page,
        limit,
        total,
        hasMore: page * limit < total,
        insufficientData,
        ...(insufficientData ? { message: INSUFFICIENT_HISTORY_MESSAGE } : {}),
        records,
      });
    } catch (err) {
      req.log?.error({ err }, "Failed to fetch TLE history");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * GET /api/history/risk/:noradId
   * Versioned risk assessment history. Distinguishes validated physics scores from legacy/experimental entries.
   */
  router.get("/risk/:noradId", async (req: Request, res: Response) => {
    try {
      const parsedNorad = parseNoradCatalogId(firstString(req.params.noradId));
      if (parsedNorad === null) {
        return sendValidationError(res, "Invalid NORAD catalog identifier");
      }

      const q = req.query as QueryDict;
      const base = parsePaginationAndDates(q, 25);
      if (!base.ok) return sendValidationError(res, base.error);

      const versionRes = parseOptionalString(q, "assessmentVersion", 100);
      if (!versionRes.ok) return sendValidationError(res, versionRes.error);
      const unvalRes = parseOptionalEnum(q, "includeUnvalidated", ["true", "false"] as const);
      if (!unvalRes.ok) return sendValidationError(res, unvalRes.error);

      const { page, limit, from, to } = base;
      const assessmentVersion = versionRes.value;
      const includeUnvalidated = unvalRes.value === "true";

      const { total, records } = await store.queryRiskHistory({
        noradId: parsedNorad,
        page,
        limit,
        from,
        to,
        assessmentVersion,
        includeUnvalidated,
      });

      const validatedRecords = records.filter(
        (r) => r.isValidated && typeof r.riskScore === "number",
      );
      const comparison =
        validatedRecords.length >= 2
          ? {
              latestVersion: validatedRecords[0].assessmentVersion,
              latestScore: validatedRecords[0].riskScore,
              previousScore: validatedRecords[1].riskScore,
              scoreDelta: Number(
                ((validatedRecords[0].riskScore ?? 0) - (validatedRecords[1].riskScore ?? 0)).toFixed(
                  4,
                ),
              ),
            }
          : null;

      const insufficientData = validatedRecords.length < 2;
      res.json({
        noradId: parsedNorad,
        page,
        limit,
        total,
        hasMore: page * limit < total,
        comparison,
        insufficientData,
        ...(insufficientData ? { message: INSUFFICIENT_HISTORY_MESSAGE } : {}),
        records,
      });
    } catch (err) {
      req.log?.error({ err }, "Failed to fetch risk assessment history");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * GET /api/history/congestion
   * Altitude-shell congestion snapshots (SMA altitude convention, deduplicated across feeds).
   */
  router.get("/congestion", async (req: Request, res: Response) => {
    try {
      const q = req.query as QueryDict;
      const base = parsePaginationAndDates(q, 50);
      if (!base.ok) return sendValidationError(res, base.error);

      const minRes = parseOptionalNumber(q, "altitudeMinKm", 0, false);
      if (!minRes.ok) return sendValidationError(res, minRes.error);
      const maxRes = parseOptionalNumber(q, "altitudeMaxKm", 0, true);
      if (!maxRes.ok) return sendValidationError(res, maxRes.error);
      const regimeRes = parseOptionalEnum(q, "orbitalRegime", [
        "LEO",
        "MEO",
        "GEO",
        "HEO",
        "UNKNOWN",
      ] as const);
      if (!regimeRes.ok) return sendValidationError(res, regimeRes.error);

      const { page, limit, from, to } = base;
      const altitudeMinKm = minRes.value;
      const altitudeMaxKm = maxRes.value;
      const orbitalRegime = regimeRes.value;

      if (
        altitudeMinKm !== undefined &&
        altitudeMaxKm !== undefined &&
        altitudeMinKm > altitudeMaxKm
      ) {
        return sendValidationError(res, "'altitudeMinKm' cannot exceed 'altitudeMaxKm'");
      }

      const { total, records, distinctSnapshots } = await store.queryCongestionHistory({
        page,
        limit,
        from,
        to,
        altitudeMinKm,
        altitudeMaxKm,
        orbitalRegime,
      });

      const insufficientData = distinctSnapshots < 2;
      res.json({
        page,
        limit,
        total,
        hasMore: page * limit < total,
        snapshotCount: distinctSnapshots,
        insufficientData,
        ...(insufficientData ? { message: INSUFFICIENT_HISTORY_MESSAGE } : {}),
        records,
      });
    } catch (err) {
      req.log?.error({ err }, "Failed to fetch congestion history");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * GET /api/history/anomalies
   * Deterministic (and future Isolation Forest) suspected/confirmed anomaly timeline.
   */
  router.get("/anomalies", async (req: Request, res: Response) => {
    try {
      const q = req.query as QueryDict;
      const base = parsePaginationAndDates(q, 25);
      if (!base.ok) return sendValidationError(res, base.error);

      const noradRes = parseOptionalString(q, "noradId", 20);
      if (!noradRes.ok) return sendValidationError(res, noradRes.error);
      const sevRes = parseOptionalEnum(q, "severity", [
        "low",
        "medium",
        "high",
        "critical",
      ] as const);
      if (!sevRes.ok) return sendValidationError(res, sevRes.error);
      const typeRes = parseOptionalString(q, "anomalyType", 80);
      if (!typeRes.ok) return sendValidationError(res, typeRes.error);

      const { page, limit, from, to } = base;
      const noradId = noradRes.value;
      const severity = sevRes.value;
      const anomalyType = typeRes.value;

      let numericNorad: number | undefined;
      if (noradId !== undefined) {
        const parsed = parseNoradCatalogId(noradId);
        if (parsed === null) {
          return sendValidationError(res, "Invalid 'noradId' filter");
        }
        numericNorad = parsed;
      }

      const { total, records } = await store.queryAnomalyHistory({
        page,
        limit,
        noradId: numericNorad,
        severity,
        anomalyType,
        from,
        to,
      });

      res.json({
        page,
        limit,
        total,
        hasMore: page * limit < total,
        insufficientData: total === 0,
        ...(total === 0 ? { message: INSUFFICIENT_HISTORY_MESSAGE } : {}),
        records,
      });
    } catch (err) {
      req.log?.error({ err }, "Failed to fetch anomaly history");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * GET /api/history/predictions
   * Append-only ML prediction ledger preserving model versions, horizons, and feature snapshots.
   */
  router.get("/predictions", async (req: Request, res: Response) => {
    try {
      const q = req.query as QueryDict;
      const base = parsePaginationAndDates(q, 25);
      if (!base.ok) return sendValidationError(res, base.error);

      const modelNameRes = parseOptionalString(q, "modelName", 100);
      if (!modelNameRes.ok) return sendValidationError(res, modelNameRes.error);
      const modelVersionRes = parseOptionalString(q, "modelVersion", 100);
      if (!modelVersionRes.ok) return sendValidationError(res, modelVersionRes.error);
      const predTypeRes = parseOptionalString(q, "predictionType", 100);
      if (!predTypeRes.ok) return sendValidationError(res, predTypeRes.error);
      const noradRes = parseOptionalString(q, "noradId", 20);
      if (!noradRes.ok) return sendValidationError(res, noradRes.error);
      const horizonRes = parseOptionalString(q, "predictionHorizon", 60);
      if (!horizonRes.ok) return sendValidationError(res, horizonRes.error);

      const { page, limit, from, to } = base;
      const modelName = modelNameRes.value;
      const modelVersion = modelVersionRes.value;
      const predictionType = predTypeRes.value;
      const noradId = noradRes.value;
      const predictionHorizon = horizonRes.value;

      let numericNorad: number | undefined;
      if (noradId !== undefined) {
        const parsed = parseNoradCatalogId(noradId);
        if (parsed === null) {
          return sendValidationError(res, "Invalid 'noradId' filter");
        }
        numericNorad = parsed;
      }

      const { total, records } = await store.queryPredictionHistory({
        page,
        limit,
        modelName,
        modelVersion,
        predictionType,
        noradId: numericNorad,
        predictionHorizon,
        from,
        to,
      });

      res.json({
        page,
        limit,
        total,
        hasMore: page * limit < total,
        insufficientData: total === 0,
        ...(total === 0 ? { message: INSUFFICIENT_HISTORY_MESSAGE } : {}),
        records,
      });
    } catch (err) {
      req.log?.error({ err }, "Failed to fetch prediction history");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  return router;
}
