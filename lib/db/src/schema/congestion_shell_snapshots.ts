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

export const congestionShellSnapshotsTable = pgTable(
  "congestion_shell_snapshots",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    snapshotTime: timestamp("snapshot_time", { withTimezone: true }).defaultNow().notNull(),
    altitudeMinKm: doublePrecision("altitude_min_km").notNull(),
    altitudeMaxKm: doublePrecision("altitude_max_km"),
    shellLabel: text("shell_label").notNull(),
    orbitalRegime: text("orbital_regime").notNull(),
    totalObjectCount: integer("total_object_count").notNull().default(0),
    payloadCount: integer("payload_count").notNull().default(0),
    debrisCount: integer("debris_count").notNull().default(0),
    rocketBodyCount: integer("rocket_body_count").notNull().default(0),
    unknownCount: integer("unknown_count").notNull().default(0),
    sourceMetadata: jsonb("source_metadata"),
    methodologyVersion: text("methodology_version").notNull().default("sma_altitude_shell_v1"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("congestion_shell_snapshot_uidx").on(
      t.snapshotTime,
      t.shellLabel,
      t.orbitalRegime,
      t.methodologyVersion,
    ),
    index("congestion_shell_time_idx").on(t.snapshotTime),
    index("congestion_shell_alt_idx").on(t.altitudeMinKm, t.altitudeMaxKm),
    index("congestion_shell_regime_time_idx").on(t.orbitalRegime, t.snapshotTime),
    check(
      "congestion_shell_regime_chk",
      sql`${t.orbitalRegime} IN ('LEO', 'MEO', 'GEO', 'HEO', 'UNKNOWN', 'ALL')`,
    ),
    check(
      "congestion_shell_counts_chk",
      sql`${t.totalObjectCount} >= 0 AND ${t.payloadCount} >= 0 AND ${t.debrisCount} >= 0 AND ${t.rocketBodyCount} >= 0 AND ${t.unknownCount} >= 0 AND ${t.totalObjectCount} = (${t.payloadCount} + ${t.debrisCount} + ${t.rocketBodyCount} + ${t.unknownCount})`,
    ),
  ],
);

export const insertCongestionShellSnapshotSchema = createInsertSchema(
  congestionShellSnapshotsTable,
).omit({ id: true, createdAt: true });
export type InsertCongestionShellSnapshot = z.infer<typeof insertCongestionShellSnapshotSchema>;
export type CongestionShellSnapshot = typeof congestionShellSnapshotsTable.$inferSelect;
