export const OIP_INGESTION_LOCK_KEY = 20261211;

export interface AdvisoryLockSessionClient {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  release: (destroy?: boolean | Error) => void | Promise<void>;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  off?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

export interface AdvisoryLockPool {
  connect: () => Promise<AdvisoryLockSessionClient>;
  options?: {
    connectionString?: string;
  };
}

export interface AdvisoryLockContext {
  lockKey: number;
  isLockLost: () => boolean;
  assertLockHeld: () => Promise<void>;
}

export interface AdvisoryLockResult<T> {
  acquired: boolean;
  result?: T;
}

export interface DatabaseUrlValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Validates that a PostgreSQL connection string is syntactically valid and points to a
 * direct/session-mode endpoint (rejecting Neon `-pooler` / PgBouncer transaction pooling),
 * returning strictly sanitized error messages with zero credentials or full URLs exposed.
 */
export function validateSessionDatabaseUrl(
  rawUrl: string | null | undefined,
): DatabaseUrlValidationResult {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    return {
      valid: false,
      reason: "Database ingestion URL is missing or empty; provide a direct PostgreSQL URI.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      reason: "Malformed PostgreSQL connection URL; expected a valid postgres:// or postgresql:// URI.",
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    return {
      valid: false,
      reason: "Unsupported database URL scheme; expected postgres:// or postgresql://.",
    };
  }

  const host = parsed.hostname.trim().toLowerCase();
  if (!host) {
    return {
      valid: false,
      reason: "Malformed PostgreSQL connection URL: missing hostname.",
    };
  }

  const isNeonPooler = host.includes("-pooler.") || host.endsWith("-pooler");
  const hasPgBouncerParam = parsed.searchParams.get("pgbouncer")?.toLowerCase() === "true";
  if (isNeonPooler || hasPgBouncerParam) {
    return {
      valid: false,
      reason:
        "Transaction-pooled PostgreSQL connections ('-pooler' / pgbouncer) are rejected; provide a direct/unpooled session-mode connection string so pg_try_advisory_lock remains pinned to one session.",
    };
  }

  return { valid: true };
}

export function getAdvisoryLockTag(lockKey: number | bigint): {
  classId: number;
  objId: number;
  objSubId: 1;
} {
  const keyBig = BigInt.asUintN(64, BigInt(lockKey));
  return {
    classId: Number((keyBig >> 32n) & 0xffffffffn),
    objId: Number(keyBig & 0xffffffffn),
    objSubId: 1,
  };
}

/**
 * Executes `fn` while holding a session-level PostgreSQL advisory lock (`pg_try_advisory_lock`)
 * on a single pinned direct-session connection. Rejects transaction-pooled URLs, tracks broken
 * socket connections via client error/end events, exposes async `assertLockHeld()` verifying
 * exact `pg_locks` `(classid, objid, objsubid)` ownership, and cleanly unlocks/releases in `finally`
 * (destroying the client only when the socket itself is broken or unlock fails).
 */
export async function withPgAdvisoryLock<T>(
  pool: AdvisoryLockPool,
  lockKey: number = OIP_INGESTION_LOCK_KEY,
  fn: (context: AdvisoryLockContext) => Promise<T>,
): Promise<AdvisoryLockResult<T>> {
  const poolUrl = pool.options?.connectionString;
  if (poolUrl !== undefined) {
    const check = validateSessionDatabaseUrl(poolUrl);
    if (!check.valid) {
      throw new Error(check.reason ?? "Invalid PostgreSQL session connection URL for advisory locking.");
    }
  }

  const client = await pool.connect();
  const { classId, objId, objSubId } = getAdvisoryLockTag(lockKey);
  let acquired = false;
  let connectionBroken = false;
  let unlockFailed = false;

  const onClientError = () => {
    connectionBroken = true;
  };
  const onClientEnd = () => {
    connectionBroken = true;
  };

  if (typeof client.on === "function") {
    client.on("error", onClientError);
    client.on("end", onClientEnd);
  }

  const detachListeners = () => {
    const removeFn =
      typeof client.removeListener === "function"
        ? client.removeListener.bind(client)
        : typeof client.off === "function"
          ? client.off.bind(client)
          : null;
    if (removeFn) {
      removeFn("error", onClientError);
      removeFn("end", onClientEnd);
    }
  };

  const lockContext: AdvisoryLockContext = {
    lockKey,
    isLockLost: () => !acquired || connectionBroken,
    assertLockHeld: async () => {
      if (!acquired || connectionBroken) {
        throw new Error("PostgreSQL advisory lock connection was lost; aborting ingestion.");
      }
      try {
        const res = await client.query(
          "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND classid = $1::oid AND objid = $2::oid AND objsubid = $3 AND granted) AS held",
          [classId, objId, objSubId],
        );
        if (res.rows?.[0] && "held" in res.rows[0] && !Boolean(res.rows[0].held)) {
          throw new Error("PostgreSQL advisory lock is no longer held by this session; aborting ingestion.");
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes("advisory lock is no longer held")) {
          // Session is still connected (query returned held=false); lock ownership was lost externally
          acquired = false;
          throw err;
        }
        connectionBroken = true;
        if (err instanceof Error && err.message.includes("advisory lock")) {
          throw err;
        }
        throw new Error("PostgreSQL advisory lock session check failed; aborting ingestion.");
      }
    },
  };

  try {
    try {
      const lockRes = await client.query("SELECT pg_try_advisory_lock($1) AS acquired", [lockKey]);
      acquired = Boolean(lockRes.rows?.[0]?.acquired);
    } catch (lockErr) {
      connectionBroken = true;
      throw lockErr;
    }

    if (!acquired) {
      return { acquired: false };
    }

    const result = await fn(lockContext);
    return { acquired: true, result };
  } finally {
    detachListeners();
    if (acquired && !connectionBroken) {
      try {
        await client.query("SELECT pg_advisory_unlock($1)", [lockKey]);
      } catch {
        unlockFailed = true;
      }
    }
    try {
      await client.release(connectionBroken || unlockFailed);
    } catch {
      // Ignore secondary release errors during cleanup
    }
  }
}
