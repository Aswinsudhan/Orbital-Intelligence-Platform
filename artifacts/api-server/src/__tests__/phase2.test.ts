import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  ALTITUDE_SHELL_BINS,
  CONGESTION_METHODOLOGY_VERSION,
  DETERMINISTIC_ANOMALY_METHOD,
  assignAltitudeShell,
  computeCanonicalTleHash,
  computeCongestionShellSnapshots,
  deriveAlpha5Id,
  detectDeterministicTleAnomalies,
  normalizeValidatedRiskAssessment,
} from "../lib/historical-service";
import { buildHistoricalAnalyticsPayload, INSUFFICIENT_HISTORY_MSG } from "../lib/historical-analytics";
import { buildValidatedOrbitalRecord } from "../lib/celestrak";
import {
  createInitialFeedStore,
  executeRefreshPipeline,
  type HistoricalSpaceObjectInput,
  type HistoricalTleInput,
  type RefreshStorageAdapter,
} from "../lib/refresh-pipeline";
import { parseOmmEpochUtc, WGS84_EARTH_RADIUS_KM } from "../lib/orbital-validation";
import {
  createHistoryRouter,
  type AnomalyHistoryItem,
  type CongestionShellSnapshotItem,
  type HistoryQueryStore,
  type PredictionHistoryItem,
  type RiskHistoryRecord,
  type TleHistoryRecord,
} from "../routes/history-router";

function makeValidOmm(overrides: Record<string, unknown> = {}) {
  return {
    OBJECT_NAME: "ISS (ZARYA)",
    OBJECT_ID: "1998-067A",
    NORAD_CAT_ID: 25544,
    OBJECT_TYPE: "PAYLOAD",
    EPOCH: "2026-12-01T12:00:00.000000",
    MEAN_MOTION: 15.5,
    ECCENTRICITY: 0.0005,
    INCLINATION: 51.64,
    RA_OF_ASC_NODE: 120.5,
    ARG_OF_PERICENTER: 80.2,
    MEAN_ANOMALY: 240.1,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: "U",
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 45000,
    BSTAR: 0.00012,
    MEAN_MOTION_DOT: 0.00004,
    MEAN_MOTION_DDOT: 0,
    ...overrides,
  };
}

test("Canonical TLE hash is deterministic, excludes ingestion time/group, and distinguishes element updates", () => {
  const hashA = computeCanonicalTleHash({
    noradId: 25544,
    epochIso: "2026-12-01T12:00:00.000Z",
    tleLine1: null,
    tleLine2: null,
    meanMotion: 15.5,
    eccentricity: 0.0005,
    inclination: 51.64,
    raan: 120.5,
    argumentOfPerigee: 80.2,
    meanAnomaly: 240.1,
    bstar: 0.00012,
    source: "celestrak",
  });

  const hashSame = computeCanonicalTleHash({
    noradId: 25544,
    epochIso: "2026-12-01T12:00:00Z",
    tleLine1: null,
    tleLine2: null,
    meanMotion: 15.5,
    eccentricity: 0.0005,
    inclination: 51.64,
    raan: 120.5,
    argumentOfPerigee: 80.2,
    meanAnomaly: 240.1,
    bstar: 0.00012,
    source: "CELESTRAK",
  });

  const hashUpdated = computeCanonicalTleHash({
    noradId: 25544,
    epochIso: "2026-12-02T12:00:00.000Z",
    tleLine1: null,
    tleLine2: null,
    meanMotion: 15.52,
    eccentricity: 0.0005,
    inclination: 51.64,
    raan: 120.5,
    argumentOfPerigee: 80.2,
    meanAnomaly: 240.1,
    bstar: 0.00012,
  });

  assert.equal(hashA, hashSame);
  assert.notEqual(hashA, hashUpdated);
  assert.equal(deriveAlpha5Id(100001), "A0001");
  assert.equal(deriveAlpha5Id(25544), null);
});

test("Mock-DB historical pipeline preserves append-only TLE history, Alpha-5 IDs, deduplication, and anomaly detection", async () => {
  const spaceObjects = new Map<number, HistoricalSpaceObjectInput>();
  const tleHistoryRows: Array<HistoricalTleInput & { id: number }> = [];
  const congestionShells: unknown[] = [];
  const anomalies: unknown[] = [];

  const mockAdapter: RefreshStorageAdapter = {
    async upsertSatelliteBatch(chunk) {
      return chunk.length;
    },
    async upsertDebrisBatch(chunk) {
      return {
        debris: chunk.filter((c) => c.objectType === "DEBRIS").length,
        rocketBodies: chunk.filter((c) => c.objectType === "ROCKET BODY").length,
      };
    },
    async upsertSpaceObjectsBatch(chunk) {
      for (const row of chunk) {
        spaceObjects.set(row.noradId, row);
      }
      return chunk.length;
    },
    async insertTleHistoryBatch(chunk) {
      let inserted = 0;
      for (const row of chunk) {
        const dup = tleHistoryRows.some(
          (r) => r.noradId === row.noradId && r.contentHash === row.contentHash,
        );
        if (!dup) {
          tleHistoryRows.push({ ...row, id: tleHistoryRows.length + 1 });
          inserted++;
        }
      }
      return inserted;
    },
    async recordCongestionShellSnapshots(rows) {
      congestionShells.push(...rows);
      return rows.length;
    },
    async detectAndRecordAnomalies(noradIds, detectedAt) {
      let count = 0;
      for (const noradId of noradIds) {
        const rows = tleHistoryRows
          .filter((r) => r.noradId === noradId)
          .sort((a, b) => b.epoch.getTime() - a.epoch.getTime());
        if (rows.length >= 2) {
          const found = detectDeterministicTleAnomalies(rows[1], rows[0], detectedAt);
          anomalies.push(...found);
          count += found.length;
        }
      }
      return count;
    },
    async recordCongestionSnapshot() {},
    async runPostIngestionAnalysis() {},
    async logRefreshOutcome() {},
  };

  const makeCatalogForOmm = (omm: Record<string, unknown>, refIso: string) => {
    const refDate = parseOmmEpochUtc(refIso)!;
    const rec = buildValidatedOrbitalRecord(omm, null, refDate);
    assert.equal(rec.valid, true);
    return {
      satellites: [
        {
          noradId: rec.noradId!,
          name: rec.name!,
          tle1: null,
          tle2: null,
          orbitType: rec.orbitType!,
          objectType: "PAYLOAD" as const,
          altitude: rec.altitudeKm!,
          inclination: rec.inclinationDeg!,
          velocity: rec.velocityKmS!,
          eccentricity: rec.eccentricity!,
          raan: rec.raanDeg!,
          epoch: rec.epochIso!,
          isStale: false,
          alpha5Id: rec.alpha5Id,
          objectId: rec.objectId,
          sourceGroup: "active",
          rawOmmJson: rec.rawOmmJson,
          meanMotion: rec.meanMotion,
          argumentOfPerigee: rec.argumentOfPerigeeDeg,
          meanAnomaly: rec.meanAnomalyDeg,
          bstar: rec.bstar,
          semiMajorAxisKm: rec.semiMajorAxisKm,
          perigeeAltitudeKm: rec.perigeeAltitudeKm,
          apogeeAltitudeKm: rec.apogeeAltitudeKm,
          orbitalPeriodMinutes: rec.orbitalPeriodMinutes,
          validationStatus: rec.validationStatus,
        },
      ],
      debris: [],
      feedReports: [
        {
          feedKey: "active",
          group: "active",
          status: "connected" as const,
          lastAttemptAt: refDate.toISOString(),
          lastSuccessAt: refDate.toISOString(),
          recordCount: 1,
          rejectedCount: 0,
          staleCount: 0,
        },
      ],
      rejectedRecords: 0,
    };
  };

  // Alpha-5 NORAD ID A0001 => 100001
  const alpha5OmmV1 = makeValidOmm({
    NORAD_CAT_ID: "A0001",
    OBJECT_NAME: "ALPHA5-TEST-SAT",
    EPOCH: "2026-12-01T12:00:00.000000",
    MEAN_MOTION: 15.5,
  });

  // 1. First ingestion inserts 1 historical record
  const run1 = await executeRefreshPipeline(
    "test",
    async () => makeCatalogForOmm(alpha5OmmV1, "2026-12-01T12:00:00.000Z"),
    mockAdapter,
    createInitialFeedStore(),
  );
  assert.equal(run1.success, true);
  assert.equal(run1.tleHistoryInserted, 1);
  assert.equal(tleHistoryRows.length, 1);
  assert.equal(spaceObjects.get(100001)?.alpha5Id, "A0001");

  // 2. Identical TLE re-ingestion must NOT duplicate tle_history
  const run2 = await executeRefreshPipeline(
    "test",
    async () => makeCatalogForOmm(alpha5OmmV1, "2026-12-01T14:00:00.000Z"),
    mockAdapter,
    createInitialFeedStore(),
  );
  assert.equal(run2.tleHistoryInserted, 0);
  assert.equal(tleHistoryRows.length, 1);

  // 3. Updated epoch & SMA maneuver (~30+ km SMA drop) appends 2nd record, preserves 1st unchanged, triggers suspected anomaly
  const alpha5OmmV2 = makeValidOmm({
    NORAD_CAT_ID: "A0001",
    OBJECT_NAME: "ALPHA5-TEST-SAT",
    EPOCH: "2026-12-02T12:00:00.000000",
    MEAN_MOTION: 15.3,
  });
  const firstHashSnapshot = tleHistoryRows[0].contentHash;

  const run3 = await executeRefreshPipeline(
    "test",
    async () => makeCatalogForOmm(alpha5OmmV2, "2026-12-02T12:00:00.000Z"),
    mockAdapter,
    createInitialFeedStore(),
  );
  assert.equal(run3.tleHistoryInserted, 1);
  assert.equal(tleHistoryRows.length, 2);
  assert.equal(tleHistoryRows[0].contentHash, firstHashSnapshot);
  assert.ok((run3.anomaliesDetected ?? 0) >= 1);
  assert.equal((anomalies[0] as AnomalyHistoryItem).verificationStatus, "suspected");
  assert.equal((anomalies[0] as AnomalyHistoryItem).detectionMethod, DETERMINISTIC_ANOMALY_METHOD);
});

test("Congestion shell snapshots handle boundaries, all 5 classifications, deduplication, and SMA convention", () => {
  assert.equal(ALTITUDE_SHELL_BINS.length, 8);
  assert.equal(assignAltitudeShell(WGS84_EARTH_RADIUS_KM + 150), null);
  assert.equal(assignAltitudeShell(WGS84_EARTH_RADIUS_KM + 499.9)?.shellLabel, "160-500 km");
  assert.equal(assignAltitudeShell(WGS84_EARTH_RADIUS_KM + 500)?.shellLabel, "500-1000 km");
  assert.equal(assignAltitudeShell(WGS84_EARTH_RADIUS_KM + 45000)?.shellLabel, ">40000 km");

  const ts = new Date("2026-12-05T00:00:00.000Z");
  const { rows, deduplicatedCount, duplicatesDropped, excludedBelow160Km } =
    computeCongestionShellSnapshots(
      [
        { noradId: 1, objectClass: "ACTIVE", orbitRegime: "LEO", semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 400 },
        // Duplicate NORAD ID 1 across another feed -> should be deduplicated
        { noradId: 1, objectClass: "PAYLOAD", orbitRegime: "LEO", semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 400 },
        { noradId: 2, objectClass: "DEBRIS", orbitRegime: "LEO", semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 420 },
        { noradId: 3, objectClass: "ROCKET BODY", orbitRegime: "LEO", semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 450 },
        { noradId: 4, objectClass: "UNKNOWN", orbitRegime: "LEO", semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 480 },
        // Eccentric HEO orbit with SMA altitude 26,560 km -> 20000-30000 km bin
        { noradId: 5, objectClass: "PAYLOAD", orbitRegime: "HEO", semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 26560 },
        // Decaying < 160 km object
        { noradId: 6, objectClass: "DEBRIS", orbitRegime: "LEO", semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 120 },
      ],
      ts,
    );

  assert.equal(deduplicatedCount, 6);
  assert.equal(duplicatesDropped, 1);
  assert.equal(excludedBelow160Km, 1);

  const leoShell = rows.find((r) => r.shellLabel === "160-500 km" && r.orbitalRegime === "LEO");
  assert.ok(leoShell);
  assert.equal(leoShell.totalObjectCount, 4);
  assert.equal(leoShell.payloadCount, 1);
  assert.equal(leoShell.debrisCount, 1);
  assert.equal(leoShell.rocketBodyCount, 1);
  assert.equal(leoShell.unknownCount, 1);
  assert.equal(leoShell.methodologyVersion, CONGESTION_METHODOLOGY_VERSION);
  assert.equal(leoShell.snapshotTime.toISOString(), ts.toISOString());

  const heoShell = rows.find((r) => r.shellLabel === "20000-30000 km" && r.orbitalRegime === "HEO");
  assert.ok(heoShell);
  assert.equal(heoShell.payloadCount, 1);
});

test("Risk assessment guard refuses to persist heuristic/random calculations as scientifically validated", () => {
  assert.throws(() =>
    normalizeValidatedRiskAssessment({
      noradId: 25544,
      assessmentVersion: "v1.0",
      methodology: "legacy_random_heuristic",
      isValidated: true,
      riskScore: 42,
      riskLevel: "medium",
      conjunctionCount: 3,
      minimumMissDistanceKm: 1.5,
      relativeVelocityKmS: 10.2,
      tleHistoryId: 1,
    }),
  );

  assert.throws(() =>
    normalizeValidatedRiskAssessment({
      noradId: 25544,
      assessmentVersion: "v2.0",
      methodology: "sgp4_closest_approach_v2",
      isValidated: true,
      riskScore: 55,
      riskLevel: "medium",
      conjunctionCount: 1,
      minimumMissDistanceKm: null,
      relativeVelocityKmS: 12.1,
      tleHistoryId: 1,
    }),
  );

  const valid = normalizeValidatedRiskAssessment({
    noradId: 25544,
    assessmentVersion: "v2.0",
    methodology: "sgp4_closest_approach_v2",
    isValidated: true,
    riskScore: 30,
    riskLevel: "low",
    conjunctionCount: 1,
    minimumMissDistanceKm: 4.8,
    relativeVelocityKmS: 9.5,
    tleHistoryId: 1,
  });
  assert.equal(valid.isValidated, true);
  assert.equal(valid.riskLevel, "low");
});

test("Historical analytics aggregator refuses to claim trends when fewer than 2 snapshots exist", () => {
  const oneSnapshot: CongestionShellSnapshotItem[] = [
    {
      id: 1,
      snapshotTime: "2026-12-01T00:00:00.000Z",
      altitudeMinKm: 500,
      altitudeMaxKm: 1000,
      shellLabel: "500-1000 km",
      orbitalRegime: "LEO",
      totalObjectCount: 120,
      payloadCount: 80,
      debrisCount: 30,
      rocketBodyCount: 8,
      unknownCount: 2,
      methodologyVersion: CONGESTION_METHODOLOGY_VERSION,
      sourceMetadata: {},
    },
  ];

  const payloadInsufficient = buildHistoricalAnalyticsPayload({
    snapshots: oneSnapshot,
    tleUpdateStats: null,
    validatedRiskTrend: {
      validatedCount: 0,
      unvalidatedCount: 0,
      trendAvailable: false,
      latestAverageScore: null,
      series: [],
    },
    anomalyFrequency: {
      totalEvents: 0,
      suspectedEvents: 0,
      confirmedEvents: 0,
      bySeverity: {},
      byType: {},
    },
  });

  assert.equal(payloadInsufficient.insufficientData, true);
  assert.equal(payloadInsufficient.trendAvailable, false);
  assert.equal(payloadInsufficient.message, INSUFFICIENT_HISTORY_MSG);

  const twoSnapshots = [
    ...oneSnapshot,
    {
      ...oneSnapshot[0],
      id: 2,
      snapshotTime: "2026-12-02T00:00:00.000Z",
      totalObjectCount: 125,
      payloadCount: 85,
    },
  ];
  const payloadReady = buildHistoricalAnalyticsPayload({
    snapshots: twoSnapshots,
    tleUpdateStats: {
      totalRecords: 20,
      distinctObjects: 10,
      updatesLast24h: 10,
      updatesLast7d: 20,
    },
    validatedRiskTrend: {
      validatedCount: 0,
      unvalidatedCount: 0,
      trendAvailable: false,
      latestAverageScore: null,
      series: [],
    },
    anomalyFrequency: {
      totalEvents: 1,
      suspectedEvents: 1,
      confirmedEvents: 0,
      bySeverity: { medium: 1 },
      byType: { semi_major_axis_jump: 1 },
    },
  });

  assert.equal(payloadReady.insufficientData, false);
  assert.equal(payloadReady.trendAvailable, true);
  assert.equal(payloadReady.snapshotCount, 2);
  assert.equal(payloadReady.message, null);
});

test("Historical API routes enforce pagination, bounds, date filtering, Alpha-5 lookup, and version preservation", async () => {
  const tleRecords: TleHistoryRecord[] = [
    {
      id: 2,
      noradId: 100001,
      objectId: "2026-001A",
      epoch: "2026-12-02T00:00:00.000Z",
      ingestedAt: "2026-12-02T01:00:00.000Z",
      source: "celestrak",
      sourceGroup: "active",
      tleLine1: null,
      tleLine2: null,
      rawOmmJson: null,
      meanMotion: 15.2,
      eccentricity: 0.001,
      inclination: 53.0,
      raan: 100,
      argumentOfPerigee: 90,
      meanAnomaly: 180,
      bstar: 0.0001,
      semiMajorAxisKm: 6880,
      perigeeAltitudeKm: 495,
      apogeeAltitudeKm: 508,
      orbitalPeriodMinutes: 94.7,
      validationStatus: "valid",
      contentHash: "hash-2",
    },
    {
      id: 1,
      noradId: 100001,
      objectId: "2026-001A",
      epoch: "2026-12-01T00:00:00.000Z",
      ingestedAt: "2026-12-01T01:00:00.000Z",
      source: "celestrak",
      sourceGroup: "active",
      tleLine1: null,
      tleLine2: null,
      rawOmmJson: null,
      meanMotion: 15.2,
      eccentricity: 0.001,
      inclination: 53.0,
      raan: 98,
      argumentOfPerigee: 90,
      meanAnomaly: 180,
      bstar: 0.0001,
      semiMajorAxisKm: 6880,
      perigeeAltitudeKm: 495,
      apogeeAltitudeKm: 508,
      orbitalPeriodMinutes: 94.7,
      validationStatus: "valid",
      contentHash: "hash-1",
    },
  ];

  const riskRecords: RiskHistoryRecord[] = [
    {
      id: 2,
      noradId: 25544,
      assessmentTime: "2026-12-02T00:00:00.000Z",
      assessmentVersion: "v2.0",
      riskScore: 28,
      riskLevel: "low",
      conjunctionCount: 1,
      minimumMissDistanceKm: 6.2,
      relativeVelocityKmS: 10.1,
      tleHistoryId: 2,
      methodology: "physics_screening_v2",
      isValidated: true,
      assessmentMetadata: {},
    },
    {
      id: 1,
      noradId: 25544,
      assessmentTime: "2026-12-01T00:00:00.000Z",
      assessmentVersion: "v1.0",
      riskScore: 34,
      riskLevel: "medium",
      conjunctionCount: 2,
      minimumMissDistanceKm: 3.1,
      relativeVelocityKmS: 11.4,
      tleHistoryId: 1,
      methodology: "physics_screening_v1",
      isValidated: true,
      assessmentMetadata: {},
    },
  ];

  const predictionRecords: PredictionHistoryItem[] = [
    {
      id: 2,
      modelName: "decay_xgb",
      modelVersion: "v2.0",
      predictionType: "orbital_decay_days",
      noradId: 25544,
      predictedAt: "2026-12-02T00:00:00.000Z",
      predictionHorizon: "30d",
      predictionTargetTime: "2027-01-01T00:00:00.000Z",
      predictionValue: 410,
      predictionMetadata: {},
      confidence: 0.86,
      featureSnapshot: { sma: 6780 },
      trainingDatasetVersion: "ds-2026-11",
    },
    {
      id: 1,
      modelName: "decay_xgb",
      modelVersion: "v1.0",
      predictionType: "orbital_decay_days",
      noradId: 25544,
      predictedAt: "2026-12-01T00:00:00.000Z",
      predictionHorizon: "7d",
      predictionTargetTime: "2026-12-08T00:00:00.000Z",
      predictionValue: 405,
      predictionMetadata: {},
      confidence: 0.81,
      featureSnapshot: { sma: 6781 },
      trainingDatasetVersion: "ds-2026-10",
    },
  ];

  const mockStore: HistoryQueryStore = {
    async queryTleHistory({ noradId, page, limit, from, to }) {
      const filtered = tleRecords.filter((r) => {
        if (r.noradId !== noradId) return false;
        const ts = new Date(r.epoch).getTime();
        if (from && ts < from.getTime()) return false;
        if (to && ts > to.getTime()) return false;
        return true;
      });
      return { total: filtered.length, records: filtered.slice((page - 1) * limit, page * limit) };
    },
    async queryRiskHistory({ noradId, assessmentVersion, page, limit }) {
      const filtered = riskRecords.filter(
        (r) =>
          r.noradId === noradId &&
          (!assessmentVersion || r.assessmentVersion === assessmentVersion),
      );
      return { total: filtered.length, records: filtered.slice((page - 1) * limit, page * limit) };
    },
    async queryCongestionHistory() {
      return { total: 0, distinctSnapshots: 0, records: [] };
    },
    async queryAnomalyHistory() {
      return { total: 0, records: [] };
    },
    async queryPredictionHistory({ modelVersion, predictionHorizon, page, limit }) {
      const filtered = predictionRecords.filter(
        (p) =>
          (!modelVersion || p.modelVersion === modelVersion) &&
          (!predictionHorizon || p.predictionHorizon === predictionHorizon),
      );
      return { total: filtered.length, records: filtered.slice((page - 1) * limit, page * limit) };
    },
  };

  const app = express();
  app.use("/api/history", createHistoryRouter(mockStore));
  const server = app.listen(0);
  const port = (server.address() as { port: number }).port;

  try {
    // 1. Alpha-5 lookup & pagination
    const tleRes = await fetch(`http://127.0.0.1:${port}/api/history/tle/A0001?page=1&limit=1`);
    assert.equal(tleRes.status, 200);
    const tleBody = (await tleRes.json()) as {
      noradId: number;
      total: number;
      hasMore: boolean;
      records: TleHistoryRecord[];
    };
    assert.equal(tleBody.noradId, 100001);
    assert.equal(tleBody.total, 2);
    assert.equal(tleBody.hasMore, true);
    assert.equal(tleBody.records[0].contentHash, "hash-2");

    // 2. Date filtering
    const tleDateRes = await fetch(
      `http://127.0.0.1:${port}/api/history/tle/A0001?from=2026-12-01T12:00:00Z&to=2026-12-03T00:00:00Z`,
    );
    const tleDateBody = (await tleDateRes.json()) as { total: number };
    assert.equal(tleDateBody.total, 1);

    // 3. Reject unbounded query limits & invalid date windows
    const badLimit = await fetch(`http://127.0.0.1:${port}/api/history/tle/25544?limit=500`);
    assert.equal(badLimit.status, 400);

    const badDates = await fetch(
      `http://127.0.0.1:${port}/api/history/congestion?from=2026-12-05T00:00:00Z&to=2026-12-01T00:00:00Z`,
    );
    assert.equal(badDates.status, 400);

    // 4. Risk version comparison preserved across versions
    const riskRes = await fetch(`http://127.0.0.1:${port}/api/history/risk/25544`);
    assert.equal(riskRes.status, 200);
    const riskBody = (await riskRes.json()) as {
      comparison: { latestVersion: string; scoreDelta: number };
      records: RiskHistoryRecord[];
    };
    assert.equal(riskBody.records.length, 2);
    assert.equal(riskBody.comparison.latestVersion, "v2.0");
    assert.equal(riskBody.comparison.scoreDelta, -6);

    // 5. Insufficient congestion snapshots message
    const congRes = await fetch(`http://127.0.0.1:${port}/api/history/congestion`);
    assert.equal(congRes.status, 200);
    const congBody = (await congRes.json()) as { insufficientData: boolean; message: string };
    assert.equal(congBody.insufficientData, true);
    assert.equal(congBody.message, INSUFFICIENT_HISTORY_MSG);

    // 6. Predictions preserve older versions & horizons
    const predAll = await fetch(`http://127.0.0.1:${port}/api/history/predictions`);
    assert.equal(predAll.status, 200);
    const predAllBody = (await predAll.json()) as { total: number };
    assert.equal(predAllBody.total, 2);

    const predV1 = await fetch(
      `http://127.0.0.1:${port}/api/history/predictions?modelVersion=v1.0&predictionHorizon=7d`,
    );
    const predV1Body = (await predV1.json()) as { records: PredictionHistoryItem[] };
    assert.equal(predV1Body.records.length, 1);
    assert.equal(predV1Body.records[0].predictionValue, 405);
  } finally {
    server.close();
  }
});

test("Phase 2.3.1: Refresh pipeline accounts for UNKNOWN objects without omitting or double-counting", async () => {
  let recordedSnapshot: {
    totalObjects: number;
    satellites: number;
    debris: number;
    rocketBodies: number;
  } | null = null;

  const adapter: RefreshStorageAdapter = {
    async upsertSatelliteBatch(chunk) {
      return chunk.length;
    },
    async upsertDebrisBatch(chunk) {
      return {
        debris: chunk.filter((c) => c.objectType === "DEBRIS").length,
        rocketBodies: chunk.filter((c) => c.objectType === "ROCKET BODY").length,
        unknown: chunk.filter((c) => c.objectType === "UNKNOWN").length,
      };
    },
    async recordCongestionSnapshot(counts) {
      recordedSnapshot = counts;
    },
    async runPostIngestionAnalysis() {},
    async logRefreshOutcome() {},
  };

  const summary = await executeRefreshPipeline(
    "phase2_3_1_test",
    async () => ({
      satellites: [
        {
          noradId: 1001,
          name: "SAT-A",
          tle1: null,
          tle2: null,
          orbitType: "LEO",
          objectType: "PAYLOAD",
          altitude: 500,
          inclination: 53,
          velocity: 7.6,
          eccentricity: 0.001,
          raan: 10,
          epoch: "2026-12-10T00:00:00.000Z",
          isStale: false,
        },
      ],
      debris: [
        {
          noradId: 2001,
          name: "DEB-A",
          tle1: null,
          tle2: null,
          orbitType: "LEO",
          objectType: "DEBRIS",
          altitude: 550,
          inclination: 82,
          eccentricity: 0.002,
          epoch: "2026-12-10T00:00:00.000Z",
          isStale: false,
        },
        {
          noradId: 2002,
          name: "RB-A",
          tle1: null,
          tle2: null,
          orbitType: "LEO",
          objectType: "ROCKET BODY",
          altitude: 600,
          inclination: 82,
          eccentricity: 0.003,
          epoch: "2026-12-10T00:00:00.000Z",
          isStale: false,
        },
        {
          noradId: 2003,
          name: "UNK-A",
          tle1: null,
          tle2: null,
          orbitType: "LEO",
          objectType: "UNKNOWN",
          altitude: 620,
          inclination: 98,
          eccentricity: 0.004,
          epoch: "2026-12-10T00:00:00.000Z",
          isStale: false,
        },
      ],
      feedReports: [],
      rejectedRecords: 0,
    }),
    adapter,
    createInitialFeedStore(),
  );

  assert.equal(summary.satellitesFetched, 1);
  assert.equal(summary.debrisFetched, 1);
  assert.equal(summary.rocketBodiesFetched, 1);
  assert.equal(summary.unknownFetched, 1);
  const snap = recordedSnapshot as { totalObjects: number } | null;
  assert.ok(snap);
  assert.equal(snap.totalObjects, 4);
});
