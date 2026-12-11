export const OIP_INGESTION_LOCK_KEY = 20261211;

export interface AdvisoryLockSessionClient {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  release: () => void | Promise<void>;
}

export interface AdvisoryLockPool {
  connect: () => Promise<AdvisoryLockSessionClient>;
}

export interface AdvisoryLockResult<T> {
  acquired: boolean;
  result?: T;
}

/**
 * Executes `fn` while holding a session-level PostgreSQL advisory lock (`pg_try_advisory_lock`)
 * on a single pinned session connection. Always unlocks and releases the connection in `finally`.
 *
 * NOTE: Session advisory locks require a direct session-mode PostgreSQL connection (or Neon
 * unpooled endpoint), not transaction-mode PgBouncer pooling.
 */
export async function withPgAdvisoryLock<T>(
  pool: AdvisoryLockPool,
  lockKey: number = OIP_INGESTION_LOCK_KEY,
  fn: () => Promise<T>,
): Promise<AdvisoryLockResult<T>> {
  const client = await pool.connect();
  let acquired = false;

  try {
    const lockRes = await client.query("SELECT pg_try_advisory_lock($1) AS acquired", [lockKey]);
    acquired = Boolean(lockRes.rows?.[0]?.acquired);

    if (!acquired) {
      return { acquired: false };
    }

    const result = await fn();
    return { acquired: true, result };
  } finally {
    if (acquired) {
      try {
        await client.query("SELECT pg_advisory_unlock($1)", [lockKey]);
      } catch {
        // Connection teardown will automatically release any session-level advisory lock
      }
    }
    await client.release();
  }
}
