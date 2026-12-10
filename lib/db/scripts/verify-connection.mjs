import pg from "pg";

const { Pool } = pg;

const targetArg = process.argv.find((a) => a.startsWith("--target="));
const target = targetArg ? targetArg.slice("--target=".length) : "auto";

const unpooled = process.env.DATABASE_URL_UNPOOLED?.trim();
const runtime = process.env.DATABASE_URL?.trim();

let connectionString = null;
let sourceVar = null;

if (target === "unpooled") {
  connectionString = unpooled || null;
  sourceVar = unpooled ? "DATABASE_URL_UNPOOLED" : null;
} else if (target === "pooled") {
  connectionString = runtime || null;
  sourceVar = runtime ? "DATABASE_URL" : null;
} else {
  connectionString = unpooled || runtime || null;
  sourceVar = unpooled ? "DATABASE_URL_UNPOOLED" : runtime ? "DATABASE_URL" : null;
}

if (!connectionString || !sourceVar) {
  const missingHint =
    target === "unpooled"
      ? "DATABASE_URL_UNPOOLED is not set."
      : target === "pooled"
        ? "DATABASE_URL is not set."
        : "neither DATABASE_URL_UNPOOLED nor DATABASE_URL is set.";
  console.error(
    JSON.stringify(
      {
        dnsResolved: false,
        connection: "failed",
        queriesSucceeded: false,
        error: `Configuration missing: ${missingHint}`,
      },
      null,
      2,
    ),
  );
  process.exit(1);
}

const isNeon =
  connectionString.includes("neon.tech") ||
  connectionString.includes("sslmode=require") ||
  process.env.NODE_ENV === "production";

const pool = new Pool({
  connectionString,
  ssl: isNeon ? { rejectUnauthorized: false } : undefined,
  connectionTimeoutMillis: 15000,
});

function sanitizeError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, "[REDACTED_CONNECTION_STRING]")
    .replace(/[a-z0-9.-]+\.neon\.tech\b/gi, "[REDACTED_HOST]")
    .replace(/(ENOTFOUND|EAI_AGAIN)\s+[^\s'"]+/gi, "$1 [REDACTED_HOST]");
}

async function main() {
  const client = await pool.connect();
  try {
    const pingRes = await client.query("SELECT 1 AS connection_test");
    const infoRes = await client.query("SELECT current_database(), version()");

    const testVal = pingRes.rows[0]?.connection_test;
    const infoRow = infoRes.rows[0] ?? {};
    const dbName = infoRow.current_database ?? "unknown";
    const pgVersion = infoRow.version ?? "unknown";
    const bothOk = testVal === 1 && typeof dbName === "string" && typeof pgVersion === "string";

    console.log(
      JSON.stringify(
        {
          dnsResolved: true,
          connection: "successful",
          queriesSucceeded: bothOk,
          sourceVariable: sourceVar,
          tlsEnabled: Boolean(isNeon),
          databaseName: dbName,
          postgresVersion: pgVersion,
          queryExecutionResult: {
            connection_test: testVal,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    client.release();
  }
}

try {
  await main();
} catch (err) {
  const rawMsg = err instanceof Error ? err.message : String(err);
  const isDnsError = /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(rawMsg);
  console.error(
    JSON.stringify(
      {
        dnsResolved: !isDnsError,
        connection: "failed",
        queriesSucceeded: false,
        sourceVariable: sourceVar,
        error: sanitizeError(err),
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
