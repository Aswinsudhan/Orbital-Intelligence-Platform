import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import {
  aggregateShellSnapshotsToObservations,
  buildDeterministicForecast,
  circularAngleDistanceDeg,
  computeDeterministicCongestionReport,
  computeDeterministicObjectCongestion,
  computeShellVolumeMillionKm3,
  CONGESTION_INTELLIGENCE_VERSION,
  deduplicateHistoricalSnapshots,
  FORECAST_METHODOLOGY_VERSION,
  MINIMUM_FORECAST_SNAPSHOTS,
  normalizeRaanDeg,
  type CongestionCatalogInput,
  type HistoricalSnapshotObservationInput,
} from "../lib/congestion-intelligence";
import { WGS84_EARTH_RADIUS_KM } from "../lib/orbital-validation";
import {
  GetCongestionDataResponse,
  GetOrbitalForecastResponse,
  ListRiskScoresResponseItem,
} from "@workspace/api-zod";

// ============================================================================
// Congestion Intelligence Unit Tests (Task 6)
// ============================================================================

test("Congestion intelligence is strictly deterministic for identical input", () => {
  const catalog: CongestionCatalogInput[] = [
    {
      noradId: 25544,
      objectClass: "PAYLOAD",
      orbitRegime: "LEO",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 420,
      eccentricity: 0.0005,
      inclinationDeg: 51.64,
      raanDeg: 140.2,
    },
    {
      noradId: 40001,
      objectClass: "DEBRIS",
      orbitRegime: "LEO",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 780,
      eccentricity: 0.01,
      inclinationDeg: 98.6,
      raanDeg: 220.4,
    },
    {
      noradId: 45001,
      objectClass: "ROCKET BODY",
      orbitRegime: "HEO",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 18000,
      eccentricity: 0.72,
      inclinationDeg: 63.4,
      raanDeg: 359.5,
      perigeeAltitudeKm: 350,
      apogeeAltitudeKm: 35650,
    },
  ];

  const reportA = computeDeterministicCongestionReport(catalog);
  const reportB = computeDeterministicCongestionReport(catalog);
  assert.deepStrictEqual(reportA, reportB);
  assert.equal(reportA.methodologyVersion, CONGESTION_INTELLIGENCE_VERSION);
  assert.equal(reportA.volumetricDensityUnit, "objects per 10^6 km^3");
});

test("Empty catalog produces valid empty congestion report with finite bounded shell volumes", () => {
  const report = computeDeterministicCongestionReport([]);
  assert.equal(report.totalUniqueInputObjects, 0);
  assert.equal(report.validObjectsEvaluated, 0);
  assert.equal(report.excludedInvalidOrSuborbitalCount, 0);
  assert.equal(report.shells.length, 8);

  for (const shell of report.shells) {
    assert.equal(shell.objectCount, 0);
    assert.equal(shell.crossingObjectCount, 0);
    if (shell.altitudeMaxKm === null) {
      assert.equal(shell.shellVolumeMillionKm3, null);
      assert.equal(shell.volumetricDensityPerMillionKm3, null);
    } else {
      assert.ok(shell.shellVolumeMillionKm3 !== null && shell.shellVolumeMillionKm3 > 0);
      assert.equal(shell.volumetricDensityPerMillionKm3, 0);
    }
  }

  assert.equal(report.raanDistribution.validCount, 0);
  assert.equal(report.raanDistribution.circularMeanDeg, null);
});

test("Invalid and suborbital orbital elements are excluded cleanly without throwing", () => {
  const catalog: CongestionCatalogInput[] = [
    {
      noradId: 100,
      objectClass: "PAYLOAD",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM - 20, // inside Earth radius
      eccentricity: 0.001,
      inclinationDeg: 50,
    },
    {
      noradId: 101,
      objectClass: "DEBRIS",
      semiMajorAxisKm: Number.NaN,
      meanMotionRevPerDay: -3,
      eccentricity: 0.01,
    },
    {
      noradId: 102,
      objectClass: "DEBRIS",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 550,
      eccentricity: 1.05, // unbound hyperbolic e >= 1
    },
    {
      noradId: 103,
      objectClass: "PAYLOAD",
      meanMotionRevPerDay: 15.2, // valid Kepler fallback
      eccentricity: 0.001,
      inclinationDeg: 53,
      raanDeg: 45,
    },
  ];

  const report = computeDeterministicCongestionReport(catalog);
  assert.equal(report.totalUniqueInputObjects, 4);
  assert.equal(report.validObjectsEvaluated, 1);
  assert.equal(report.excludedInvalidOrSuborbitalCount, 3);
});

test("SMA shell boundaries, spherical volume, and volumetric density calculations are mathematically exact", () => {
  // Check finite spherical shell volume for 160-500 km
  const rInner = WGS84_EARTH_RADIUS_KM + 160;
  const rOuter = WGS84_EARTH_RADIUS_KM + 500;
  const expectedVolMillionKm3 =
    ((4 / 3) * Math.PI * (Math.pow(rOuter, 3) - Math.pow(rInner, 3))) / 1e6;
  const actualVol = computeShellVolumeMillionKm3(160, 500);
  assert.ok(actualVol !== null);
  assert.ok(Math.abs(actualVol - expectedVolMillionKm3) < 1e-6);

  // Open-ended >40,000 km shell omits volume and volumetric density
  assert.equal(computeShellVolumeMillionKm3(40000, null), null);

  // Exact boundary placement: 500 km belongs to [500, 1000), not [160, 500); 45,000 km belongs to >40,000
  const catalog: CongestionCatalogInput[] = [
    {
      noradId: 1,
      objectClass: "PAYLOAD",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 300, // in 160-500 km
      eccentricity: 0,
    },
    {
      noradId: 2,
      objectClass: "DEBRIS",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 500, // boundary: goes to 500-1,000 km
      eccentricity: 0,
    },
    {
      noradId: 3,
      objectClass: "UNKNOWN",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 45000, // >40,000 km open shell
      eccentricity: 0,
    },
  ];

  const report = computeDeterministicCongestionReport(catalog);
  const s160 = report.shells.find((s) => s.shellLabel === "160-500 km")!;
  const s500 = report.shells.find((s) => s.shellLabel === "500-1000 km")!;
  const sTop = report.shells.find((s) => s.shellLabel === ">40000 km")!;

  assert.equal(s160.objectCount, 1);
  assert.equal(s500.objectCount, 1);
  assert.equal(sTop.objectCount, 1);

  assert.ok(s160.volumetricDensityPerMillionKm3 !== null);
  assert.ok(
    Math.abs(s160.volumetricDensityPerMillionKm3 - 1 / expectedVolMillionKm3) < 1e-5,
  );
  assert.equal(sTop.shellVolumeMillionKm3, null);
  assert.equal(sTop.volumetricDensityPerMillionKm3, null);
});

test("Eccentric orbital paths crossing multiple shells keep SMA population distinct from shell crossings", () => {
  // HEO orbit with SMA altitude = 18,000 km (single shell 8,000-20,000 km),
  // perigee = 250 km, apogee = 35,750 km -> crosses 7 shells from 160-500 up to 30,000-40,000 km
  const catalog: CongestionCatalogInput[] = [
    {
      noradId: 9001,
      objectClass: "ROCKET BODY",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 18000,
      eccentricity: 0.728,
      perigeeAltitudeKm: 250,
      apogeeAltitudeKm: 35750,
      inclinationDeg: 63.4,
      raanDeg: 10,
    },
  ];

  const report = computeDeterministicCongestionReport(catalog);
  const smaCountsSum = report.shells.reduce((acc, s) => acc + s.objectCount, 0);
  assert.equal(smaCountsSum, 1, "Object must belong to exactly one SMA shell");

  const smaShell = report.shells.find((s) => s.shellLabel === "8000-20000 km")!;
  assert.equal(smaShell.objectCount, 1);

  const crossedShells = report.shells.filter((s) => s.crossingObjectCount === 1).map((s) => s.shellLabel);
  assert.deepStrictEqual(crossedShells, [
    "160-500 km",
    "500-1000 km",
    "1000-2000 km",
    "2000-8000 km",
    "8000-20000 km",
    "20000-30000 km",
    "30000-40000 km",
  ]);

  const outerShell = report.shells.find((s) => s.shellLabel === ">40000 km")!;
  assert.equal(outerShell.crossingObjectCount, 0);
});

test("Inclination bins and circular RAAN wraparound between 359° and 1° are computed accurately", () => {
  assert.equal(normalizeRaanDeg(-1), 359);
  assert.equal(normalizeRaanDeg(361), 1);
  assert.equal(circularAngleDistanceDeg(359, 1), 2);

  const catalog: CongestionCatalogInput[] = [
    {
      noradId: 10,
      objectClass: "PAYLOAD",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 550,
      eccentricity: 0.001,
      inclinationDeg: 53.0,
      raanDeg: 359.0,
    },
    {
      noradId: 11,
      objectClass: "DEBRIS",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 550,
      eccentricity: 0.001,
      inclinationDeg: 53.2,
      raanDeg: 1.0,
    },
    {
      noradId: 12,
      objectClass: "UNKNOWN",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 600,
      eccentricity: 0.001,
      inclinationDeg: null, // missing inclination handled safely
      raanDeg: null, // missing RAAN handled safely
    },
  ];

  const report = computeDeterministicCongestionReport(catalog);
  assert.equal(report.inclinationDistribution.validCount, 2);
  assert.equal(report.inclinationDistribution.invalidCount, 1);
  const bin45_60 = report.inclinationDistribution.bins.find((b) => b.binLabel === "45-60°")!;
  assert.equal(bin45_60.count, 2);
  assert.equal(bin45_60.percentage, 100);

  // Circular mean of 359° and 1° MUST be 0° (NOT naive arithmetic mean 180°)
  assert.equal(report.raanDistribution.validCount, 2);
  assert.equal(report.raanDistribution.invalidCount, 1);
  assert.equal(report.raanDistribution.circularMeanDeg, 0);
  assert.ok(
    report.raanDistribution.meanResultantLength !== null &&
      report.raanDistribution.meanResultantLength > 0.999,
  );
  assert.equal(report.raanDistribution.peakClusterFractionPct, 100);
  assert.ok(report.raanDistribution.limitation.toLowerCase().includes("raan"));
});

test("Per-object deterministic congestion index excludes Math.random and yields non-negative reproducible metrics", () => {
  const catalog: CongestionCatalogInput[] = [
    {
      noradId: 25544,
      objectClass: "PAYLOAD",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 420,
      eccentricity: 0.0005,
      inclinationDeg: 51.6,
      raanDeg: 359,
    },
    {
      noradId: 99001,
      objectClass: "DEBRIS",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 430,
      eccentricity: 0.001,
      inclinationDeg: 52.0,
      raanDeg: 1, // co-planar within 2° RAAN wraparound
    },
  ];

  const exposure = computeDeterministicObjectCongestion([catalog[0]], catalog);
  const iss = exposure.get(25544);
  assert.ok(iss !== undefined);
  assert.equal(iss.nearbyDebrisCount, 1);
  assert.equal(iss.coplanarPlaneCount, 1);
  assert.ok(iss.orbitCongestionIndex > 0 && iss.orbitCongestionIndex <= 100);
});

// ============================================================================
// Historical Forecast Unit Tests (Task 6)
// ============================================================================

function makeDailySnapshots(counts: number[], startDate = "2026-12-01T00:00:00.000Z"): HistoricalSnapshotObservationInput[] {
  const startMs = new Date(startDate).getTime();
  return counts.map((totalObjects, idx) => {
    const d = new Date(startMs + idx * 86_400_000);
    return {
      runId: `run-${idx + 1}`,
      recordedAt: d,
      totalObjects,
      payloadCount: Math.round(totalObjects * 0.4),
      debrisCount: Math.round(totalObjects * 0.4),
      rocketBodyCount: totalObjects - Math.round(totalObjects * 0.4) * 2,
      unknownCount: 0,
      source: "congestion_shell_snapshots",
    };
  });
}

test("Forecast requires >= 7 valid distinct snapshots; returns insufficientData when < 7", () => {
  const empty = buildDeterministicForecast([], "30d");
  assert.equal(empty.insufficientData, true);
  assert.equal(empty.snapshotCount, 0);
  assert.equal(empty.minimumRequiredSnapshots, MINIMUM_FORECAST_SNAPSHOTS);
  assert.deepStrictEqual(empty.points, []);
  assert.deepStrictEqual(empty.dataPoints, []);
  assert.equal(empty.confidence, null);
  assert.equal(empty.message, "Historical data is still accumulating.");

  const sixSnapshots = makeDailySnapshots([279, 280, 281, 282, 283, 284]);
  const sixRes = buildDeterministicForecast(sixSnapshots, "90d");
  assert.equal(sixRes.insufficientData, true);
  assert.equal(sixRes.snapshotCount, 6);
  assert.equal(sixRes.points.length, 0);
  assert.equal(sixRes.confidence, null);
  assert.equal(sixRes.message, "Historical data is still accumulating.");
});

test("Forecast unlocks cleanly at exactly 7 distinct chronological snapshots without fabricated confidence", () => {
  const sevenSnapshots = makeDailySnapshots([279, 281, 283, 285, 287, 289, 291]);
  const res = buildDeterministicForecast(sevenSnapshots, "30d");

  assert.equal(res.methodology, FORECAST_METHODOLOGY_VERSION);
  assert.equal(res.insufficientData, false);
  assert.equal(res.snapshotCount, 7);
  assert.equal(res.trend, "increasing");
  assert.ok(res.slopePerDay !== null && Math.abs(res.slopePerDay - 2) < 1e-6);
  assert.equal(res.confidence, null);
  assert.equal(res.points.length, 30);
  assert.equal(res.points[0].lower, null);
  assert.equal(res.points[0].upper, null);
  assert.equal(res.points[0].isProjection, true);
  // 7th day is 291 + 2/day * 1 day = 293
  assert.equal(res.points[0].predicted, 293);
});

test("Duplicate run identities and duplicate timestamps do not inflate count or distort forecast trend", () => {
  const sixUnique = makeDailySnapshots([300, 302, 304, 306, 308, 310]);
  // Duplicate both by runId and by timestamp at day 6 to try to reach 7 rows falsely
  const duplicated: HistoricalSnapshotObservationInput[] = [
    ...sixUnique,
    { ...sixUnique[0], totalObjects: 9999 }, // duplicate runId + timestamp
    { ...sixUnique[5], runId: "different-run-same-timestamp", totalObjects: 8888 }, // duplicate timestamp
  ];

  const deduped = deduplicateHistoricalSnapshots(duplicated);
  assert.equal(deduped.length, 6);

  const res = buildDeterministicForecast(duplicated, "30d");
  assert.equal(res.insufficientData, true);
  assert.equal(res.snapshotCount, 6);
});

test("Multi-row congestion_shell_snapshots collapse into one run observation per snapshotTime::methodologyVersion", () => {
  const obs = aggregateShellSnapshotsToObservations([
    {
      snapshotTime: "2026-12-01T00:00:00.000Z",
      methodologyVersion: "v1",
      totalObjectCount: 150,
      payloadCount: 50,
      debrisCount: 80,
      rocketBodyCount: 19,
      unknownCount: 1,
    },
    {
      snapshotTime: "2026-12-01T00:00:00.000Z",
      methodologyVersion: "v1",
      totalObjectCount: 129,
      payloadCount: 30,
      debrisCount: 27,
      rocketBodyCount: 72,
      unknownCount: 0,
    },
  ]);

  assert.equal(obs.length, 1);
  assert.equal(obs[0].runId, "2026-12-01T00:00:00.000Z::v1");
  assert.equal(obs[0].totalObjects, 279);
  assert.equal(obs[0].payloadCount, 80);
  assert.equal(obs[0].debrisCount, 107);
  assert.equal(obs[0].rocketBodyCount, 91);
  assert.equal(obs[0].unknownCount, 1);
});

test("Forecast preserves chronological sorting, decreasing trends, constant populations, and reproducibility", () => {
  // Decreasing sequence provided out-of-order
  const decOrdered = makeDailySnapshots([500, 495, 490, 485, 480, 475, 470]);
  const shuffled = [decOrdered[4], decOrdered[0], decOrdered[6], decOrdered[2], decOrdered[1], decOrdered[5], decOrdered[3]];

  const decRes1 = buildDeterministicForecast(shuffled, "30d");
  const decRes2 = buildDeterministicForecast(shuffled, "30d");
  assert.deepStrictEqual(decRes1, decRes2);
  assert.equal(decRes1.insufficientData, false);
  assert.equal(decRes1.trend, "decreasing");
  assert.ok(decRes1.slopePerDay !== null && decRes1.slopePerDay < 0);
  assert.ok(decRes1.points[decRes1.points.length - 1].predicted < decRes1.points[0].predicted);

  // Constant population stays stable at exact constant value
  const constantSnaps = makeDailySnapshots([279, 279, 279, 279, 279, 279, 279]);
  const constRes = buildDeterministicForecast(constantSnaps, "30d");
  assert.equal(constRes.insufficientData, false);
  assert.equal(constRes.trend, "stable");
  assert.equal(constRes.slopePerDay, 0);
  assert.ok(constRes.points.every((p) => p.predicted === 279 && p.lower === null && p.upper === null));
});

test("Forecast safely ignores missing or invalid observations", () => {
  const base = makeDailySnapshots([200, 202, 204, 206, 208, 210, 212]);
  const withInvalid: HistoricalSnapshotObservationInput[] = [
    ...base,
    { runId: "bad-nan", recordedAt: "2026-12-10T00:00:00.000Z", totalObjects: Number.NaN },
    { runId: "bad-neg", recordedAt: "2026-12-11T00:00:00.000Z", totalObjects: -5 },
    { runId: "bad-date", recordedAt: "not-a-date", totalObjects: 500 },
  ];

  const res = buildDeterministicForecast(withInvalid, "30d");
  assert.equal(res.snapshotCount, 7);
  assert.equal(res.insufficientData, false);
  assert.equal(res.slopePerDay, 2);
});

// ============================================================================
// OpenAPI Schema Compatibility & Random Removal Regression Checks (Task 6)
// ============================================================================

test("Phase 2.3.2 deterministic congestion, forecast, and unavailable risk outputs pass OpenAPI Zod schemas", () => {
  const report = computeDeterministicCongestionReport([
    {
      noradId: 25544,
      objectClass: "PAYLOAD",
      semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 420,
      eccentricity: 0.0005,
      inclinationDeg: 51.64,
      raanDeg: 100,
    },
  ]);

  const apiCongestionPayload = {
    ...report,
    altitudeBands: report.shells.map((s) => ({
      altitudeKm: s.altitudeMinKm,
      count: s.objectCount,
      crossingCount: s.crossingObjectCount,
      volumetricDensityPerMillionKm3: s.volumetricDensityPerMillionKm3,
      label: s.shellLabel,
    })),
    densityByInclination: report.inclinationDistribution.bins
      .filter((b) => b.count > 0)
      .map((b) => ({
        inclinationDeg: b.minDeg,
        count: b.count,
        label: b.binLabel,
        percentage: b.percentage,
      })),
    history: [],
  };
  assert.equal(GetCongestionDataResponse.safeParse(apiCongestionPayload).success, true);

  const insufficientForecast = buildDeterministicForecast(makeDailySnapshots([279, 279]), "30d");
  assert.equal(GetOrbitalForecastResponse.safeParse(insufficientForecast).success, true);

  const sufficientForecast = buildDeterministicForecast(makeDailySnapshots([270, 272, 274, 276, 278, 280, 282]), "90d");
  assert.equal(GetOrbitalForecastResponse.safeParse(sufficientForecast).success, true);

  const unavailableRiskRow = {
    noradId: 25544,
    name: "ISS (ZARYA)",
    score: null,
    orbitCongestion: 42.5,
    category: "unavailable",
    lastCalculated: new Date().toISOString(),
  };
  assert.equal(ListRiskScoresResponseItem.safeParse(unavailableRiskRow).success, true);
});

test("Math.random is completely removed from congestion-intelligence, computeAllRiskScores, and analytics routes", () => {
  const libDir = path.resolve(process.cwd(), "src", "lib");
  const routesDir = path.resolve(process.cwd(), "src", "routes");
  const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");

  const congestionSrcstrip = stripComments(
    fs.readFileSync(path.join(libDir, "congestion-intelligence.ts"), "utf8"),
  );
  assert.equal(congestionSrcstrip.includes("Math.random"), false);

  const analyticsSrcStrip = stripComments(
    fs.readFileSync(path.join(routesDir, "analytics.ts"), "utf8"),
  );
  assert.equal(analyticsSrcStrip.includes("Math.random"), false);

  const riskSrc = fs.readFileSync(path.join(libDir, "risk-engine.ts"), "utf8");
  const riskScoresSectionStrip = stripComments(
    riskSrc.split("export async function detectCollisionEvents")[0],
  );
  assert.equal(
    riskScoresSectionStrip.includes("Math.random"),
    false,
    "computeAllRiskScores must not contain Math.random",
  );
});

test("Express route contract smoke test serves deterministic /congestion and /forecast payloads cleanly", async () => {
  const app = express();
  app.get("/api/analytics/congestion", (_req, res) => {
    const report = computeDeterministicCongestionReport([
      {
        noradId: 25544,
        objectClass: "PAYLOAD",
        semiMajorAxisKm: WGS84_EARTH_RADIUS_KM + 420,
        eccentricity: 0.0005,
        inclinationDeg: 51.64,
        raanDeg: 100,
      },
    ]);
    res.json({
      ...report,
      altitudeBands: report.shells.map((s) => ({
        altitudeKm: s.altitudeMinKm,
        count: s.objectCount,
        crossingCount: s.crossingObjectCount,
        volumetricDensityPerMillionKm3: s.volumetricDensityPerMillionKm3,
        label: s.shellLabel,
      })),
      densityByInclination: [],
      history: [],
    });
  });

  app.get("/api/analytics/forecast", (_req, res) => {
    res.json(buildDeterministicForecast(makeDailySnapshots([279, 279]), "30d"));
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const congRes = await fetch(`${baseUrl}/api/analytics/congestion`);
    assert.equal(congRes.status, 200);
    const congJson = await congRes.json();
    assert.equal(GetCongestionDataResponse.safeParse(congJson).success, true);

    const fcRes = await fetch(`${baseUrl}/api/analytics/forecast?horizon=30d`);
    assert.equal(fcRes.status, 200);
    const fcJson = (await fcRes.json()) as {
      insufficientData?: boolean;
      message?: string | null;
    };
    assert.equal(GetOrbitalForecastResponse.safeParse(fcJson).success, true);
    assert.equal(fcJson.insufficientData, true);
    assert.equal(fcJson.message, "Historical data is still accumulating.");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
