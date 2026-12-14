import { Router } from "express";
import { db, dataRefreshesTable } from "@workspace/db";
import { desc, inArray } from "drizzle-orm";
import {
  RENDER_INGESTION_DISABLED_REASON,
  getCatalogObjectCounts,
  getRefreshState,
  getTruthfulFeedStatuses,
  stopScheduler,
} from "../lib/data-service";
import { requireAdminKey } from "../middlewares/auth";

const router = Router();

router.get("/last-update", async (req, res) => {
  try {
    const [counts, lastRefresh] = await Promise.all([
      getCatalogObjectCounts(),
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
      satelliteCount: counts.satelliteCount,
      debrisCount: counts.debrisCount,
      rocketBodyCount: counts.rocketBodyCount,
      unknownCount: counts.unknownCount,
      totalCatalogObjects: counts.totalCatalogObjects,
      nextRefresh: state.nextRefreshAt?.toISOString() ?? null,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to get last update");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/admin/refresh", requireAdminKey, (_req, res) => {
  res.status(409).json({
    success: false,
    disabled: true,
    ingestionOwner: "github-actions",
    error: RENDER_INGESTION_DISABLED_REASON,
    message: RENDER_INGESTION_DISABLED_REASON,
    startedAt: new Date().toISOString(),
  });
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
      ingestionOwner: "github-actions",
      renderIngestionEnabled: false,
      ingestionDelegationNote: RENDER_INGESTION_DISABLED_REASON,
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

router.post("/admin/scheduler/enable", requireAdminKey, (_req, res) => {
  res.status(409).json({
    success: false,
    disabled: true,
    ingestionOwner: "github-actions",
    error: RENDER_INGESTION_DISABLED_REASON,
    message: RENDER_INGESTION_DISABLED_REASON,
  });
});

router.post("/admin/scheduler/disable", requireAdminKey, (_req, res) => {
  stopScheduler();
  res.json({
    success: true,
    disabled: true,
    ingestionOwner: "github-actions",
    message: "Auto-sync scheduler is disabled on Render; CelesTrak ingestion is delegated to GitHub Actions.",
  });
});

export default router;
