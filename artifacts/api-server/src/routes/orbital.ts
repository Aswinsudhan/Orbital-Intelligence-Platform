import { Router } from "express";
import { db, satellitesTable, debrisTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import * as satellite from "satellite.js";
import {
  isTleStale,
  propagateTemeState,
  validateTleLines,
} from "../lib/orbital-validation";

const router = Router();

// GET /api/rocket-bodies
router.get("/rocket-bodies", async (req, res) => {
  try {
    const limitParam = Number(req.query.limit || 500);
    const limitNum = Math.min(2000, Math.max(1, Number.isFinite(limitParam) ? limitParam : 500));

    const data = await db
      .select()
      .from(debrisTable)
      .where(eq(debrisTable.objectType, "ROCKET BODY"))
      .limit(limitNum);

    res.json({
      data: data.map((d) => ({
        id: d.id,
        noradId: d.noradId,
        name: d.name,
        objectType: d.objectType,
        altitude: d.altitude,
        inclination: d.inclination,
        eccentricity: d.eccentricity,
        epoch: d.epoch,
        tle1: d.tle1,
        tle2: d.tle2,
        lastUpdated: d.lastUpdated,
      })),
      total: data.length,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to fetch rocket bodies");
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/orbital-position/:noradId
router.get("/orbital-position/:noradId", async (req, res) => {
  try {
    const noradId = parseInt(req.params.noradId, 10);
    if (isNaN(noradId)) {
      res.status(400).json({ error: "Invalid NORAD ID" });
      return;
    }

    const [sat] = await db
      .select()
      .from(satellitesTable)
      .where(eq(satellitesTable.noradId, noradId));

    let record: {
      noradId: number;
      name: string;
      objectType: string;
      orbitType: string;
      tle1: string | null;
      tle2: string | null;
      inclination: number | null;
      altitude: number | null;
      epoch: string | null;
      lastUpdated: Date;
    } | null = null;

    if (sat) {
      record = {
        noradId: sat.noradId,
        name: sat.name,
        objectType: "PAYLOAD",
        orbitType: sat.orbitType ?? "UNKNOWN",
        tle1: sat.tle1,
        tle2: sat.tle2,
        inclination: sat.inclination,
        altitude: sat.altitude,
        epoch: sat.epoch,
        lastUpdated: sat.lastUpdated,
      };
    } else {
      const [deb] = await db
        .select()
        .from(debrisTable)
        .where(eq(debrisTable.noradId, noradId));

      if (deb) {
        record = {
          noradId: deb.noradId,
          name: deb.name,
          objectType: deb.objectType,
          orbitType: "UNKNOWN",
          tle1: deb.tle1,
          tle2: deb.tle2,
          inclination: deb.inclination,
          altitude: deb.altitude,
          epoch: deb.epoch,
          lastUpdated: deb.lastUpdated,
        };
      }
    }

    if (!record || !record.tle1 || !record.tle2) {
      res.status(404).json({ error: "Orbital object or TLE data not found" });
      return;
    }

    const tleCheck = validateTleLines(record.tle1, record.tle2, record.noradId);
    if (!tleCheck.valid || !tleCheck.satrec || !tleCheck.epochUtc) {
      req.log.warn({ noradId: record.noradId, reason: tleCheck.reason }, "Stored TLE failed validation");
      res.status(422).json({ error: "Stored TLE failed orbital validation" });
      return;
    }

    const now = new Date();
    const currentState = propagateTemeState(tleCheck.satrec, now);
    if (
      !currentState.valid ||
      !currentState.positionTemeKm ||
      !currentState.velocityTemeKmS ||
      currentState.latitudeDeg === undefined ||
      currentState.longitudeDeg === undefined ||
      currentState.altitudeKm === undefined ||
      currentState.speedKmS === undefined
    ) {
      req.log.warn({ noradId: record.noradId, reason: currentState.reason }, "SGP4 propagation rejected");
      res.status(422).json({ error: currentState.reason ?? "SGP4 propagation failed" });
      return;
    }

    // Generate predicted 3D path over 1 full orbital period (geodetic WGS-84 ground track coordinates)
    const predictedPath: Array<{ latitude: number; longitude: number; altitude: number; timestamp: string }> = [];
    const meanMotionRevPerDay = tleCheck.satrec.no * (720 / Math.PI);
    const periodMinutes = meanMotionRevPerDay > 0 ? 1440 / meanMotionRevPerDay : 0;

    if (periodMinutes > 0 && Number.isFinite(periodMinutes)) {
      const stepSeconds = (periodMinutes * 60) / 60;
      for (let i = 0; i <= 60; i++) {
        const stepDate = new Date(now.getTime() + i * stepSeconds * 1000);
        const stepState = propagateTemeState(tleCheck.satrec, stepDate);
        if (
          stepState.valid &&
          stepState.latitudeDeg !== undefined &&
          stepState.longitudeDeg !== undefined &&
          stepState.altitudeKm !== undefined
        ) {
          predictedPath.push({
            latitude: stepState.latitudeDeg,
            longitude: stepState.longitudeDeg,
            altitude: stepState.altitudeKm,
            timestamp: stepDate.toISOString(),
          });
        }
      }
    }

    res.json({
      noradId: record.noradId,
      name: record.name,
      objectType: record.objectType,
      orbitType: record.orbitType,
      coordinateFrame: "TEME",
      latitude: currentState.latitudeDeg,
      longitude: currentState.longitudeDeg,
      altitude: currentState.altitudeKm,
      velocity: currentState.speedKmS,
      inclination: record.inclination,
      positionTeme: currentState.positionTemeKm,
      velocityTeme: currentState.velocityTemeKmS,
      // Legacy aliases retained for backwards compatibility — values are in TEME (km, km/s)
      positionEci: currentState.positionTemeKm,
      velocityEci: currentState.velocityTemeKmS,
      tle1: tleCheck.tle1,
      tle2: tleCheck.tle2,
      tleEpoch: tleCheck.epochUtc.toISOString(),
      isStale: isTleStale(tleCheck.epochUtc, now),
      lastUpdated: record.lastUpdated,
      calculationTimestamp: now.toISOString(),
      predictedPath,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to compute orbital position");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
