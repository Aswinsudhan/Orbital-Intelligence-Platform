import { ALTITUDE_SHELL_BINS, CONGESTION_METHODOLOGY_VERSION } from "./historical-service";
import type { CongestionShellSnapshotItem } from "../routes/history-router";

export interface HistoricalPopulationPoint {
  snapshotTime: string;
  totalObjectCount: number;
  payloadCount: number;
  debrisCount: number;
  rocketBodyCount: number;
  unknownCount: number;
  leoCount: number;
  meoCount: number;
  geoCount: number;
  heoCount: number;
  unknownRegimeCount: number;
}

export interface ShellBreakdownPoint {
  shellLabel: string;
  altitudeMinKm: number;
  altitudeMaxKm: number | null;
  totalObjectCount: number;
  payloadCount: number;
  debrisCount: number;
  rocketBodyCount: number;
  unknownCount: number;
}

export interface TleUpdateStats {
  totalRecords: number;
  distinctObjects: number;
  updatesLast24h: number;
  updatesLast7d: number;
}

export interface AnomalyFrequencySummary {
  totalEvents: number;
  suspectedEvents: number;
  confirmedEvents: number;
  bySeverity: Record<string, number>;
  byType: Record<string, number>;
}

export interface ValidatedRiskSummary {
  validatedCount: number;
  unvalidatedCount: number;
  trendAvailable: boolean;
  latestAverageScore: number | null;
  series: Array<{
    assessmentDate: string;
    assessmentCount: number;
    averageRiskScore: number | null;
  }>;
}

export interface HistoricalAnalyticsPayload {
  methodologyVersion: string;
  snapshotCount: number;
  insufficientData: boolean;
  trendAvailable: boolean;
  message: string | null;
  populationSeries: HistoricalPopulationPoint[];
  latestShellDistribution: ShellBreakdownPoint[];
  tleUpdateStats: TleUpdateStats | null;
  validatedRiskTrend: ValidatedRiskSummary;
  anomalyFrequency: AnomalyFrequencySummary;
}

export const INSUFFICIENT_HISTORY_MSG = "Historical data is still accumulating.";

/**
 * Aggregates raw append-only congestion_shell_snapshots rows + summary counts into a
 * scientifically honest historical analytics payload. Never invents history or trends
 * when fewer than 2 distinct snapshots exist.
 */
export function buildHistoricalAnalyticsPayload(input: {
  snapshots: CongestionShellSnapshotItem[];
  tleUpdateStats: TleUpdateStats | null;
  validatedRiskTrend: ValidatedRiskSummary;
  anomalyFrequency: AnomalyFrequencySummary;
}): HistoricalAnalyticsPayload {
  const byTime = new Map<string, HistoricalPopulationPoint>();
  const rowsByTime = new Map<string, CongestionShellSnapshotItem[]>();

  for (const row of input.snapshots) {
    const iso = new Date(row.snapshotTime).toISOString();
    const bucketList = rowsByTime.get(iso) ?? [];
    bucketList.push(row);
    rowsByTime.set(iso, bucketList);

    let pt = byTime.get(iso);
    if (!pt) {
      pt = {
        snapshotTime: iso,
        totalObjectCount: 0,
        payloadCount: 0,
        debrisCount: 0,
        rocketBodyCount: 0,
        unknownCount: 0,
        leoCount: 0,
        meoCount: 0,
        geoCount: 0,
        heoCount: 0,
        unknownRegimeCount: 0,
      };
      byTime.set(iso, pt);
    }

    pt.totalObjectCount += row.totalObjectCount;
    pt.payloadCount += row.payloadCount;
    pt.debrisCount += row.debrisCount;
    pt.rocketBodyCount += row.rocketBodyCount;
    pt.unknownCount += row.unknownCount;

    if (row.orbitalRegime === "LEO") pt.leoCount += row.totalObjectCount;
    else if (row.orbitalRegime === "MEO") pt.meoCount += row.totalObjectCount;
    else if (row.orbitalRegime === "GEO") pt.geoCount += row.totalObjectCount;
    else if (row.orbitalRegime === "HEO") pt.heoCount += row.totalObjectCount;
    else pt.unknownRegimeCount += row.totalObjectCount;
  }

  const populationSeries = Array.from(byTime.values()).sort((a, b) =>
    a.snapshotTime.localeCompare(b.snapshotTime),
  );
  const snapshotCount = populationSeries.length;
  const insufficientData = snapshotCount < 2;

  const latestIso =
    snapshotCount > 0 ? populationSeries[populationSeries.length - 1].snapshotTime : null;
  const latestRows = latestIso ? (rowsByTime.get(latestIso) ?? []) : [];

  const latestShellDistribution: ShellBreakdownPoint[] = ALTITUDE_SHELL_BINS.map((bin) => {
    const matching = latestRows.filter((r) => r.shellLabel === bin.shellLabel);
    return {
      shellLabel: bin.shellLabel,
      altitudeMinKm: bin.altitudeMinKm,
      altitudeMaxKm: bin.altitudeMaxKm,
      totalObjectCount: matching.reduce((sum, r) => sum + r.totalObjectCount, 0),
      payloadCount: matching.reduce((sum, r) => sum + r.payloadCount, 0),
      debrisCount: matching.reduce((sum, r) => sum + r.debrisCount, 0),
      rocketBodyCount: matching.reduce((sum, r) => sum + r.rocketBodyCount, 0),
      unknownCount: matching.reduce((sum, r) => sum + r.unknownCount, 0),
    };
  });

  return {
    methodologyVersion: CONGESTION_METHODOLOGY_VERSION,
    snapshotCount,
    insufficientData,
    trendAvailable: !insufficientData,
    message: insufficientData ? INSUFFICIENT_HISTORY_MSG : null,
    populationSeries,
    latestShellDistribution,
    tleUpdateStats: input.tleUpdateStats,
    validatedRiskTrend: input.validatedRiskTrend,
    anomalyFrequency: input.anomalyFrequency,
  };
}
