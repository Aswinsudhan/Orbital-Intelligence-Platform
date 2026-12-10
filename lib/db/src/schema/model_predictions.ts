import {
  pgTable,
  bigserial,
  integer,
  text,
  doublePrecision,
  timestamp,
  jsonb,
  index,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { spaceObjectsTable } from "./space_objects";

export const modelPredictionsTable = pgTable(
  "model_predictions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    modelName: text("model_name").notNull(),
    modelVersion: text("model_version").notNull(),
    predictionType: text("prediction_type").notNull(),
    noradId: integer("norad_id").references(() => spaceObjectsTable.noradId, {
      onDelete: "restrict",
    }),
    predictedAt: timestamp("predicted_at", { withTimezone: true }).defaultNow().notNull(),
    predictionHorizon: text("prediction_horizon").notNull(),
    predictionTargetTime: timestamp("prediction_target_time", { withTimezone: true }).notNull(),
    predictionValue: doublePrecision("prediction_value").notNull(),
    predictionMetadata: jsonb("prediction_metadata"),
    confidence: doublePrecision("confidence"),
    featureSnapshot: jsonb("feature_snapshot"),
    trainingDatasetVersion: text("training_dataset_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("model_predictions_model_time_idx").on(t.modelName, t.modelVersion, t.predictedAt),
    index("model_predictions_type_target_idx").on(t.predictionType, t.predictionTargetTime),
    index("model_predictions_norad_time_idx").on(t.noradId, t.predictedAt),
    check(
      "model_predictions_confidence_chk",
      sql`${t.confidence} IS NULL OR (${t.confidence} >= 0 AND ${t.confidence} <= 1)`,
    ),
  ],
);

export const insertModelPredictionSchema = createInsertSchema(modelPredictionsTable).omit({
  id: true,
  createdAt: true,
});
export type InsertModelPrediction = z.infer<typeof insertModelPredictionSchema>;
export type ModelPrediction = typeof modelPredictionsTable.$inferSelect;
