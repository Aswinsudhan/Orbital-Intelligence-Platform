import {
  pgTable,
  bigserial,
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

export const tleHistoryTable = pgTable(
  "tle_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    noradId: integer("norad_id")
      .notNull()
      .references(() => spaceObjectsTable.noradId, { onDelete: "restrict" }),
    objectId: text("object_id"),
    epoch: timestamp("epoch", { withTimezone: true }).notNull(),
    ingestedAt: timestamp("ingested_at", { withTimezone: true }).defaultNow().notNull(),
    source: text("source").notNull().default("celestrak"),
    sourceGroup: text("source_group").notNull(),
    tleLine1: text("tle_line1"),
    tleLine2: text("tle_line2"),
    rawOmmJson: jsonb("raw_omm_json"),
    meanMotion: doublePrecision("mean_motion").notNull(),
    eccentricity: doublePrecision("eccentricity").notNull(),
    inclination: doublePrecision("inclination").notNull(),
    raan: doublePrecision("raan").notNull(),
    argumentOfPerigee: doublePrecision("argument_of_perigee").notNull(),
    meanAnomaly: doublePrecision("mean_anomaly").notNull(),
    bstar: doublePrecision("bstar").notNull().default(0),
    semiMajorAxisKm: doublePrecision("semi_major_axis_km").notNull(),
    perigeeAltitudeKm: doublePrecision("perigee_altitude_km").notNull(),
    apogeeAltitudeKm: doublePrecision("apogee_altitude_km").notNull(),
    orbitalPeriodMinutes: doublePrecision("orbital_period_minutes").notNull(),
    validationStatus: text("validation_status").notNull().default("valid"),
    contentHash: text("content_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("tle_history_norad_hash_uidx").on(t.noradId, t.contentHash),
    index("tle_history_norad_epoch_idx").on(t.noradId, t.epoch),
    index("tle_history_epoch_idx").on(t.epoch),
    index("tle_history_ingested_idx").on(t.ingestedAt),
    check("tle_history_ecc_chk", sql`${t.eccentricity} >= 0 AND ${t.eccentricity} < 1`),
    check("tle_history_mm_chk", sql`${t.meanMotion} > 0`),
    check("tle_history_inc_chk", sql`${t.inclination} >= 0 AND ${t.inclination} <= 180`),
    check("tle_history_sma_chk", sql`${t.semiMajorAxisKm} > 0`),
    check("tle_history_period_chk", sql`${t.orbitalPeriodMinutes} > 0`),
    check(
      "tle_history_validation_chk",
      sql`${t.validationStatus} IN ('valid', 'stale_warning')`,
    ),
  ],
);

export const insertTleHistorySchema = createInsertSchema(tleHistoryTable).omit({
  id: true,
  createdAt: true,
});
export type InsertTleHistory = z.infer<typeof insertTleHistorySchema>;
export type TleHistoryRecord = typeof tleHistoryTable.$inferSelect;
