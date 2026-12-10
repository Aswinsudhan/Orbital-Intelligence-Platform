import { pgTable, integer, text, timestamp, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const spaceObjectsTable = pgTable(
  "space_objects",
  {
    noradId: integer("norad_id").primaryKey(),
    alpha5Id: text("alpha5_id"),
    objectId: text("object_id"),
    name: text("name").notNull(),
    objectClass: text("object_class").notNull().default("UNKNOWN"),
    orbitRegime: text("orbit_regime").notNull().default("UNKNOWN"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("space_objects_class_idx").on(t.objectClass),
    index("space_objects_regime_idx").on(t.orbitRegime),
    index("space_objects_last_seen_idx").on(t.lastSeenAt),
    check(
      "space_objects_class_chk",
      sql`${t.objectClass} IN ('PAYLOAD', 'ROCKET BODY', 'DEBRIS', 'UNKNOWN')`,
    ),
    check(
      "space_objects_regime_chk",
      sql`${t.orbitRegime} IN ('LEO', 'MEO', 'GEO', 'HEO', 'UNKNOWN')`,
    ),
  ],
);

export const insertSpaceObjectSchema = createInsertSchema(spaceObjectsTable).omit({
  createdAt: true,
});
export type InsertSpaceObject = z.infer<typeof insertSpaceObjectSchema>;
export type SpaceObject = typeof spaceObjectsTable.$inferSelect;
