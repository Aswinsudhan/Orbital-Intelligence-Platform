import http from "node:http";
import crypto from "node:crypto";
import dnsPromises from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TARGET_HOST = "celestrak.org";
const TARGET_PORT = 443;
const TARGET_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json";
const DNS_TIMEOUT_MS = 5000;
const TCP_TIMEOUT_MS = 5000;
const FETCH_TIMEOUT_MS = 8000;
const MAX_READ_BYTES = 65536;

function constantTimeMatch(provided, expected) {
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

function extractToken(req) {
  const headerToken = req.headers["x-probe-token"];
  if (typeof headerToken === "string" && headerToken.trim()) {
    return headerToken.trim();
  }
  const auth = req.headers["authorization"];
  if (typeof auth === "string") {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  }
  return null;
}

function formatErr(err, fallbackMsg) {
  if (err === null || err === undefined) {
    return {
      errorName: "UnknownError",
      errorCode: null,
      errorMessage: fallbackMsg,
      causeName: null,
      causeCode: null,
      causeMessage: null,
    };
  }
  if (typeof err !== "object") {
    return {
      errorName: typeof err,
      errorCode: null,
      errorMessage: String(err) || fallbackMsg,
      causeName: null,
      causeCode: null,
      causeMessage: null,
    };
  }
  const cause = err.cause;
  const causeObj = cause && typeof cause === "object" ? cause : null;
  return {
    errorName: err instanceof Error ? err.name : String(err.name || "Error"),
    errorCode: typeof err.code === "string" ? err.code : null,
    errorMessage: err instanceof Error ? err.message : String(err.message || fallbackMsg),
    causeName: cause instanceof Error ? cause.name : causeObj?.name ? String(causeObj.name) : null,
    causeCode: typeof causeObj?.code === "string" ? causeObj.code : null,
    causeMessage:
      cause instanceof Error
        ? cause.message
        : typeof causeObj?.message === "string"
          ? causeObj.message
          : null,
  };
}

export async function runDnsCheck(lookupFn = dnsPromises.lookup, timeoutMs = DNS_TIMEOUT_MS) {
  const started = Date.now();
  let timer = null;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`DNS lookup timed out after ${timeoutMs}ms`);
        err.name = "TimeoutError";
        err.code = "DNS_TIMEOUT";
        reject(err);
      }, timeoutMs);
    });

    const records = await Promise.race([
      lookupFn(TARGET_HOST, { all: true }),
      timeoutPromise,
    ]);

    const normalized = Array.isArray(records)
      ? records.map((r) => ({ address: String(r.address), family: Number(r.family) }))
      : [];

    return {
      hostname: TARGET_HOST,
      ok: normalized.length > 0,
      durationMs: Date.now() - started,
      addresses: normalized,
      errorName: null,
      errorCode: null,
      errorMessage: normalized.length > 0 ? null : "No DNS records returned",
    };
  } catch (err) {
    const info = formatErr(err, "DNS lookup failed");
    return {
      hostname: TARGET_HOST,
      ok: false,
      durationMs: Date.now() - started,
      addresses: [],
      errorName: info.errorName,
      errorCode: info.errorCode,
      errorMessage: info.errorMessage,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function runTcpCheckSingle(address, connectFn = net.connect, timeoutMs = TCP_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;

    const socket = connectFn({ host: address, port: TARGET_PORT });
    const guardTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({
        address,
        port: TARGET_PORT,
        ok: false,
        durationMs: Date.now() - started,
        errorName: "TimeoutError",
        errorCode: "TCP_CONNECT_TIMEOUT",
        errorMessage: `TCP connect timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    if (typeof socket.setTimeout === "function") {
      socket.setTimeout(timeoutMs);
    }

    socket.once("connect", () => {
      if (settled) return;
      settled = true;
      clearTimeout(guardTimer);
      socket.destroy();
      resolve({
        address,
        port: TARGET_PORT,
        ok: true,
        durationMs: Date.now() - started,
        errorName: null,
        errorCode: null,
        errorMessage: null,
      });
    });

    socket.once("timeout", () => {
      if (settled) return;
      settled = true;
      clearTimeout(guardTimer);
      socket.destroy();
      resolve({
        address,
        port: TARGET_PORT,
        ok: false,
        durationMs: Date.now() - started,
        errorName: "TimeoutError",
        errorCode: "TCP_CONNECT_TIMEOUT",
        errorMessage: `TCP socket timed out after ${timeoutMs}ms`,
      });
    });

    socket.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(guardTimer);
      socket.destroy();
      const info = formatErr(err, "TCP connect failed");
      resolve({
        address,
        port: TARGET_PORT,
        ok: false,
        durationMs: Date.now() - started,
        errorName: info.errorName,
        errorCode: info.errorCode,
        errorMessage: info.errorMessage,
      });
    });
  });
}

export async function runHttpsFetchCheck(fetchFn = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetchFn(TARGET_URL, {
      signal: controller.signal,
      headers: {
        "User-Agent": "OrbitalIntelligencePlatform-Probe/1.0",
        Accept: "application/json",
      },
    });

    let bytesRead = 0;
    let sampleTruncated = false;

    if (resp.body && typeof resp.body.getReader === "function") {
      const reader = resp.body.getReader();
      try {
        while (bytesRead < MAX_READ_BYTES) {
          const { done, value } = await reader.read();
          if (done) break;
          bytesRead += value ? value.byteLength : 0;
          if (bytesRead >= MAX_READ_BYTES) {
            sampleTruncated = true;
            await reader.cancel().catch(() => {});
            break;
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else if (typeof resp.arrayBuffer === "function") {
      const buf = await resp.arrayBuffer();
      bytesRead = buf.byteLength;
    }

    return {
      url: TARGET_URL,
      ok: resp.ok,
      status: resp.status,
      contentType: resp.headers?.get?.("content-type") ?? null,
      elapsedMs: Date.now() - started,
      bytesRead,
      sampleTruncated,
      errorName: null,
      errorMessage: null,
      causeName: null,
      causeCode: null,
      causeMessage: null,
    };
  } catch (err) {
    const info = formatErr(err, "HTTPS fetch failed");
    return {
      url: TARGET_URL,
      ok: false,
      status: null,
      contentType: null,
      elapsedMs: Date.now() - started,
      bytesRead: 0,
      sampleTruncated: false,
      errorName: info.errorName,
      errorMessage: info.errorMessage,
      causeName: info.causeName,
      causeCode: info.causeCode,
      causeMessage: info.causeMessage,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createProbeApp(deps = {}) {
  const {
    lookupFn = dnsPromises.lookup,
    connectFn = net.connect,
    fetchFn = globalThis.fetch,
    getProbeToken = () => process.env.PROBE_TOKEN,
    logFn = (line) => console.log(line),
    dnsTimeoutMs = DNS_TIMEOUT_MS,
    tcpTimeoutMs = TCP_TIMEOUT_MS,
    fetchTimeoutMs = FETCH_TIMEOUT_MS,
  } = deps;

  let probeExecuted = false;

  const sendJson = (res, statusCode, body) => {
    const payload = JSON.stringify(body);
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(payload);
  };

  const server = http.createServer(async (req, res) => {
    const method = req.method || "GET";
    const pathname = (req.url || "/").split("?")[0];

    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, { status: "ok", probeExecuted });
      return;
    }

    if (method === "GET" && pathname === "/probe") {
      const configuredToken = getProbeToken();
      if (!configuredToken || typeof configuredToken !== "string" || configuredToken.trim() === "") {
        sendJson(res, 503, { error: "PROBE_TOKEN environment variable is not configured" });
        return;
      }

      const suppliedToken = extractToken(req);
      if (!suppliedToken || !constantTimeMatch(suppliedToken, configuredToken.trim())) {
        sendJson(res, 401, { error: "Unauthorized: valid X-Probe-Token required" });
        return;
      }

      if (probeExecuted) {
        sendJson(res, 409, { error: "Probe already executed in this process; restart or delete service" });
        return;
      }
      probeExecuted = true;

      const runtime = {
        nodeVersion: process.version,
        undiciVersion: process.versions?.undici ?? null,
        platform: process.platform,
        arch: process.arch,
        timestampUtc: new Date().toISOString(),
      };

      const dnsResult = await runDnsCheck(lookupFn, dnsTimeoutMs);
      const ipv4Addresses = Array.from(
        new Set(dnsResult.addresses.filter((r) => r.family === 4).map((r) => r.address)),
      );

      const tcpResults = [];
      for (const ip of ipv4Addresses) {
        tcpResults.push(await runTcpCheckSingle(ip, connectFn, tcpTimeoutMs));
      }

      const httpsResult = await runHttpsFetchCheck(fetchFn, fetchTimeoutMs);

      const report = {
        runtime,
        dns: dnsResult,
        tcp: tcpResults,
        https: httpsResult,
      };

      logFn(JSON.stringify({ event: "celestrak_probe_result", ...report }));
      sendJson(res, 200, report);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  return server;
}

const isEntrypoint =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  const port = Number(process.env.PORT) || 10000;
  const server = createProbeApp();
  server.listen(port, "0.0.0.0", () => {
    console.log(
      JSON.stringify({
        event: "celestrak_probe_listening",
        port,
        nodeVersion: process.version,
        undiciVersion: process.versions?.undici ?? null,
        timestampUtc: new Date().toISOString(),
      }),
    );
  });
}
