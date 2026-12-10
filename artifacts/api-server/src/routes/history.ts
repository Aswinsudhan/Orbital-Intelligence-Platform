import {
  anomalyEventsTable,
  congestionShellSnapshotsTable,
  db,
  modelPredictionsTable,
  riskAssessmentsTable,
  tleHistoryTable,
} from "@workspace/db";
import { and, desc, eq, gt, gte, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { createHistoryRouter, type HistoryQueryStore } from "./history-router";

const drizzleHistoryStore: HistoryQueryStore = {
  async queryTleHistory({ noradId, page, limit, from, to }) {
    const conditions: SQL[] = [eq(tleHistoryTable.noradId, noradId)];
    if (from) conditions.push(gte(tleHistoryTable.epoch, from));
    if (to) conditions.push(lte(tleHistoryTable.epoch, to));
    const whereClause = and(...conditions);

    const [countRows, records] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(tleHistoryTable)
        .where(whereClause),
      db
        .select()
        .from(tleHistoryTable)
        .where(whereClause)
        .orderBy(desc(tleHistoryTable.epoch), desc(tleHistoryTable.id))
        .limit(limit)
        .offset((page - 1) * limit),
    ]);

    return { total: countRows[0]?.count ?? 0, records };
  },

  async queryRiskHistory({
    noradId,
    page,
    limit,
    from,
    to,
    assessmentVersion,
    includeUnvalidated,
  }) {
    const conditions: SQL[] = [eq(riskAssessmentsTable.noradId, noradId)];
    if (!includeUnvalidated) conditions.push(eq(riskAssessmentsTable.isValidated, true));
    if (assessmentVersion) {
      conditions.push(eq(riskAssessmentsTable.assessmentVersion, assessmentVersion));
    }
    if (from) conditions.push(gte(riskAssessmentsTable.assessmentTime, from));
    if (to) conditions.push(lte(riskAssessmentsTable.assessmentTime, to));
    const whereClause = and(...conditions);

    const [countRows, records] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(riskAssessmentsTable)
        .where(whereClause),
      db
        .select()
        .from(riskAssessmentsTable)
        .where(whereClause)
        .orderBy(desc(riskAssessmentsTable.assessmentTime), desc(riskAssessmentsTable.id))
        .limit(limit)
        .offset((page - 1) * limit),
    ]);

    return { total: countRows[0]?.count ?? 0, records };
  },

  async queryCongestionHistory({
    page,
    limit,
    from,
    to,
    altitudeMinKm,
    altitudeMaxKm,
    orbitalRegime,
  }) {
    const conditions: SQL[] = [];
    if (from) conditions.push(gte(congestionShellSnapshotsTable.snapshotTime, from));
    if (to) conditions.push(lte(congestionShellSnapshotsTable.snapshotTime, to));
    if (orbitalRegime) {
      conditions.push(eq(congestionShellSnapshotsTable.orbitalRegime, orbitalRegime));
    }
    if (altitudeMinKm !== undefined) {
      const overlapMin = or(
        isNull(congestionShellSnapshotsTable.altitudeMaxKm),
        gt(congestionShellSnapshotsTable.altitudeMaxKm, altitudeMinKm),
      );
      if (overlapMin) conditions.push(overlapMin);
    }
    if (altitudeMaxKm !== undefined) {
      conditions.push(lte(congestionShellSnapshotsTable.altitudeMinKm, altitudeMaxKm));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [countRows, snapshotRows, records] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(congestionShellSnapshotsTable)
        .where(whereClause),
      db
        .select({
          distinctSnapshots: sql<number>`count(distinct ${congestionShellSnapshotsTable.snapshotTime})::int`,
        })
        .from(congestionShellSnapshotsTable)
        .where(whereClause),
      db
        .select()
        .from(congestionShellSnapshotsTable)
        .where(whereClause)
        .orderBy(
          desc(congestionShellSnapshotsTable.snapshotTime),
          congestionShellSnapshotsTable.altitudeMinKm,
        )
        .limit(limit)
        .offset((page - 1) * limit),
    ]);

    return {
      total: countRows[0]?.count ?? 0,
      distinctSnapshots: snapshotRows[0]?.distinctSnapshots ?? 0,
      records,
    };
  },

  async queryAnomalyHistory({ page, limit, noradId, severity, anomalyType, from, to }) {
    const conditions: SQL[] = [];
    if (noradId !== undefined) conditions.push(eq(anomalyEventsTable.noradId, noradId));
    if (severity) conditions.push(eq(anomalyEventsTable.severity, severity));
    if (anomalyType) conditions.push(eq(anomalyEventsTable.anomalyType, anomalyType));
    if (from) conditions.push(gte(anomalyEventsTable.detectedAt, from));
    if (to) conditions.push(lte(anomalyEventsTable.detectedAt, to));
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [countRows, records] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(anomalyEventsTable)
        .where(whereClause),
      db
        .select()
        .from(anomalyEventsTable)
        .where(whereClause)
        .orderBy(desc(anomalyEventsTable.detectedAt), desc(anomalyEventsTable.id))
        .limit(limit)
        .offset((page - 1) * limit),
    ]);

    return { total: countRows[0]?.count ?? 0, records };
  },

  async queryPredictionHistory({
    page,
    limit,
    modelName,
    modelVersion,
    predictionType,
    noradId,
    predictionHorizon,
    from,
    to,
  }) {
    const conditions: SQL[] = [];
    if (modelName) conditions.push(eq(modelPredictionsTable.modelName, modelName));
    if (modelVersion) conditions.push(eq(modelPredictionsTable.modelVersion, modelVersion));
    if (predictionType) conditions.push(eq(modelPredictionsTable.predictionType, predictionType));
    if (noradId !== undefined) conditions.push(eq(modelPredictionsTable.noradId, noradId));
    if (predictionHorizon) {
      conditions.push(eq(modelPredictionsTable.predictionHorizon, predictionHorizon));
    }
    if (from) conditions.push(gte(modelPredictionsTable.predictedAt, from));
    if (to) conditions.push(lte(modelPredictionsTable.predictedAt, to));
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [countRows, records] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(modelPredictionsTable)
        .where(whereClause),
      db
        .select()
        .from(modelPredictionsTable)
        .where(whereClause)
        .orderBy(desc(modelPredictionsTable.predictedAt), desc(modelPredictionsTable.id))
        .limit(limit)
        .offset((page - 1) * limit),
    ]);

    return { total: countRows[0]?.count ?? 0, records };
  },
};

export default createHistoryRouter(drizzleHistoryStore);
