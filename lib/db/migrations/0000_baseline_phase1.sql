CREATE TABLE IF NOT EXISTS "satellites" (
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
CREATE TABLE IF NOT EXISTS "debris" (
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
CREATE TABLE IF NOT EXISTS "risk_scores" (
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
CREATE TABLE IF NOT EXISTS "collision_events" (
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
CREATE TABLE IF NOT EXISTS "congestion_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"total_objects" integer DEFAULT 0 NOT NULL,
	"satellites" integer DEFAULT 0 NOT NULL,
	"debris" integer DEFAULT 0 NOT NULL,
	"rocket_bodies" integer DEFAULT 0 NOT NULL,
	"recorded_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_refreshes" (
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
CREATE INDEX IF NOT EXISTS "satellites_norad_idx" ON "satellites" USING btree ("norad_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "satellites_orbit_idx" ON "satellites" USING btree ("orbit_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "debris_norad_idx" ON "debris" USING btree ("norad_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "debris_type_idx" ON "debris" USING btree ("object_type");