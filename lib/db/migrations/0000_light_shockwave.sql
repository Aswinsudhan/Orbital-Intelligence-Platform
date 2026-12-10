CREATE TABLE "anomaly_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"norad_id" integer NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"anomaly_type" text NOT NULL,
	"severity" text DEFAULT 'low' NOT NULL,
	"verification_status" text DEFAULT 'suspected' NOT NULL,
	"detection_method" text NOT NULL,
	"baseline_tle_history_id" bigint NOT NULL,
	"comparison_tle_history_id" bigint NOT NULL,
	"observed_value" double precision NOT NULL,
	"expected_value" double precision NOT NULL,
	"deviation" double precision NOT NULL,
	"confidence" double precision,
	"explanation" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "anomaly_events_severity_chk" CHECK ("anomaly_events"."severity" IN ('low', 'medium', 'high', 'critical')),
	CONSTRAINT "anomaly_events_verification_chk" CHECK ("anomaly_events"."verification_status" IN ('suspected', 'confirmed', 'dismissed')),
	CONSTRAINT "anomaly_events_confidence_chk" CHECK ("anomaly_events"."confidence" IS NULL OR ("anomaly_events"."confidence" >= 0 AND "anomaly_events"."confidence" <= 1))
);
--> statement-breakpoint
CREATE TABLE "collision_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"object1_norad_id" integer NOT NULL,
	"object1_name" text NOT NULL,
	"object2_norad_id" integer NOT NULL,
	"object2_name" text NOT NULL,
	"miss_distance_km" real NOT NULL,
	"risk_level" text DEFAULT 'low' NOT NULL,
	"probability" real,
	"predicted_time" timestamp,
	"detected_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "congestion_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"total_objects" integer DEFAULT 0 NOT NULL,
	"satellites" integer DEFAULT 0 NOT NULL,
	"debris" integer DEFAULT 0 NOT NULL,
	"rocket_bodies" integer DEFAULT 0 NOT NULL,
	"recorded_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "congestion_shell_snapshots" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"snapshot_time" timestamp with time zone DEFAULT now() NOT NULL,
	"altitude_min_km" double precision NOT NULL,
	"altitude_max_km" double precision,
	"shell_label" text NOT NULL,
	"orbital_regime" text NOT NULL,
	"total_object_count" integer DEFAULT 0 NOT NULL,
	"payload_count" integer DEFAULT 0 NOT NULL,
	"debris_count" integer DEFAULT 0 NOT NULL,
	"rocket_body_count" integer DEFAULT 0 NOT NULL,
	"unknown_count" integer DEFAULT 0 NOT NULL,
	"source_metadata" jsonb,
	"methodology_version" text DEFAULT 'sma_altitude_shell_v1' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "congestion_shell_regime_chk" CHECK ("congestion_shell_snapshots"."orbital_regime" IN ('LEO', 'MEO', 'GEO', 'HEO', 'UNKNOWN', 'ALL')),
	CONSTRAINT "congestion_shell_counts_chk" CHECK ("congestion_shell_snapshots"."total_object_count" >= 0 AND "congestion_shell_snapshots"."payload_count" >= 0 AND "congestion_shell_snapshots"."debris_count" >= 0 AND "congestion_shell_snapshots"."rocket_body_count" >= 0 AND "congestion_shell_snapshots"."unknown_count" >= 0 AND "congestion_shell_snapshots"."total_object_count" = ("congestion_shell_snapshots"."payload_count" + "congestion_shell_snapshots"."debris_count" + "congestion_shell_snapshots"."rocket_body_count" + "congestion_shell_snapshots"."unknown_count"))
);
--> statement-breakpoint
CREATE TABLE "data_refreshes" (
	"id" serial PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'success' NOT NULL,
	"satellites_fetched" integer DEFAULT 0,
	"debris_fetched" integer DEFAULT 0,
	"rocket_bodies_fetched" integer DEFAULT 0,
	"error_message" text,
	"triggered_by" text DEFAULT 'scheduler' NOT NULL,
	"completed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "debris" (
	"id" serial PRIMARY KEY NOT NULL,
	"norad_id" integer NOT NULL,
	"name" text NOT NULL,
	"object_type" text DEFAULT 'DEBRIS' NOT NULL,
	"altitude" real,
	"inclination" real,
	"eccentricity" real,
	"epoch" text,
	"tle1" text,
	"tle2" text,
	"last_updated" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "debris_norad_id_unique" UNIQUE("norad_id")
);
--> statement-breakpoint
CREATE TABLE "satellites" (
	"id" serial PRIMARY KEY NOT NULL,
	"norad_id" integer NOT NULL,
	"name" text NOT NULL,
	"orbit_type" text DEFAULT 'Unknown' NOT NULL,
	"altitude" real,
	"inclination" real,
	"velocity" real,
	"eccentricity" real,
	"raan" real,
	"epoch" text,
	"tle1" text,
	"tle2" text,
	"last_updated" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "satellites_norad_id_unique" UNIQUE("norad_id")
);
--> statement-breakpoint
CREATE TABLE "risk_scores" (
	"id" serial PRIMARY KEY NOT NULL,
	"norad_id" integer NOT NULL,
	"name" text NOT NULL,
	"score" real DEFAULT 0 NOT NULL,
	"category" text DEFAULT 'low' NOT NULL,
	"nearby_debris_count" real DEFAULT 0,
	"orbit_congestion" real DEFAULT 0,
	"collision_probability" real DEFAULT 0,
	"satellite_age" real DEFAULT 0,
	"close_approach_frequency" real DEFAULT 0,
	"last_calculated" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "risk_scores_norad_id_unique" UNIQUE("norad_id")
);
--> statement-breakpoint
CREATE TABLE "space_objects" (
	"norad_id" integer PRIMARY KEY NOT NULL,
	"alpha5_id" text,
	"object_id" text,
	"name" text NOT NULL,
	"object_class" text DEFAULT 'UNKNOWN' NOT NULL,
	"orbit_regime" text DEFAULT 'UNKNOWN' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "space_objects_class_chk" CHECK ("space_objects"."object_class" IN ('PAYLOAD', 'ROCKET BODY', 'DEBRIS', 'UNKNOWN')),
	CONSTRAINT "space_objects_regime_chk" CHECK ("space_objects"."orbit_regime" IN ('LEO', 'MEO', 'GEO', 'HEO', 'UNKNOWN'))
);
--> statement-breakpoint
CREATE TABLE "tle_history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"norad_id" integer NOT NULL,
	"object_id" text,
	"epoch" timestamp with time zone NOT NULL,
	"ingested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text DEFAULT 'celestrak' NOT NULL,
	"source_group" text NOT NULL,
	"tle_line1" text,
	"tle_line2" text,
	"raw_omm_json" jsonb,
	"mean_motion" double precision NOT NULL,
	"eccentricity" double precision NOT NULL,
	"inclination" double precision NOT NULL,
	"raan" double precision NOT NULL,
	"argument_of_perigee" double precision NOT NULL,
	"mean_anomaly" double precision NOT NULL,
	"bstar" double precision DEFAULT 0 NOT NULL,
	"semi_major_axis_km" double precision NOT NULL,
	"perigee_altitude_km" double precision NOT NULL,
	"apogee_altitude_km" double precision NOT NULL,
	"orbital_period_minutes" double precision NOT NULL,
	"validation_status" text DEFAULT 'valid' NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tle_history_ecc_chk" CHECK ("tle_history"."eccentricity" >= 0 AND "tle_history"."eccentricity" < 1),
	CONSTRAINT "tle_history_mm_chk" CHECK ("tle_history"."mean_motion" > 0),
	CONSTRAINT "tle_history_inc_chk" CHECK ("tle_history"."inclination" >= 0 AND "tle_history"."inclination" <= 180),
	CONSTRAINT "tle_history_sma_chk" CHECK ("tle_history"."semi_major_axis_km" > 0),
	CONSTRAINT "tle_history_period_chk" CHECK ("tle_history"."orbital_period_minutes" > 0),
	CONSTRAINT "tle_history_validation_chk" CHECK ("tle_history"."validation_status" IN ('valid', 'stale_warning'))
);
--> statement-breakpoint
CREATE TABLE "risk_assessments" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"norad_id" integer NOT NULL,
	"assessment_time" timestamp with time zone DEFAULT now() NOT NULL,
	"assessment_version" text NOT NULL,
	"risk_score" double precision,
	"risk_level" text DEFAULT 'unvalidated' NOT NULL,
	"conjunction_count" integer,
	"minimum_miss_distance_km" double precision,
	"relative_velocity_km_s" double precision,
	"tle_history_id" bigint,
	"methodology" text NOT NULL,
	"is_validated" boolean DEFAULT false NOT NULL,
	"assessment_metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "risk_assessments_score_chk" CHECK ("risk_assessments"."risk_score" IS NULL OR ("risk_assessments"."risk_score" >= 0 AND "risk_assessments"."risk_score" <= 100)),
	CONSTRAINT "risk_assessments_level_chk" CHECK ("risk_assessments"."risk_level" IN ('low', 'medium', 'high', 'critical', 'experimental', 'unvalidated')),
	CONSTRAINT "risk_assessments_miss_chk" CHECK ("risk_assessments"."minimum_miss_distance_km" IS NULL OR "risk_assessments"."minimum_miss_distance_km" >= 0),
	CONSTRAINT "risk_assessments_relvel_chk" CHECK ("risk_assessments"."relative_velocity_km_s" IS NULL OR "risk_assessments"."relative_velocity_km_s" >= 0)
);
--> statement-breakpoint
CREATE TABLE "model_predictions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"model_name" text NOT NULL,
	"model_version" text NOT NULL,
	"prediction_type" text NOT NULL,
	"norad_id" integer,
	"predicted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prediction_horizon" text NOT NULL,
	"prediction_target_time" timestamp with time zone NOT NULL,
	"prediction_value" double precision NOT NULL,
	"prediction_metadata" jsonb,
	"confidence" double precision,
	"feature_snapshot" jsonb,
	"training_dataset_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_predictions_confidence_chk" CHECK ("model_predictions"."confidence" IS NULL OR ("model_predictions"."confidence" >= 0 AND "model_predictions"."confidence" <= 1))
);
--> statement-breakpoint
ALTER TABLE "anomaly_events" ADD CONSTRAINT "anomaly_events_norad_id_space_objects_norad_id_fk" FOREIGN KEY ("norad_id") REFERENCES "public"."space_objects"("norad_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anomaly_events" ADD CONSTRAINT "anomaly_events_baseline_tle_history_id_tle_history_id_fk" FOREIGN KEY ("baseline_tle_history_id") REFERENCES "public"."tle_history"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anomaly_events" ADD CONSTRAINT "anomaly_events_comparison_tle_history_id_tle_history_id_fk" FOREIGN KEY ("comparison_tle_history_id") REFERENCES "public"."tle_history"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tle_history" ADD CONSTRAINT "tle_history_norad_id_space_objects_norad_id_fk" FOREIGN KEY ("norad_id") REFERENCES "public"."space_objects"("norad_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_norad_id_space_objects_norad_id_fk" FOREIGN KEY ("norad_id") REFERENCES "public"."space_objects"("norad_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_tle_history_id_tle_history_id_fk" FOREIGN KEY ("tle_history_id") REFERENCES "public"."tle_history"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_predictions" ADD CONSTRAINT "model_predictions_norad_id_space_objects_norad_id_fk" FOREIGN KEY ("norad_id") REFERENCES "public"."space_objects"("norad_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "anomaly_events_pair_type_uidx" ON "anomaly_events" USING btree ("norad_id","baseline_tle_history_id","comparison_tle_history_id","anomaly_type");--> statement-breakpoint
CREATE INDEX "anomaly_events_norad_detected_idx" ON "anomaly_events" USING btree ("norad_id","detected_at");--> statement-breakpoint
CREATE INDEX "anomaly_events_severity_detected_idx" ON "anomaly_events" USING btree ("severity","detected_at");--> statement-breakpoint
CREATE INDEX "anomaly_events_type_detected_idx" ON "anomaly_events" USING btree ("anomaly_type","detected_at");--> statement-breakpoint
CREATE UNIQUE INDEX "congestion_shell_snapshot_uidx" ON "congestion_shell_snapshots" USING btree ("snapshot_time","shell_label","orbital_regime","methodology_version");--> statement-breakpoint
CREATE INDEX "congestion_shell_time_idx" ON "congestion_shell_snapshots" USING btree ("snapshot_time");--> statement-breakpoint
CREATE INDEX "congestion_shell_alt_idx" ON "congestion_shell_snapshots" USING btree ("altitude_min_km","altitude_max_km");--> statement-breakpoint
CREATE INDEX "congestion_shell_regime_time_idx" ON "congestion_shell_snapshots" USING btree ("orbital_regime","snapshot_time");--> statement-breakpoint
CREATE INDEX "debris_norad_idx" ON "debris" USING btree ("norad_id");--> statement-breakpoint
CREATE INDEX "debris_type_idx" ON "debris" USING btree ("object_type");--> statement-breakpoint
CREATE INDEX "satellites_norad_idx" ON "satellites" USING btree ("norad_id");--> statement-breakpoint
CREATE INDEX "satellites_orbit_idx" ON "satellites" USING btree ("orbit_type");--> statement-breakpoint
CREATE INDEX "space_objects_class_idx" ON "space_objects" USING btree ("object_class");--> statement-breakpoint
CREATE INDEX "space_objects_regime_idx" ON "space_objects" USING btree ("orbit_regime");--> statement-breakpoint
CREATE INDEX "space_objects_last_seen_idx" ON "space_objects" USING btree ("last_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tle_history_norad_hash_uidx" ON "tle_history" USING btree ("norad_id","content_hash");--> statement-breakpoint
CREATE INDEX "tle_history_norad_epoch_idx" ON "tle_history" USING btree ("norad_id","epoch");--> statement-breakpoint
CREATE INDEX "tle_history_epoch_idx" ON "tle_history" USING btree ("epoch");--> statement-breakpoint
CREATE INDEX "tle_history_ingested_idx" ON "tle_history" USING btree ("ingested_at");--> statement-breakpoint
CREATE INDEX "risk_assessments_norad_time_idx" ON "risk_assessments" USING btree ("norad_id","assessment_time");--> statement-breakpoint
CREATE INDEX "risk_assessments_version_time_idx" ON "risk_assessments" USING btree ("assessment_version","assessment_time");--> statement-breakpoint
CREATE INDEX "risk_assessments_tle_idx" ON "risk_assessments" USING btree ("tle_history_id");--> statement-breakpoint
CREATE INDEX "risk_assessments_level_idx" ON "risk_assessments" USING btree ("risk_level");--> statement-breakpoint
CREATE INDEX "model_predictions_model_time_idx" ON "model_predictions" USING btree ("model_name","model_version","predicted_at");--> statement-breakpoint
CREATE INDEX "model_predictions_type_target_idx" ON "model_predictions" USING btree ("prediction_type","prediction_target_time");--> statement-breakpoint
CREATE INDEX "model_predictions_norad_time_idx" ON "model_predictions" USING btree ("norad_id","predicted_at");