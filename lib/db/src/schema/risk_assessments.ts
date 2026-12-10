import {
  pgTable,
  bigserial,
  bigint,
  integer,
  text,
  doublePrecision,
  boolean,
  timestamp,
  jsonb,
  index,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { spaceObjectsTable } from "./space_objects";
import { tleHistoryTable } from "./tle_history";

export const riskAssessmentsTable = pgTable(
  "risk_assessments",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    noradId: integer("norad_id")
      .notNull()
      .references(() => spaceObjectsTable.noradId, { onDelete: "restrict" }),
    assessmentTime: timestamp("assessment_time", { withTimezone: true }).defaultNow().notNull(),
    assessmentVersion: text("assessment_version").notNull(),
    riskScore: doublePrecision("risk_score"),
    riskLevel: text("risk_level").notNull().default("unvalidated"),
    conjunctionCount: integer("conjunction_count"),
    minimumMissDistanceKm: doublePrecision("minimum_miss_distance_km"),
    relativeVelocityKmS: doublePrecision("relative_velocity_km_s"),
    tleHistoryId: bigint("tle_history_id", { mode: "number" }).references(
      () => tleHistoryTable.id,
      { onDelete: "restrict" },
    ),
    methodology: text("methodology").notNull(),
    isValidated: boolean("is_validated").notNull().default(false),
    assessmentMetadata: jsonb("assessment_metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("risk_assessments_norad_time_idx").on(t.noradId, t.assessmentTime),
    index("risk_assessments_version_time_idx").on(t.assessmentVersion, t.assessmentTime),
    index("risk_assessments_tle_idx").on(t.tleHistoryId),
    index("risk_assessments_level_idx").on(t.riskLevel),
    check(
      "risk_assessments_score_chk",
      sql`${t.riskScore} IS NULL OR (${t.riskScore} >= 0 AND ${t.riskScore} <= 100)`,
    ),
    check(
      "risk_assessments_level_chk",
      sql`${t.riskLevel} IN ('low', 'medium', 'high', 'critical', 'experimental', 'unvalidated')`,
    ),
    check(
      "risk_assessments_miss_chk",
      sql`${t.minimumMissDistanceKm} IS NULL OR ${t.minimumMissDistanceKm} >= 0`,
    ),
    check(
      "risk_assessments_relvel_chk",
      sql`${t.relativeVelocityKmS} IS NULL OR ${t.relativeVelocityKmS} >= 0`,
    ),
  ],
);

export const insertRiskAssessmentSchema = createInsertSchema(riskAssessmentsTable).omit({
  id: true,
  createdAt: true,
});
export type InsertRiskAssessment = z.infer<typeof insertRiskAssessmentSchema>;
export type RiskAssessment = typeof riskAssessmentsTable.$inferSelect;
