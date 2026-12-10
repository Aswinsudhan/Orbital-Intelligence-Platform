import {
  pgTable,
  bigserial,
  bigint,
  integer,
  text,
  doublePrecision,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { spaceObjectsTable } from "./space_objects";
import { tleHistoryTable } from "./tle_history";

export const anomalyEventsTable = pgTable(
  "anomaly_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    noradId: integer("norad_id")
      .notNull()
      .references(() => spaceObjectsTable.noradId, { onDelete: "restrict" }),
    detectedAt: timestamp("detected_at", { withTimezone: true }).defaultNow().notNull(),
    anomalyType: text("anomaly_type").notNull(),
    severity: text("severity").notNull().default("low"),
    verificationStatus: text("verification_status").notNull().default("suspected"),
    detectionMethod: text("detection_method").notNull(),
    baselineTleHistoryId: bigint("baseline_tle_history_id", { mode: "number" })
      .notNull()
      .references(() => tleHistoryTable.id, { onDelete: "restrict" }),
    comparisonTleHistoryId: bigint("comparison_tle_history_id", { mode: "number" })
      .notNull()
      .references(() => tleHistoryTable.id, { onDelete: "restrict" }),
    observedValue: doublePrecision("observed_value").notNull(),
    expectedValue: doublePrecision("expected_value").notNull(),
    deviation: doublePrecision("deviation").notNull(),
    confidence: doublePrecision("confidence"),
    explanation: text("explanation").notNull(),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("anomaly_events_pair_type_uidx").on(
      t.noradId,
      t.baselineTleHistoryId,
      t.comparisonTleHistoryId,
      t.anomalyType,
    ),
    index("anomaly_events_norad_detected_idx").on(t.noradId, t.detectedAt),
    index("anomaly_events_severity_detected_idx").on(t.severity, t.detectedAt),
    index("anomaly_events_type_detected_idx").on(t.anomalyType, t.detectedAt),
    check(
      "anomaly_events_severity_chk",
      sql`${t.severity} IN ('low', 'medium', 'high', 'critical')`,
    ),
    check(
      "anomaly_events_verification_chk",
      sql`${t.verificationStatus} IN ('suspected', 'confirmed', 'dismissed')`,
    ),
    check(
      "anomaly_events_confidence_chk",
      sql`${t.confidence} IS NULL OR (${t.confidence} >= 0 AND ${t.confidence} <= 1)`,
    ),
  ],
);

export const insertAnomalyEventSchema = createInsertSchema(anomalyEventsTable).omit({
  id: true,
  createdAt: true,
});
export type InsertAnomalyEvent = z.infer<typeof insertAnomalyEventSchema>;
export type AnomalyEvent = typeof anomalyEventsTable.$inferSelect;
