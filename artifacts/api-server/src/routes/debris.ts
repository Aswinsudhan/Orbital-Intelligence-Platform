import { Router } from "express";
import { db, debrisTable, satellitesTable } from "@workspace/db";
import { eq, ilike, and, asc, sql, or, type SQL } from "drizzle-orm";
import { ListDebrisQueryParams } from "@workspace/api-zod";

const router = Router();

router.get("/", async (req, res) => {
  try {
    const parsed = ListDebrisQueryParams.safeParse(req.query);
    const params = parsed.success ? parsed.data : {};

    const {
      type,
      search,
      page = 1,
      limit = 50,
    } = params;

    const pageNum = Math.max(1, Number(page || req.query.page || 1));
    const limitParam = Number(limit || req.query.limit || 50);
    const limitNum = Math.min(2000, Math.max(1, limitParam));
    const offset = (pageNum - 1) * limitNum;

    const conditions: SQL[] = [
      sql`NOT EXISTS (SELECT 1 FROM ${satellitesTable} s WHERE s.norad_id = ${debrisTable.noradId})`,
    ];

    if (search) {
      const searchCond = or(
        ilike(debrisTable.name, `%${search}%`),
        sql`CAST(${debrisTable.noradId} AS TEXT) ILIKE ${`%${search}%`}`
      );
      if (searchCond) conditions.push(searchCond);
    }

    if (type && type !== "all") {
      if (type === "debris") {
        conditions.push(eq(debrisTable.objectType, "DEBRIS"));
      } else if (type === "rocket_body") {
        conditions.push(eq(debrisTable.objectType, "ROCKET BODY"));
      } else if (type === "unknown") {
        conditions.push(eq(debrisTable.objectType, "UNKNOWN"));
      }
    }

    const whereClause = and(...conditions);

    const [data, countResult] = await Promise.all([
      db
        .select()
        .from(debrisTable)
        .where(whereClause)
        .orderBy(asc(debrisTable.name))
        .limit(limitNum)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(debrisTable)
        .where(whereClause),
    ]);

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
      total: countResult[0]?.count ?? 0,
      page: pageNum,
      limit: limitNum,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to list debris");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
