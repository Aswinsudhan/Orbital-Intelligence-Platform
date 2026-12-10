import { Router } from "express";
import { db, satellitesTable, debrisTable, dataRefreshesTable } from "@workspace/db";
import { eq, sql, desc, inArray } from "drizzle-orm";
import {
  performDataRefresh,
  getRefreshState,
  getTruthfulFeedStatuses,
  startScheduler,
  stopScheduler,
} from "../lib/data-service";
import { requireAdminKey } from "../middlewares/auth";

const router = Router();

router.get("/last-update", async (req, res) => {
  try {
    const [satCount, debrisCount, rocketCount, lastRefresh] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` }).from(satellitesTable),
      db.select({ count: sql<number>`count(*)::int` }).from(debrisTable).where(eq(debrisTable.objectType, "DEBRIS")),
      db.select({ count: sql<number>`count(*)::int` }).from(debrisTable).where(eq(debrisTable.objectType, "ROCKET BODY")),
      db
        .select()
        .from(dataRefreshesTable)
        .where(inArray(dataRefreshesTable.status, ["success", "partial"]))
        .orderBy(desc(dataRefreshesTable.completedAt))
        .limit(1),
    ]);

    const state = getRefreshState();

    res.json({
      lastRefresh: lastRefresh[0]?.completedAt?.toISOString() ?? null,
      satelliteCount: satCount[0]?.count ?? 0,
      debrisCount: debrisCount[0]?.count ?? 0,
      rocketBodyCount: rocketCount[0]?.count ?? 0,
      nextRefresh: state.nextRefreshAt?.toISOString() ?? null,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to get last update");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/admin/refresh", requireAdminKey, async (req, res) => {
  try {
    const state = getRefreshState();
    if (state.isRefreshing) {
      res.json({ success: false, message: "Refresh already in progress", startedAt: new Date().toISOString() });
      return;
    }

    const startedAt = new Date().toISOString();
    performDataRefresh("manual").catch((err) => {
      req.log.error({ err }, "Background refresh failed");
    });

    res.json({ success: true, message: "Data refresh started. This may take a few minutes.", startedAt });
  } catch (err) {
    req.log.error({ err }, "Failed to trigger refresh");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/admin/status", async (req, res) => {
  try {
    const state = getRefreshState();
    const [lastRefresh] = await db
      .select()
      .from(dataRefreshesTable)
      .orderBy(desc(dataRefreshesTable.completedAt))
      .limit(1);

    const lastSuccessAt = state.lastRefreshAt ?? lastRefresh?.completedAt ?? null;
    const { dataSourceStatus, feedDetails } = getTruthfulFeedStatuses(new Date(), lastSuccessAt);

    res.json({
      schedulerRunning: state.schedulerRunning,
      isRefreshing: state.isRefreshing,
      schedulerIntervalMinutes: state.schedulerIntervalMinutes,
      lastRefresh: lastSuccessAt ? lastSuccessAt.toISOString() : null,
      nextRefresh: state.nextRefreshAt?.toISOString() ?? null,
      dataSourceStatus,
      feedDetails,
      apiHealth: "ok",
    });
  } catch (err) {
    req.log.error({ err }, "Failed to get admin status");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/admin/scheduler/enable", requireAdminKey, (req, res) => {
  const raw = req.body?.intervalMinutes;
  const intervalMinutes = Number(raw);
  if (!intervalMinutes || intervalMinutes < 5 || intervalMinutes > 1440) {
    res.status(400).json({ error: "intervalMinutes must be between 5 and 1440" });
    return;
  }
  startScheduler(intervalMinutes);
  const state = getRefreshState();
  res.json({
    success: true,
    message: `Auto-sync enabled every ${intervalMinutes} minute(s)`,
    nextRefresh: state.nextRefreshAt?.toISOString() ?? null,
  });
});

router.post("/admin/scheduler/disable", requireAdminKey, (_req, res) => {
  stopScheduler();
  res.json({ success: true, message: "Auto-sync scheduler disabled" });
});

export default router;
