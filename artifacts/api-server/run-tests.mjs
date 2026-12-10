import path from "node:path";
import { fileURLToPath } from "node:url";
import { rm, mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";

const dir = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(dir, ".tmp-test");

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

try {
  await build({
    entryPoints: [path.resolve(dir, "src/__tests__/phase1.test.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: path.resolve(outDir, "phase1.test.mjs"),
    external: ["*.node", "pino-pretty"],
    sourcemap: "inline",
    banner: {
      js: `import { createRequire as __testCrReq } from 'node:module';
import __testPath from 'node:path';
import __testUrl from 'node:url';
globalThis.require = __testCrReq(import.meta.url);
globalThis.__filename = __testUrl.fileURLToPath(import.meta.url);
globalThis.__dirname = __testPath.dirname(globalThis.__filename);
`,
    },
  });

  const result = spawnSync(process.execPath, ["--test", path.resolve(outDir, "phase1.test.mjs")], {
    stdio: "inherit",
    cwd: dir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      LOG_LEVEL: "silent",
    },
  });

  process.exitCode = result.status ?? 1;
} finally {
  await rm(outDir, { recursive: true, force: true });
}
