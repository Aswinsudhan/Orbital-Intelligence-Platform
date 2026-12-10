import test from "node:test";
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import {
  anomalyEventsTable,
  congestionShellSnapshotsTable,
  db,
  debrisTable,
  modelPredictionsTable,
  pool,
  riskAssessmentsTable,
  satellitesTable,
  spaceObjectsTable,
  tleHistoryTable,
} from "@workspace/db";
import app from "../app";
import { drizzleStorageAdapter, getCatalogObjectCounts } from "../lib/data-service";
import {
  computeCanonicalTleHash,
  computeCongestionShellSnapshots,
  normalizeValidatedRiskAssessment,
} from "../lib/historical-service";

const TEST_NORAD_ALPHA5 = 339991; // Alpha-5: Z9991
const TEST_NORAD_DEBRIS_UNK = 339992;
const TEST_NORAD_ROLLBACK = 339993;
const TEST_SNAPSHOT_TIME = new Date("2026-12-09T23:59:59.000Z");

async function cleanupFixtures() {
  const testIds = [TEST_NORAD_ALPHA5, TEST_NORAD_DEBRIS_UNK, TEST_NORAD_ROLLBACK];
  await db.delete(satellitesTable).where(inArray(satellitesTable.noradId, testIds));
  await db.delete(debrisTable).where(inArray(debrisTable.noradId, testIds));
  await db.delete(anomalyEventsTable).where(inArray(anomalyEventsTable.noradId, testIds));
  await db.delete(riskAssessmentsTable).where(inArray(riskAssessmentsTable.noradId, testIds));
  await db.delete(modelPredictionsTable).where(inArray(modelPredictionsTable.noradId, testIds));
  await db.delete(tleHistoryTable).where(inArray(tleHistoryTable.noradId, testIds));
  await db.delete(spaceObjectsTable).where(inArray(spaceObjectsTable.noradId, testIds));
  await db
    .delete(congestionShellSnapshotsTable)
    .where(eq(congestionShellSnapshotsTable.snapshotTime, TEST_SNAPSHOT_TIME));
}

test("Live Neon PostgreSQL integration: Phase D (all 14 checks), Phase F & Phase 2.3.1 verification", async (t) => {
  const pgQueryWarnings: string[] = [];
  const onWarning = (w: Error) => {
    if (w.name === "DeprecationWarning" && w.message.includes("client.query()")) {
      pgQueryWarnings.push(w.message);
    }
  };
  process.on("warning", onWarning);

  await cleanupFixtures();
  t.after(async () => {
    process.off("warning", onWarning);
    await cleanupFixtures();
    await pool.end();
  });

  // 1. Live PostgreSQL connection & query
  const ping = await pool.query("SELECT 1 AS ok");
  assert.equal(ping.rows[0]?.ok, 1);

  // 2. Space-object insertion, Alpha-5 ID, and update preserving first_seen_at
  const t1 = new Date("2026-12-01T00:00:00.000Z");
  const t2 = new Date("2026-12-02T00:00:00.000Z");
  const t3 = new Date("2026-12-03T00:00:00.000Z");

  await drizzleStorageAdapter.upsertSpaceObjectsBatch!([
    {
      noradId: TEST_NORAD_ALPHA5,
      alpha5Id: "Z9991",
      objectId: "2026-999A",
      name: "OIP-LIVE-TEST-V1",
      objectClass: "PAYLOAD",
      orbitRegime: "LEO",
      seenAt: t1,
    },
  ]);

  await drizzleStorageAdapter.upsertSpaceObjectsBatch!([
    {
      noradId: TEST_NORAD_ALPHA5,
      alpha5Id: "Z9991",
      objectId: "2026-999A",
      name: "OIP-LIVE-TEST-V2",
      objectClass: "PAYLOAD",
      orbitRegime: "LEO",
      seenAt: t2,
    },
  ]);

  const [objRow] = await db
    .select()
    .from(spaceObjectsTable)
    .where(eq(spaceObjectsTable.noradId, TEST_NORAD_ALPHA5));
  assert.ok(objRow);
  assert.equal(objRow.alpha5Id, "Z9991");
  assert.equal(objRow.name, "OIP-LIVE-TEST-V2");
  assert.equal(objRow.firstSeenAt.toISOString(), t1.toISOString());
  assert.equal(objRow.lastSeenAt.toISOString(), t2.toISOString());

  // 3 & 4 & 5. TLE history insertion, deduplication, and preservation across refreshes
  const makeTleRow = (epoch: Date, ingestedAt: Date, smaKm: number, sourceGroup: string) => ({
    noradId: TEST_NORAD_ALPHA5,
    objectId: "2026-999A",
    epoch,
    ingestedAt,
    source: "celestrak",
    sourceGroup,
    tleLine1: null,
    tleLine2: null,
    rawOmmJson: { NORAD_CAT_ID: TEST_NORAD_ALPHA5, SMA_KM: smaKm },
    meanMotion: 15.2,
    eccentricity: 0.001,
    inclination: 53.0,
    raan: 120.0,
    argumentOfPerigee: 90.0,
    meanAnomaly: 180.0,
    bstar: 0.0001,
    semiMajorAxisKm: smaKm,
    perigeeAltitudeKm: smaKm - 6378.137 - 5,
    apogeeAltitudeKm: smaKm - 6378.137 + 5,
    orbitalPeriodMinutes: 94.5,
    validationStatus: "valid" as const,
    contentHash: computeCanonicalTleHash({
      noradId: TEST_NORAD_ALPHA5,
      epochIso: epoch.toISOString(),
      tleLine1: null,
      tleLine2: null,
      meanMotion: 15.2,
      eccentricity: 0.001,
      inclination: 53.0,
      raan: 120.0,
      argumentOfPerigee: 90.0,
      meanAnomaly: 180.0,
      bstar: 0.0001,
      source: "celestrak",
    }),
  });

  // Note: vary meanMotion slightly per distinct orbital epoch so canonical hash differs naturally
  const v1 = makeTleRow(t1, t1, 6800, "stations");
  const inserted1 = await drizzleStorageAdapter.insertTleHistoryBatch!([v1]);
  assert.equal(inserted1, 1);

  // Repeat identical element set with later ingestedAt & different group -> must deduplicate to 0
  const v1Dup = makeTleRow(t1, t2, 6800, "active");
  const insertedDup = await drizzleStorageAdapter.insertTleHistoryBatch!([v1Dup]);
  assert.equal(insertedDup, 0);

  // New epoch + changed SMA (+35 km) -> appends 2nd record while leaving 1st untouched
  const v2 = {
    ...makeTleRow(t2, t2, 6835, "active"),
    meanMotion: 15.08,
    contentHash: computeCanonicalTleHash({
      noradId: TEST_NORAD_ALPHA5,
      epochIso: t2.toISOString(),
      tleLine1: null,
      tleLine2: null,
      meanMotion: 15.08,
      eccentricity: 0.001,
      inclination: 53.0,
      raan: 120.0,
      argumentOfPerigee: 90.0,
      meanAnomaly: 180.0,
      bstar: 0.0001,
      source: "celestrak",
    }),
  };
  const inserted2 = await drizzleStorageAdapter.insertTleHistoryBatch!([v2]);
  assert.equal(inserted2, 1);

  const tleRows = await db
    .select()
    .from(tleHistoryTable)
    .where(eq(tleHistoryTable.noradId, TEST_NORAD_ALPHA5));
  assert.equal(tleRows.length, 2);
  const v1Db = tleRows.find((r) => r.contentHash === v1.contentHash)!;
  const v2Db = tleRows.find((r) => r.contentHash === v2.contentHash)!;
  assert.equal(v1Db.semiMajorAxisKm, 6800);
  assert.equal(v2Db.semiMajorAxisKm, 6835);

  // 7. Congestion shell snapshot persistence & deduplication
  const { rows: snapRows } = computeCongestionShellSnapshots(
    [
      { noradId: TEST_NORAD_ALPHA5, objectClass: "PAYLOAD", orbitRegime: "LEO", semiMajorAxisKm: 6835 },
      { noradId: 339992, objectClass: "UNKNOWN", orbitRegime: "LEO", semiMajorAxisKm: 6850 },
    ],
    TEST_SNAPSHOT_TIME,
    { testRun: true },
  );
  const snapIns1 = await drizzleStorageAdapter.recordCongestionShellSnapshots!(snapRows);
  const snapIns2 = await drizzleStorageAdapter.recordCongestionShellSnapshots!(snapRows);
  assert.equal(snapIns1, snapRows.length);
  assert.equal(snapIns2, 0);

  // 8. Deterministic anomaly event persistence & duplicate prevention
  const anomIns1 = await drizzleStorageAdapter.detectAndRecordAnomalies!([TEST_NORAD_ALPHA5], t2);
  const anomIns2 = await drizzleStorageAdapter.detectAndRecordAnomalies!([TEST_NORAD_ALPHA5], t2);
  assert.ok(anomIns1 >= 1);
  assert.equal(anomIns2, 0);

  const [anomRow] = await db
    .select()
    .from(anomalyEventsTable)
    .where(eq(anomalyEventsTable.noradId, TEST_NORAD_ALPHA5));
  assert.equal(anomRow.verificationStatus, "suspected");
  assert.equal(anomRow.baselineTleHistoryId, v1Db.id);
  assert.equal(anomRow.comparisonTleHistoryId, v2Db.id);

  // 9. Risk-assessment guard, TLE FK link, and multi-version preservation
  assert.throws(() =>
    normalizeValidatedRiskAssessment({
      noradId: TEST_NORAD_ALPHA5,
      assessmentVersion: "v1.0",
      methodology: "legacy_random_heuristic",
      isValidated: true,
      riskScore: 40,
      riskLevel: "medium",
      conjunctionCount: 1,
      minimumMissDistanceKm: 1.2,
      relativeVelocityKmS: 9.8,
      tleHistoryId: v1Db.id,
    }),
  );

  const unval = normalizeValidatedRiskAssessment({
    noradId: TEST_NORAD_ALPHA5,
    assessmentVersion: "v1.0-exp",
    methodology: "experimental_screening",
    isValidated: false,
    riskScore: 22,
    riskLevel: "experimental",
    conjunctionCount: 1,
    minimumMissDistanceKm: null,
    relativeVelocityKmS: null,
    tleHistoryId: v1Db.id,
  });
  const val2 = normalizeValidatedRiskAssessment({
    noradId: TEST_NORAD_ALPHA5,
    assessmentVersion: "v2.0",
    methodology: "deterministic_closest_approach",
    isValidated: true,
    riskScore: 18,
    riskLevel: "low",
    conjunctionCount: 1,
    minimumMissDistanceKm: 5.4,
    relativeVelocityKmS: 10.1,
    tleHistoryId: v2Db.id,
  });

  await db.insert(riskAssessmentsTable).values([
    { ...unval, assessmentTime: t1 },
    { ...val2, assessmentTime: t2 },
  ]);

  const riskRows = await db
    .select()
    .from(riskAssessmentsTable)
    .where(eq(riskAssessmentsTable.noradId, TEST_NORAD_ALPHA5));
  assert.equal(riskRows.length, 2);

  // 10. Model prediction persistence (multiple versions retained)
  await db.insert(modelPredictionsTable).values([
    {
      modelName: "decay_xgb",
      modelVersion: "v1.0",
      predictionType: "orbital_decay_days",
      noradId: TEST_NORAD_ALPHA5,
      predictedAt: t1,
      predictionHorizon: "7d",
      predictionTargetTime: t2,
      predictionValue: 350,
      confidence: 0.8,
      trainingDatasetVersion: "test-ds-1",
    },
    {
      modelName: "decay_xgb",
      modelVersion: "v2.0",
      predictionType: "orbital_decay_days",
      noradId: TEST_NORAD_ALPHA5,
      predictedAt: t2,
      predictionHorizon: "30d",
      predictionTargetTime: t3,
      predictionValue: 365,
      confidence: 0.85,
      trainingDatasetVersion: "test-ds-2",
    },
  ]);

  // 11. Foreign-key enforcement & ON DELETE RESTRICT verification
  const getPgCode = (err: { code?: string; cause?: { code?: string } }) =>
    err?.code ?? err?.cause?.code;

  await assert.rejects(
    async () =>
      db.insert(tleHistoryTable).values({
        ...v1,
        noradId: 99999999,
        contentHash: "nonexistent-fk-test",
      }),
    (err: { code?: string; cause?: { code?: string } }) => getPgCode(err) === "23503",
  );

  await assert.rejects(
    async () => db.delete(spaceObjectsTable).where(eq(spaceObjectsTable.noradId, TEST_NORAD_ALPHA5)),
    (err: { code?: string; cause?: { code?: string } }) => getPgCode(err) === "23001",
  );

  await assert.rejects(
    async () => db.delete(tleHistoryTable).where(eq(tleHistoryTable.id, v1Db.id)),
    (err: { code?: string; cause?: { code?: string } }) => getPgCode(err) === "23001",
  );

  // 12. Transaction rollback verification
  await assert.rejects(async () =>
    db.transaction(async (tx) => {
      await tx.insert(spaceObjectsTable).values({
        noradId: TEST_NORAD_ROLLBACK,
        alpha5Id: "Z9993",
        name: "SHOULD-ROLLBACK",
        objectClass: "PAYLOAD",
        orbitRegime: "LEO",
        firstSeenAt: t1,
        lastSeenAt: t1,
      });
      throw new Error("Deliberate rollback trigger");
    }),
  );
  const rolledBackRows = await db
    .select()
    .from(spaceObjectsTable)
    .where(eq(spaceObjectsTable.noradId, TEST_NORAD_ROLLBACK));
  assert.equal(rolledBackRows.length, 0);

  // 13. Concurrent duplicate insertion behavior
  const v3 = {
    ...makeTleRow(t3, t3, 6840, "active"),
    meanMotion: 15.05,
    contentHash: computeCanonicalTleHash({
      noradId: TEST_NORAD_ALPHA5,
      epochIso: t3.toISOString(),
      tleLine1: null,
      tleLine2: null,
      meanMotion: 15.05,
      eccentricity: 0.001,
      inclination: 53.0,
      raan: 120.0,
      argumentOfPerigee: 90.0,
      meanAnomaly: 180.0,
      bstar: 0.0001,
      source: "celestrak",
    }),
  };
  const concurrentResults = await Promise.all([
    drizzleStorageAdapter.insertTleHistoryBatch!([v3]),
    drizzleStorageAdapter.insertTleHistoryBatch!([v3]),
    drizzleStorageAdapter.insertTleHistoryBatch!([v3]),
    drizzleStorageAdapter.insertTleHistoryBatch!([v3]),
  ]);
  assert.equal(
    concurrentResults.reduce((a, b) => a + b, 0),
    1,
  );

  // Phase 2.3.1: Multi-row batch upsert with in-batch duplicate NORAD handling & UNKNOWN class accounting
  const satWritten = await drizzleStorageAdapter.upsertSatelliteBatch([
    {
      noradId: TEST_NORAD_ALPHA5,
      name: "OIP-SAT-OLD",
      tle1: null,
      tle2: null,
      orbitType: "LEO",
      objectType: "PAYLOAD",
      altitude: 420,
      inclination: 53,
      velocity: 7.66,
      eccentricity: 0.001,
      raan: 100,
      epoch: t1.toISOString(),
      isStale: false,
    },
    {
      noradId: TEST_NORAD_ALPHA5,
      name: "OIP-SAT-LATEST",
      tle1: null,
      tle2: null,
      orbitType: "LEO",
      objectType: "PAYLOAD",
      altitude: 425,
      inclination: 53,
      velocity: 7.65,
      eccentricity: 0.001,
      raan: 101,
      epoch: t2.toISOString(),
      isStale: false,
    },
  ]);
  assert.equal(satWritten, 1);

  const debCounts = await drizzleStorageAdapter.upsertDebrisBatch([
    {
      noradId: TEST_NORAD_DEBRIS_UNK,
      name: "OIP-TEST-UNKNOWN-OBJ",
      tle1: null,
      tle2: null,
      objectType: "UNKNOWN",
      orbitType: "LEO",
      altitude: 610,
      inclination: 97,
      eccentricity: 0.002,
      epoch: t1.toISOString(),
      isStale: false,
    },
    {
      noradId: TEST_NORAD_ROLLBACK,
      name: "OIP-TEST-RB-OBJ",
      tle1: null,
      tle2: null,
      objectType: "ROCKET BODY",
      orbitType: "LEO",
      altitude: 615,
      inclination: 97,
      eccentricity: 0.002,
      epoch: t1.toISOString(),
      isStale: false,
    },
  ]);
  assert.equal(debCounts.rocketBodies, 1);
  assert.equal(debCounts.unknown, 1);

  const liveCounts = await getCatalogObjectCounts();
  assert.equal(
    liveCounts.totalCatalogObjects,
    liveCounts.satelliteCount +
      liveCounts.debrisCount +
      liveCounts.rocketBodyCount +
      liveCounts.unknownCount,
  );
  assert.ok(liveCounts.unknownCount >= 2);
  assert.equal(pgQueryWarnings.length, 0, "Expected zero pg@9 Promise.all transaction warnings");

  // 14. Historical & Phase 2.3.1 API SQL queries against live Express app + Neon
  const server = app.listen(0);
  const port = (server.address() as { port: number }).port;
  try {
    const lastUpdRes = await fetch(`http://127.0.0.1:${port}/api/last-update`);
    assert.equal(lastUpdRes.status, 200);
    const lastUpdJson = (await lastUpdRes.json()) as {
      satelliteCount: number;
      debrisCount: number;
      rocketBodyCount: number;
      unknownCount: number;
      totalCatalogObjects: number;
    };
    assert.equal(
      lastUpdJson.totalCatalogObjects,
      lastUpdJson.satelliteCount +
        lastUpdJson.debrisCount +
        lastUpdJson.rocketBodyCount +
        lastUpdJson.unknownCount,
    );

    const overviewRes = await fetch(`http://127.0.0.1:${port}/api/analytics/overview`);
    assert.equal(overviewRes.status, 200);
    const overviewJson = (await overviewRes.json()) as {
      totalSatellites: number;
      totalDebris: number;
      totalRocketBodies: number;
      totalUnknown: number;
      totalCatalogObjects: number;
    };
    assert.equal(overviewJson.totalCatalogObjects, lastUpdJson.totalCatalogObjects);

    const debrisUnkRes = await fetch(`http://127.0.0.1:${port}/api/debris?type=unknown&limit=20`);
    assert.equal(debrisUnkRes.status, 200);
    const debrisUnkJson = (await debrisUnkRes.json()) as {
      total: number;
      data: Array<{ objectType: string }>;
    };
    assert.ok(debrisUnkJson.total >= 2);
    assert.ok(debrisUnkJson.data.every((item) => item.objectType === "UNKNOWN"));

    const tleApi = await fetch(`http://127.0.0.1:${port}/api/history/tle/Z9991?page=1&limit=2`);
    assert.equal(tleApi.status, 200);
    const tleJson = (await tleApi.json()) as { noradId: number; total: number; hasMore: boolean };
    assert.equal(tleJson.noradId, TEST_NORAD_ALPHA5);
    assert.equal(tleJson.total, 3);
    assert.equal(tleJson.hasMore, true);

    const riskApi = await fetch(
      `http://127.0.0.1:${port}/api/history/risk/${TEST_NORAD_ALPHA5}?includeUnvalidated=true`,
    );
    assert.equal(riskApi.status, 200);
    const riskJson = (await riskApi.json()) as { total: number; records: unknown[] };
    assert.equal(riskJson.total, 2);

    const congApi = await fetch(`http://127.0.0.1:${port}/api/history/congestion?limit=10`);
    assert.equal(congApi.status, 200);

    const anomApi = await fetch(`http://127.0.0.1:${port}/api/history/anomalies?noradId=Z9991`);
    assert.equal(anomApi.status, 200);
    const anomJson = (await anomApi.json()) as { total: number };
    assert.ok(anomJson.total >= 1);

    const predApi = await fetch(
      `http://127.0.0.1:${port}/api/history/predictions?noradId=${TEST_NORAD_ALPHA5}`,
    );
    assert.equal(predApi.status, 200);
    const predJson = (await predApi.json()) as { total: number };
    assert.equal(predJson.total, 2);

    const histAnalyticsApi = await fetch(`http://127.0.0.1:${port}/api/analytics/historical`);
    assert.equal(histAnalyticsApi.status, 200);
    const histAnalyticsJson = (await histAnalyticsApi.json()) as {
      snapshotCount: number;
      insufficientData: boolean;
      message: string | null;
    };
    assert.ok(histAnalyticsJson.snapshotCount >= 1);
  } finally {
    server.close();
  }
});
