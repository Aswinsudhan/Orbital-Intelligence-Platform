import {
  DEBRIS_GROUPS,
  SATELLITE_GROUPS,
  feedKeyForGroup,
  type CatalogFetchResult,
  type FeedConnectionState,
  type FeedStatusReport,
  type ParsedDebrisData,
  type ParsedSatelliteData,
} from "./celestrak";
import {
  computeCanonicalTleHash,
  computeCongestionShellSnapshots,
  deriveAlpha5Id,
  type CongestionShellSnapshotRow,
  type CongestionSnapshotObject,
} from "./historical-service";
import { logger } from "./logger";
import { WGS84_EARTH_RADIUS_KM, type OrbitRegime, type SpaceObjectClass } from "./orbital-validation";

export const STALE_FEED_THRESHOLD_MS = 24 * 60 * 60 * 1000;

export interface RefreshSummary {
  success: boolean;
  partial?: boolean;
  satellitesFetched: number;
  debrisFetched: number;
  rocketBodiesFetched: number;
  unknownFetched?: number;
  tleHistoryInserted?: number;
  congestionSnapshotsRecorded?: number;
  anomaliesDetected?: number;
  rejectedRecords?: number;
  errorMessage?: string;
}

export interface HistoricalSpaceObjectInput {
  noradId: number;
  alpha5Id: string | null;
  objectId: string | null;
  name: string;
  objectClass: SpaceObjectClass;
  orbitRegime: OrbitRegime;
  seenAt: Date;
}

export interface HistoricalTleInput {
  noradId: number;
  objectId: string | null;
  epoch: Date;
  ingestedAt: Date;
  source: string;
  sourceGroup: string;
  tleLine1: string | null;
  tleLine2: string | null;
  rawOmmJson: Record<string, unknown> | null;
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
  validationStatus: "valid" | "stale_warning";
  contentHash: string;
}

export interface RefreshStorageAdapter {
  upsertSatelliteBatch: (chunk: CatalogFetchResult["satellites"]) => Promise<number>;
  upsertDebrisBatch: (
    chunk: CatalogFetchResult["debris"],
  ) => Promise<{ debris: number; rocketBodies: number; unknown?: number }>;
  upsertSpaceObjectsBatch?: (chunk: HistoricalSpaceObjectInput[]) => Promise<number>;
  insertTleHistoryBatch?: (chunk: HistoricalTleInput[]) => Promise<number>;
  recordCongestionShellSnapshots?: (rows: CongestionShellSnapshotRow[]) => Promise<number>;
  detectAndRecordAnomalies?: (noradIds: number[], detectedAt: Date) => Promise<number>;
  recordCongestionSnapshot: (counts: {
    totalObjects: number;
    satellites: number;
    debris: number;
    rocketBodies: number;
  }) => Promise<void>;
  runPostIngestionAnalysis: () => Promise<void>;
  logRefreshOutcome: (entry: {
    status: "success" | "partial" | "error";
    satellitesFetched: number;
    debrisFetched: number;
    rocketBodiesFetched: number;
    errorMessage?: string;
    triggeredBy: string;
  }) => Promise<void>;
}

export function createInitialFeedStore(): Map<string, FeedStatusReport> {
  const store = new Map<string, FeedStatusReport>();
  for (const group of [...SATELLITE_GROUPS, ...DEBRIS_GROUPS]) {
    const feedKey = feedKeyForGroup(group);
    store.set(feedKey, {
      feedKey,
      group,
      status: "unavailable",
      lastAttemptAt: "",
      lastSuccessAt: null,
      recordCount: 0,
      rejectedCount: 0,
      staleCount: 0,
      errorMessage: "Not synced since server start",
    });
  }
  return store;
}

/**
 * Pure helper to merge new feed fetch reports with prior timestamps and apply staleness checks.
 */
export function computeUpdatedFeedReports(
  incoming: FeedStatusReport[],
  previous: Map<string, FeedStatusReport>,
  now: Date = new Date(),
  staleThresholdMs: number = STALE_FEED_THRESHOLD_MS,
): Map<string, FeedStatusReport> {
  const next = new Map(previous);

  for (const report of incoming) {
    const prev = next.get(report.feedKey);
    const lastSuccessAt = report.lastSuccessAt ?? prev?.lastSuccessAt ?? null;
    let status: FeedConnectionState = report.status;

    if (status === "connected" && lastSuccessAt) {
      const ageMs = now.getTime() - new Date(lastSuccessAt).getTime();
      if (Number.isFinite(ageMs) && ageMs > staleThresholdMs) {
        status = "stale";
      }
    }

    next.set(report.feedKey, {
      ...report,
      status,
      lastSuccessAt,
    });
  }

  return next;
}

export function buildFeedStatusSnapshot(
  store: Map<string, FeedStatusReport>,
  now: Date = new Date(),
  lastKnownDbRefreshAt: Date | null = null,
  staleThresholdMs: number = STALE_FEED_THRESHOLD_MS,
): {
  dataSourceStatus: Record<string, FeedConnectionState>;
  feedDetails: FeedStatusReport[];
} {
  const dataSourceStatus: Record<string, FeedConnectionState> = {};
  const feedDetails: FeedStatusReport[] = [];

  for (const [feedKey, report] of store.entries()) {
    let status: FeedConnectionState = report.status;

    if (report.lastSuccessAt) {
      const ageMs = now.getTime() - new Date(report.lastSuccessAt).getTime();
      if (status === "connected" && Number.isFinite(ageMs) && ageMs > staleThresholdMs) {
        status = "stale";
      }
    } else if (!report.lastAttemptAt && lastKnownDbRefreshAt) {
      const ageMs = now.getTime() - lastKnownDbRefreshAt.getTime();
      status = Number.isFinite(ageMs) && ageMs > staleThresholdMs ? "stale" : "unavailable";
    }

    dataSourceStatus[feedKey] = status;
    feedDetails.push({
      ...report,
      status,
    });
  }

  return { dataSourceStatus, feedDetails };
}

/**
 * Helper to extract canonical historical records from parsed satellite/debris items.
 * Rejects any record lacking genuine finite orbital elements rather than inventing defaults.
 */
export function buildHistoricalRecordsFromCatalog(
  catalog: CatalogFetchResult,
  ingestedAt: Date = new Date(),
): {
  spaceObjects: HistoricalSpaceObjectInput[];
  tleHistory: HistoricalTleInput[];
  snapshotObjects: CongestionSnapshotObject[];
} {
  const spaceObjectsMap = new Map<number, HistoricalSpaceObjectInput>();
  const tleHistory: HistoricalTleInput[] = [];
  const snapshotObjects: CongestionSnapshotObject[] = [];

  const registerItem = (
    item: ParsedSatelliteData | ParsedDebrisData,
    defaultGroup: string,
  ) => {
    const objectClass: SpaceObjectClass = item.objectType ?? "UNKNOWN";
    const orbitRegime: OrbitRegime = item.orbitType ?? "UNKNOWN";

    if (!spaceObjectsMap.has(item.noradId)) {
      spaceObjectsMap.set(item.noradId, {
        noradId: item.noradId,
        alpha5Id: item.alpha5Id ?? deriveAlpha5Id(item.noradId),
        objectId: item.objectId ?? null,
        name: item.name,
        objectClass,
        orbitRegime,
        seenAt: ingestedAt,
      });
    }

    const semiMajorAxisKm =
      item.semiMajorAxisKm ??
      (Number.isFinite(item.altitude) ? item.altitude + WGS84_EARTH_RADIUS_KM : Number.NaN);

    if (Number.isFinite(semiMajorAxisKm)) {
      snapshotObjects.push({
        noradId: item.noradId,
        objectClass,
        orbitRegime,
        semiMajorAxisKm,
      });
    }

    // Only write tle_history when full genuine orbital elements are present and finite
    if (
      item.meanMotion !== undefined &&
      item.meanMotion > 0 &&
      item.eccentricity !== undefined &&
      item.inclination !== undefined &&
      item.raan !== undefined &&
      item.argumentOfPerigee !== undefined &&
      item.meanAnomaly !== undefined &&
      item.bstar !== undefined &&
      item.semiMajorAxisKm !== undefined &&
      item.perigeeAltitudeKm !== undefined &&
      item.apogeeAltitudeKm !== undefined &&
      item.orbitalPeriodMinutes !== undefined
    ) {
      const epochDate = new Date(item.epoch);
      if (Number.isNaN(epochDate.getTime())) return;

      const contentHash = computeCanonicalTleHash({
        noradId: item.noradId,
        epochIso: epochDate.toISOString(),
        tleLine1: item.tle1,
        tleLine2: item.tle2,
        meanMotion: item.meanMotion,
        eccentricity: item.eccentricity,
        inclination: item.inclination,
        raan: item.raan,
        argumentOfPerigee: item.argumentOfPerigee,
        meanAnomaly: item.meanAnomaly,
        bstar: item.bstar,
        source: "celestrak",
      });

      tleHistory.push({
        noradId: item.noradId,
        objectId: item.objectId ?? null,
        epoch: epochDate,
        ingestedAt,
        source: "celestrak",
        sourceGroup: item.sourceGroup ?? defaultGroup,
        tleLine1: item.tle1,
        tleLine2: item.tle2,
        rawOmmJson: item.rawOmmJson ?? null,
        meanMotion: item.meanMotion,
        eccentricity: item.eccentricity,
        inclination: item.inclination,
        raan: item.raan,
        argumentOfPerigee: item.argumentOfPerigee,
        meanAnomaly: item.meanAnomaly,
        bstar: item.bstar,
        semiMajorAxisKm: item.semiMajorAxisKm,
        perigeeAltitudeKm: item.perigeeAltitudeKm,
        apogeeAltitudeKm: item.apogeeAltitudeKm,
        orbitalPeriodMinutes: item.orbitalPeriodMinutes,
        validationStatus: item.validationStatus ?? (item.isStale ? "stale_warning" : "valid"),
        contentHash,
      });
    }
  };

  for (const sat of catalog.satellites) {
    registerItem(sat, "active");
  }
  for (const deb of catalog.debris) {
    registerItem(deb, "debris");
  }

  return {
    spaceObjects: Array.from(spaceObjectsMap.values()),
    tleHistory,
    snapshotObjects,
  };
}

/**
 * Execute catalog refresh cleanly with injected fetcher/storage for testability.
 * Preserves existing valid stored records whenever upstream feeds fail or return 0 valid objects.
 */
export async function executeRefreshPipeline(
  triggeredBy: string,
  fetcher: () => Promise<CatalogFetchResult>,
  storage: RefreshStorageAdapter,
  feedStore: Map<string, FeedStatusReport>,
  onSuccessTimestamp?: (date: Date) => void,
): Promise<RefreshSummary> {
  const ingestionTime = new Date();
  const catalog = await fetcher();
  const updatedFeeds = computeUpdatedFeedReports(catalog.feedReports, feedStore);
  for (const [k, v] of updatedFeeds.entries()) {
    feedStore.set(k, v);
  }

  const failedFeeds = catalog.feedReports.filter(
    (f) => f.status === "unavailable" || f.status === "error",
  );

  // Never delete or overwrite existing valid stored data if all feeds failed
  if (catalog.satellites.length === 0 && catalog.debris.length === 0) {
    const errorMessage =
      failedFeeds.length > 0
        ? `Upstream feeds unavailable (${failedFeeds.map((f) => f.group).join(", ")}); retained existing stored data.`
        : "No valid orbital records returned; retained existing stored data.";

    await storage.logRefreshOutcome({
      status: "error",
      satellitesFetched: 0,
      debrisFetched: 0,
      rocketBodiesFetched: 0,
      errorMessage,
      triggeredBy,
    });

    return {
      success: false,
      satellitesFetched: 0,
      debrisFetched: 0,
      rocketBodiesFetched: 0,
      unknownFetched: 0,
      tleHistoryInserted: 0,
      congestionSnapshotsRecorded: 0,
      anomaliesDetected: 0,
      rejectedRecords: catalog.rejectedRecords,
      errorMessage,
    };
  }

  const BATCH_SIZE = 200;
  const { spaceObjects, tleHistory, snapshotObjects } = buildHistoricalRecordsFromCatalog(
    catalog,
    ingestionTime,
  );

  // Step 3a: Upsert space_objects registry before child FK writes
  if (storage.upsertSpaceObjectsBatch && spaceObjects.length > 0) {
    for (let i = 0; i < spaceObjects.length; i += BATCH_SIZE) {
      await storage.upsertSpaceObjectsBatch(spaceObjects.slice(i, i + BATCH_SIZE));
    }
  }

  // Step 3b: Append genuinely new orbital element sets to append-only tle_history
  let tleHistoryInserted = 0;
  if (storage.insertTleHistoryBatch && tleHistory.length > 0) {
    for (let i = 0; i < tleHistory.length; i += BATCH_SIZE) {
      tleHistoryInserted += await storage.insertTleHistoryBatch(
        tleHistory.slice(i, i + BATCH_SIZE),
      );
    }
  }

  // Step 3c: Update current-state satellites & debris tables
  let satellitesFetched = 0;
  for (let i = 0; i < catalog.satellites.length; i += BATCH_SIZE) {
    const chunk = catalog.satellites.slice(i, i + BATCH_SIZE);
    satellitesFetched += await storage.upsertSatelliteBatch(chunk);
  }

  let debrisFetched = 0;
  let rocketBodiesFetched = 0;
  let unknownFetched = 0;
  for (let i = 0; i < catalog.debris.length; i += BATCH_SIZE) {
    const chunk = catalog.debris.slice(i, i + BATCH_SIZE);
    const counts = await storage.upsertDebrisBatch(chunk);
    debrisFetched += counts.debris;
    rocketBodiesFetched += counts.rocketBodies;
    unknownFetched += counts.unknown ?? 0;
  }

  await storage.recordCongestionSnapshot({
    totalObjects: satellitesFetched + debrisFetched + rocketBodiesFetched + unknownFetched,
    satellites: satellitesFetched,
    debris: debrisFetched,
    rocketBodies: rocketBodiesFetched,
  });

  // Step 5: Record deduplicated SMA-altitude shell congestion snapshots
  let congestionSnapshotsRecorded = 0;
  if (storage.recordCongestionShellSnapshots && snapshotObjects.length > 0) {
    const { rows } = computeCongestionShellSnapshots(snapshotObjects, ingestionTime, {
      triggeredBy,
      feedGroups: catalog.feedReports.map((f) => ({ group: f.group, status: f.status })),
    });
    if (rows.length > 0) {
      congestionSnapshotsRecorded = await storage.recordCongestionShellSnapshots(rows);
    }
  }

  // Step 6: Deterministic rule-based anomaly detection on consecutive TLE epochs
  let anomaliesDetected = 0;
  if (storage.detectAndRecordAnomalies && tleHistoryInserted > 0) {
    try {
      const noradIds = Array.from(new Set(tleHistory.map((item) => item.noradId)));
      anomaliesDetected = await storage.detectAndRecordAnomalies(noradIds, ingestionTime);
    } catch (anomalyErr) {
      logger.error({ anomalyErr }, "Deterministic anomaly detection encountered an error");
    }
  }

  try {
    await storage.runPostIngestionAnalysis();
  } catch (analysisErr) {
    logger.error({ analysisErr }, "Post-ingestion risk/collision analysis encountered an error");
  }

  onSuccessTimestamp?.(ingestionTime);
  const isPartial = failedFeeds.length > 0;
  const partialMessage = isPartial
    ? `Partial feed failure: ${failedFeeds.map((f) => f.group).join(", ")}`
    : undefined;

  await storage.logRefreshOutcome({
    status: isPartial ? "partial" : "success",
    satellitesFetched,
    debrisFetched,
    rocketBodiesFetched,
    errorMessage: partialMessage,
    triggeredBy,
  });

  return {
    success: true,
    partial: isPartial,
    satellitesFetched,
    debrisFetched,
    rocketBodiesFetched,
    unknownFetched,
    tleHistoryInserted,
    congestionSnapshotsRecorded,
    anomaliesDetected,
    rejectedRecords: catalog.rejectedRecords,
    errorMessage: partialMessage,
  };
}
