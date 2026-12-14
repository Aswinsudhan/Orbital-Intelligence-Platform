import { Router } from "express";
import {
  db,
  satellitesTable,
  debrisTable,
  riskScoresTable,
  collisionEventsTable,
  congestionHistoryTable,
  congestionShellSnapshotsTable,
  tleHistoryTable,
  riskAssessmentsTable,
  anomalyEventsTable,
} from "@workspace/db";
import { eq, sql, desc, asc, gte } from "drizzle-orm";
import { GetOrbitalForecastQueryParams } from "@workspace/api-zod";
import {
  aggregateShellSnapshotsToObservations,
  buildDeterministicForecast,
  computeDeterministicCongestionReport,
} from "../lib/congestion-intelligence";
import { getCatalogObjectCounts } from "../lib/data-service";
import { buildHistoricalAnalyticsPayload } from "../lib/historical-analytics";
import { loadCatalogOrbitalElementsForCongestion } from "../lib/risk-engine";

const router = Router();

router.get("/overview", async (req, res) => {
  try {
    const [counts, highRisk, criticalRisk, collisionWarnings, latestHistory, orbitRows] = await Promise.all([
      getCatalogObjectCounts(),
      db.select({ count: sql<number>`count(*)::int` }).from(riskScoresTable).where(eq(riskScoresTable.category, "high")),
      db.select({ count: sql<number>`count(*)::int` }).from(riskScoresTable).where(eq(riskScoresTable.category, "critical")),
      db.select({ count: sql<number>`count(*)::int` }).from(collisionEventsTable).where(
        sql`${collisionEventsTable.riskLevel} IN ('high', 'critical')`
      ),
      db.select().from(congestionHistoryTable).orderBy(desc(congestionHistoryTable.recordedAt)).limit(1),
      db
        .select({
          orbitType: satellitesTable.orbitType,
          count: sql<number>`count(*)::int`,
        })
        .from(satellitesTable)
        .groupBy(satellitesTable.orbitType)
        .orderBy(desc(sql`count(*)`)),
    ]);

    const totalSats = counts.satelliteCount;
    const orbitBreakdown = orbitRows.map((r) => ({
      orbitType: r.orbitType,
      count: r.count,
      percentage: totalSats > 0 ? Math.round((r.count / totalSats) * 1000) / 10 : 0,
    }));

    res.json({
      totalSatellites: totalSats,
      totalDebris: counts.debrisCount,
      totalRocketBodies: counts.rocketBodyCount,
      totalUnknown: counts.unknownCount,
      totalCatalogObjects: counts.totalCatalogObjects,
      highRiskObjects: highRisk[0]?.count ?? 0,
      criticalRiskObjects: criticalRisk[0]?.count ?? 0,
      lastRefresh: latestHistory[0]?.recordedAt?.toISOString() ?? null,
      orbitBreakdown,
      recentCollisionWarnings: collisionWarnings[0]?.count ?? 0,
      collisionWarningsVerified: false,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to get analytics overview");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/congestion", async (req, res) => {
  try {
    const [{ catalog }, shellSnapshotRows, legacyHistory] = await Promise.all([
      loadCatalogOrbitalElementsForCongestion(),
      db
        .select()
        .from(congestionShellSnapshotsTable)
        .orderBy(asc(congestionShellSnapshotsTable.snapshotTime))
        .limit(1000),
      db
        .select()
        .from(congestionHistoryTable)
        .orderBy(asc(congestionHistoryTable.recordedAt))
        .limit(60),
    ]);

    const report = computeDeterministicCongestionReport(catalog);

    // Backward-compatible chart arrays populated strictly from deterministic shells & SMA/inclination bins
    const altitudeBands = report.shells.map((s) => ({
      altitudeKm: s.altitudeMinKm,
      count: s.objectCount,
      crossingCount: s.crossingObjectCount,
      volumetricDensityPerMillionKm3: s.volumetricDensityPerMillionKm3,
      label: s.shellLabel,
    }));

    const densityByInclination = report.inclinationDistribution.bins
      .filter((b) => b.count > 0)
      .map((b) => ({
        inclinationDeg: b.minDeg,
        count: b.count,
        label: b.binLabel,
        percentage: b.percentage,
      }));

    // Build genuine deduplicated historical population series (preferring congestion_shell_snapshots)
    const shellObservations = aggregateShellSnapshotsToObservations(shellSnapshotRows);
    const historyPoints =
      shellObservations.length > 0
        ? shellObservations.map((obs) => {
            const iso =
              obs.recordedAt instanceof Date ? obs.recordedAt.toISOString() : String(obs.recordedAt);
            return {
              date: iso.split("T")[0],
              snapshotTime: iso,
              totalObjects: obs.totalObjects,
              satellites: obs.payloadCount ?? 0,
              debris: (obs.debrisCount ?? 0) + (obs.rocketBodyCount ?? 0),
            };
          })
        : legacyHistory.map((h) => ({
            date: h.recordedAt.toISOString().split("T")[0],
            snapshotTime: h.recordedAt.toISOString(),
            totalObjects: h.totalObjects,
            satellites: h.satellites,
            debris: h.debris,
          }));

    res.json({
      ...report,
      altitudeBands,
      densityByInclination,
      history: historyPoints,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to get congestion data");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/forecast", async (req, res) => {
  try {
    const parsed = GetOrbitalForecastQueryParams.safeParse(req.query);
    const horizon = parsed.success ? (parsed.data.horizon ?? "30d") : "30d";

    const [shellSnapshotRows, legacyHistory] = await Promise.all([
      db
        .select()
        .from(congestionShellSnapshotsTable)
        .orderBy(asc(congestionShellSnapshotsTable.snapshotTime))
        .limit(2000),
      db
        .select()
        .from(congestionHistoryTable)
        .orderBy(asc(congestionHistoryTable.recordedAt))
        .limit(200),
    ]);

    const shellObs = aggregateShellSnapshotsToObservations(shellSnapshotRows);
    const earliestShellMs =
      shellObs.length > 0
        ? Math.min(...shellObs.map((o) => new Date(o.recordedAt).getTime()))
        : Number.POSITIVE_INFINITY;

    // Include legacy pre-Phase-2 snapshots only when recorded before Phase 2 shell snapshots began (avoiding duplicate runs)
    const legacyObs = legacyHistory
      .filter((h) => h.recordedAt.getTime() < earliestShellMs - 60_000)
      .map((h) => ({
        runId: `congestion_history:${h.id}:${h.recordedAt.toISOString()}`,
        recordedAt: h.recordedAt,
        totalObjects: h.totalObjects,
        payloadCount: h.satellites,
        debrisCount: h.debris,
        rocketBodyCount: h.rocketBodies,
        unknownCount: null,
        source: "congestion_history" as const,
      }));

    const forecast = buildDeterministicForecast([...legacyObs, ...shellObs], horizon);
    res.json(forecast);
  } catch (err) {
    req.log.error({ err }, "Failed to get forecast");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/orbit-distribution", async (req, res) => {
  try {
    const [satRows, debrisRows] = await Promise.all([
      db
        .select({ orbitType: satellitesTable.orbitType, count: sql<number>`count(*)::int` })
        .from(satellitesTable)
        .groupBy(satellitesTable.orbitType),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(debrisTable),
    ]);

    const total = satRows.reduce((a, b) => a + b.count, 0) + (debrisRows[0]?.count ?? 0);

    const result = [
      ...satRows.map((r) => ({
        orbitType: r.orbitType,
        count: r.count,
        percentage: total > 0 ? Math.round((r.count / total) * 1000) / 10 : 0,
      })),
      {
        orbitType: "Debris/R-Bodies",
        count: debrisRows[0]?.count ?? 0,
        percentage: total > 0 ? Math.round(((debrisRows[0]?.count ?? 0) / total) * 1000) / 10 : 0,
      },
    ];

    res.json(result);
  } catch (err) {
    req.log.error({ err }, "Failed to get orbit distribution");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/historical", async (req, res) => {
  try {
    const now = new Date();
    const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const since7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [
      snapshotRows,
      tleTotals,
      tle24h,
      tle7d,
      riskValidatedCount,
      riskUnvalidatedCount,
      validatedRiskSeries,
      anomalyTotals,
      anomalySeverityRows,
      anomalyTypeRows,
    ] = await Promise.all([
      db
        .select()
        .from(congestionShellSnapshotsTable)
        .orderBy(
          desc(congestionShellSnapshotsTable.snapshotTime),
          asc(congestionShellSnapshotsTable.altitudeMinKm),
        )
        .limit(500),
      db
        .select({
          totalRecords: sql<number>`count(*)::int`,
          distinctObjects: sql<number>`count(distinct ${tleHistoryTable.noradId})::int`,
        })
        .from(tleHistoryTable),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(tleHistoryTable)
        .where(gte(tleHistoryTable.ingestedAt, since24h)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(tleHistoryTable)
        .where(gte(tleHistoryTable.ingestedAt, since7d)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(riskAssessmentsTable)
        .where(eq(riskAssessmentsTable.isValidated, true)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(riskAssessmentsTable)
        .where(eq(riskAssessmentsTable.isValidated, false)),
      db
        .select({
          assessmentDate: sql<string>`to_char(date_trunc('day', ${riskAssessmentsTable.assessmentTime} AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`,
          assessmentCount: sql<number>`count(*)::int`,
          averageRiskScore: sql<number | null>`avg(${riskAssessmentsTable.riskScore})::float`,
        })
        .from(riskAssessmentsTable)
        .where(eq(riskAssessmentsTable.isValidated, true))
        .groupBy(sql`date_trunc('day', ${riskAssessmentsTable.assessmentTime} AT TIME ZONE 'UTC')`)
        .orderBy(asc(sql`date_trunc('day', ${riskAssessmentsTable.assessmentTime} AT TIME ZONE 'UTC')`))
        .limit(60),
      db
        .select({
          totalEvents: sql<number>`count(*)::int`,
          suspectedEvents: sql<number>`count(*) filter (where ${anomalyEventsTable.verificationStatus} = 'suspected')::int`,
          confirmedEvents: sql<number>`count(*) filter (where ${anomalyEventsTable.verificationStatus} = 'confirmed')::int`,
        })
        .from(anomalyEventsTable),
      db
        .select({
          severity: anomalyEventsTable.severity,
          count: sql<number>`count(*)::int`,
        })
        .from(anomalyEventsTable)
        .groupBy(anomalyEventsTable.severity),
      db
        .select({
          anomalyType: anomalyEventsTable.anomalyType,
          count: sql<number>`count(*)::int`,
        })
        .from(anomalyEventsTable)
        .groupBy(anomalyEventsTable.anomalyType),
    ]);

    const bySeverity: Record<string, number> = {};
    for (const row of anomalySeverityRows) {
      bySeverity[row.severity] = row.count;
    }
    const byType: Record<string, number> = {};
    for (const row of anomalyTypeRows) {
      byType[row.anomalyType] = row.count;
    }

    const totalTleRecords = tleTotals[0]?.totalRecords ?? 0;
    const latestRiskAvg =
      validatedRiskSeries.length > 0
        ? validatedRiskSeries[validatedRiskSeries.length - 1].averageRiskScore
        : null;

    const payload = buildHistoricalAnalyticsPayload({
      snapshots: snapshotRows,
      tleUpdateStats:
        totalTleRecords > 0
          ? {
              totalRecords: totalTleRecords,
              distinctObjects: tleTotals[0]?.distinctObjects ?? 0,
              updatesLast24h: tle24h[0]?.count ?? 0,
              updatesLast7d: tle7d[0]?.count ?? 0,
            }
          : null,
      validatedRiskTrend: {
        validatedCount: riskValidatedCount[0]?.count ?? 0,
        unvalidatedCount: riskUnvalidatedCount[0]?.count ?? 0,
        trendAvailable: validatedRiskSeries.length >= 2,
        latestAverageScore:
          latestRiskAvg !== null ? Math.round(latestRiskAvg * 100) / 100 : null,
        series: validatedRiskSeries,
      },
      anomalyFrequency: {
        totalEvents: anomalyTotals[0]?.totalEvents ?? 0,
        suspectedEvents: anomalyTotals[0]?.suspectedEvents ?? 0,
        confirmedEvents: anomalyTotals[0]?.confirmedEvents ?? 0,
        bySeverity,
        byType,
      },
    });

    res.json(payload);
  } catch (err) {
    req.log.error({ err }, "Failed to get historical analytics");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
