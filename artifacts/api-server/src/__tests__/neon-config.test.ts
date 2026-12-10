import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";

const REPO_ROOT = path.resolve(process.cwd(), "..", "..");
const LIB_DB_DIR = path.resolve(REPO_ROOT, "lib", "db");
const FRONTEND_SRC_DIR = path.resolve(REPO_ROOT, "artifacts", "oip", "src");

function runNodeWithEnv(
  modulePath: string,
  evalCode: string,
  envOverrides: Record<string, string | undefined>,
) {
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === "DATABASE_URL" || k === "DATABASE_URL_UNPOOLED") continue;
    if (v !== undefined) cleanEnv[k] = v;
  }
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v !== undefined) cleanEnv[k] = v;
  }

  return spawnSync(
    process.execPath,
    ["--input-type=module", "-e", evalCode.replace("__MOD__", modulePath.replace(/\\/g, "/"))],
    {
      cwd: LIB_DB_DIR,
      env: cleanEnv,
      encoding: "utf8",
    },
  );
}

test("Scenario 1: Runtime connection (lib/db/src/index.ts) uses DATABASE_URL with Neon TLS and does not require DATABASE_URL_UNPOOLED", async () => {
  mkdirSync(path.join(LIB_DB_DIR, ".tmp-test-cache"), { recursive: true });
  const tmpDir = mkdtempSync(path.join(LIB_DB_DIR, ".tmp-test-cache", "runtime-"));
  const outFile = path.join(tmpDir, "db-index.mjs");

  try {
    await build({
      entryPoints: [path.join(LIB_DB_DIR, "src", "index.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: outFile,
      packages: "external",
    });

    const pooledUrl =
      "postgresql://demo_user:demo_pass@ep-demo-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";

    // Works with DATABASE_URL alone (DATABASE_URL_UNPOOLED unset)
    const okRun = runNodeWithEnv(
      outFile,
      `
      const mod = await import("file:///__MOD__");
      const out = {
        hasPool: Boolean(mod.pool),
        hasDb: Boolean(mod.db),
        ssl: mod.pool.options.ssl,
        connectionString: mod.pool.options.connectionString,
      };
      await mod.pool.end();
      console.log(JSON.stringify(out));
      `,
      { DATABASE_URL: pooledUrl, DATABASE_URL_UNPOOLED: undefined },
    );

    assert.equal(okRun.status, 0, okRun.stderr);
    const parsed = JSON.parse(okRun.stdout.trim()) as {
      hasPool: boolean;
      hasDb: boolean;
      ssl?: { rejectUnauthorized?: boolean };
      connectionString?: string;
    };
    assert.equal(parsed.hasPool, true);
    assert.equal(parsed.hasDb, true);
    assert.deepEqual(parsed.ssl, { rejectUnauthorized: false });
    assert.equal(parsed.connectionString, pooledUrl);

    // Fails if DATABASE_URL is missing, even if DATABASE_URL_UNPOOLED is set
    const missingRuntimeUrl = runNodeWithEnv(
      outFile,
      `await import("file:///__MOD__");`,
      {
        DATABASE_URL: undefined,
        DATABASE_URL_UNPOOLED: "postgresql://demo:demo@ep-demo.neon.tech/neondb?sslmode=require",
      },
    );
    assert.notEqual(missingRuntimeUrl.status, 0);
    assert.match(missingRuntimeUrl.stderr, /DATABASE_URL must be set/);
  } finally {
    rmSync(path.join(LIB_DB_DIR, ".tmp-test-cache"), { recursive: true, force: true });
  }
});

test("Scenarios 2, 3 & 4: Migration config (lib/db/drizzle.config.ts) prefers DATABASE_URL_UNPOOLED, falls back to DATABASE_URL, and errors clearly when both missing", async () => {
  mkdirSync(path.join(LIB_DB_DIR, ".tmp-test-cache"), { recursive: true });
  const tmpDir = mkdtempSync(path.join(LIB_DB_DIR, ".tmp-test-cache", "drizzle-"));
  const outFile = path.join(tmpDir, "drizzle-config.mjs");

  try {
    await build({
      entryPoints: [path.join(LIB_DB_DIR, "drizzle.config.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: outFile,
      packages: "external",
    });

    const unpooledUrl =
      "postgresql://demo_user:demo_pass@ep-demo-direct.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
    const pooledUrl =
      "postgresql://demo_user:demo_pass@ep-demo-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";

    // Scenario 2: Prefers DATABASE_URL_UNPOOLED when both are provided
    const preferUnpooled = runNodeWithEnv(
      outFile,
      `const cfg = (await import("file:///__MOD__")).default; console.log(JSON.stringify(cfg));`,
      { DATABASE_URL_UNPOOLED: unpooledUrl, DATABASE_URL: pooledUrl },
    );
    assert.equal(preferUnpooled.status, 0, preferUnpooled.stderr);
    const cfgUnpooled = JSON.parse(preferUnpooled.stdout.trim()) as {
      dialect: string;
      schema: string;
      out: string;
      dbCredentials: { url: string };
    };
    assert.equal(cfgUnpooled.dialect, "postgresql");
    assert.equal(cfgUnpooled.schema, "./src/schema");
    assert.equal(cfgUnpooled.out, "./migrations");
    assert.equal(cfgUnpooled.dbCredentials.url, unpooledUrl);

    // Scenario 3: Falls back to DATABASE_URL when DATABASE_URL_UNPOOLED is missing or blank
    const fallbackPooled = runNodeWithEnv(
      outFile,
      `const cfg = (await import("file:///__MOD__")).default; console.log(JSON.stringify(cfg));`,
      { DATABASE_URL_UNPOOLED: "   ", DATABASE_URL: pooledUrl },
    );
    assert.equal(fallbackPooled.status, 0, fallbackPooled.stderr);
    const cfgFallback = JSON.parse(fallbackPooled.stdout.trim()) as {
      dbCredentials: { url: string };
    };
    assert.equal(cfgFallback.dbCredentials.url, pooledUrl);

    // Scenario 4: Fails with clear error when neither variable is configured
    const missingBoth = runNodeWithEnv(
      outFile,
      `await import("file:///__MOD__");`,
      { DATABASE_URL_UNPOOLED: undefined, DATABASE_URL: undefined },
    );
    assert.notEqual(missingBoth.status, 0);
    assert.match(missingBoth.stderr, /DATABASE_URL_UNPOOLED.*DATABASE_URL/);
  } finally {
    rmSync(path.join(LIB_DB_DIR, ".tmp-test-cache"), { recursive: true, force: true });
  }
});

test("Security: Frontend source contains zero database connection strings or DATABASE_URL references", () => {
  const walk = (dir: string): string[] => {
    const files: string[] = [];
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        files.push(...walk(full));
      } else if (/\.(ts|tsx|js|jsx|html|json)$/.test(entry)) {
        files.push(full);
      }
    }
    return files;
  };

  for (const file of walk(FRONTEND_SRC_DIR)) {
    const content = readFileSync(file, "utf8");
    assert.equal(
      /DATABASE_URL|DATABASE_URL_UNPOOLED|neon\.tech|postgresql:\/\//i.test(content),
      false,
      `Unexpected DB URL or env reference in frontend file: ${file}`,
    );
  }
});
