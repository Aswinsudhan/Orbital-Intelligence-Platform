import { logger } from "../lib/logger";
import { parseWorkerCliArgs, runWorkerIngestion } from "../lib/worker-ingest";

const { dryRun, triggeredBy } = parseWorkerCliArgs(process.argv.slice(2));

runWorkerIngestion({ dryRun, triggeredBy })
  .then((outcome) => {
    // Log sanitized summary only — never credentials or raw orbital datasets
    console.log(
      JSON.stringify(
        {
          event: "oip_worker_ingestion_outcome",
          mode: outcome.mode,
          lockAcquired: outcome.lockAcquired,
          skippedDueToLock: outcome.skippedDueToLock,
          summary: outcome.summary,
          historicalCounts: outcome.historicalCounts,
          feeds: outcome.feedReports.map((f) => ({
            feedKey: f.feedKey,
            status: f.status,
            recordCount: f.recordCount,
            rejectedCount: f.rejectedCount,
            staleCount: f.staleCount,
            errorMessage: f.errorMessage ?? null,
          })),
        },
        null,
        2,
      ),
    );

    if (!outcome.skippedDueToLock && outcome.summary && !outcome.summary.success) {
      process.exitCode = 1;
    }
  })
  .catch((err) => {
    logger.error(
      {
        errorName: err instanceof Error ? err.name : typeof err,
        errorMessage: err instanceof Error ? err.message : String(err),
      },
      "OIP worker ingestion exited with error",
    );
    process.exitCode = 1;
  });
