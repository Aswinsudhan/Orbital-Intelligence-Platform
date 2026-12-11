import test from "node:test";
import assert from "node:assert/strict";
import {
  extractFetchErrorDiagnostics,
  fetchAllCatalogs,
  fetchGroup3le,
  fetchGroupJson,
  sanitizeRequestUrl,
} from "../lib/celestrak";
import { logger } from "../lib/logger";

const SAMPLE_3LE = [
  "0 ISS (ZARYA)",
  "1 25544U 98067A   26343.90563013  .00007536  00000+0  14076-3 0  9996",
  "2 25544  51.6298 150.4438 0007256 113.1141 247.0613 15.49811391598995",
].join("\n");

test("extractFetchErrorDiagnostics handles TypeError with nested Undici cause", () => {
  const cause = new Error("Connect Timeout Error");
  (cause as Error & { name: string; code?: string }).name = "ConnectTimeoutError";
  (cause as Error & { code?: string }).code = "UND_ERR_CONNECT_TIMEOUT";
  const err = new TypeError("fetch failed", { cause });

  const diag = extractFetchErrorDiagnostics(err, "JSON fetch failed");
  assert.equal(diag.errorName, "TypeError");
  assert.equal(diag.errorMessage, "fetch failed");
  assert.equal(diag.causeName, "ConnectTimeoutError");
  assert.equal(diag.causeCode, "UND_ERR_CONNECT_TIMEOUT");
  assert.equal(diag.causeMessage, "Connect Timeout Error");
  assert.equal(diag.summary, "fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error)");
});

test("extractFetchErrorDiagnostics captures errno, syscall, address, port, hostname, and AggregateError cause", () => {
  const sysCause = Object.assign(new Error("connect ECONNREFUSED 104.168.149.178:443"), {
    name: "Error",
    code: "ECONNREFUSED",
    errno: -111,
    syscall: "connect",
    hostname: "celestrak.org",
    address: "104.168.149.178",
    port: 443,
  });
  const err = new TypeError("fetch failed", { cause: sysCause });

  const diag = extractFetchErrorDiagnostics(err);
  assert.equal(diag.causeCode, "ECONNREFUSED");
  assert.equal(diag.errno, -111);
  assert.equal(diag.syscall, "connect");
  assert.equal(diag.hostname, "celestrak.org");
  assert.equal(diag.address, "104.168.149.178");
  assert.equal(diag.port, 443);
  assert.equal(
    diag.summary,
    "fetch failed (ECONNREFUSED: connect ECONNREFUSED 104.168.149.178:443)",
  );

  // Nested AggregateError (Node Happy Eyeballs connection attempt list)
  const agg = new AggregateError([sysCause], "");
  const aggErr = new TypeError("fetch failed", { cause: agg });
  const aggDiag = extractFetchErrorDiagnostics(aggErr);
  assert.equal(aggDiag.causeCode, "ECONNREFUSED");
  assert.equal(aggDiag.address, "104.168.149.178");
});

test("extractFetchErrorDiagnostics handles Error without cause and non-Error thrown values safely", () => {
  const plainErr = new Error("Request aborted cleanly");
  const noCause = extractFetchErrorDiagnostics(plainErr);
  assert.equal(noCause.errorName, "Error");
  assert.equal(noCause.errorMessage, "Request aborted cleanly");
  assert.equal(noCause.causeName, null);
  assert.equal(noCause.causeCode, null);
  assert.equal(noCause.causeMessage, null);
  assert.equal(noCause.errno, null);
  assert.equal(noCause.syscall, null);
  assert.equal(noCause.address, null);
  assert.equal(noCause.summary, "Request aborted cleanly");

  const strDiag = extractFetchErrorDiagnostics("socket hang up string");
  assert.equal(strDiag.errorName, "StringError");
  assert.equal(strDiag.summary, "socket hang up string");

  const nullDiag = extractFetchErrorDiagnostics(null, "Fallback message");
  assert.equal(nullDiag.errorName, "UnknownError");
  assert.equal(nullDiag.summary, "Fallback message");

  const numDiag = extractFetchErrorDiagnostics(42);
  assert.equal(numDiag.errorName, "number");
  assert.equal(numDiag.summary, "42");

  const objDiag = extractFetchErrorDiagnostics({ name: "CustomObj", message: "opaque failure" });
  assert.equal(objDiag.errorName, "CustomObj");
  assert.equal(objDiag.summary, "opaque failure");
});

test("sanitizeRequestUrl redacts embedded credentials and sensitive query parameters", () => {
  const clean = sanitizeRequestUrl(
    "https://user:secret@celestrak.org/NORAD/elements/gp.php?GROUP=stations&token=abc123&FORMAT=json",
  );
  assert.equal(clean.includes("secret"), false);
  assert.equal(clean.includes("abc123"), false);
  assert.ok(clean.includes("GROUP=stations"));
});

test("fetchGroupJson and fetchGroup3le distinguish HTTP non-2xx errors and log sanitized fields", async () => {
  const logged: Array<{ payload: Record<string, unknown>; msg: string }> = [];
  const origError = logger.error.bind(logger);
  (logger as unknown as { error: (obj: Record<string, unknown>, msg: string) => void }).error = (
    obj,
    msg,
  ) => {
    logged.push({ payload: obj, msg });
  };

  try {
    const http429Fetch: typeof fetch = async () =>
      new Response("Too Many Requests", { status: 429, statusText: "Too Many Requests" });

    const jsonRes = await fetchGroupJson("stations", 5000, http429Fetch);
    assert.equal(jsonRes.ok, false);
    assert.equal(jsonRes.error, "JSON feed HTTP 429");

    const threeRes = await fetchGroup3le("stations", 5000, http429Fetch);
    assert.equal(threeRes.ok, false);
    assert.equal(threeRes.error, "3LE feed HTTP 429");

    assert.equal(logged.length, 2);
    assert.equal(logged[0].payload.group, "stations");
    assert.equal(logged[0].payload.feedKey, "celestrak_stations");
    assert.equal(logged[0].payload.format, "JSON");
    assert.equal(logged[0].payload.httpStatus, 429);
    assert.equal(logged[0].payload.failureKind, "http_error");
    assert.equal(logged[1].payload.format, "3LE");
    assert.equal(logged[1].payload.httpStatus, 429);
  } finally {
    logger.error = origError;
  }
});

test("fetchGroupJson classifies JSON syntax errors distinctly from transport and HTTP errors", async () => {
  const logged: Array<Record<string, unknown>> = [];
  const origError = logger.error.bind(logger);
  (logger as unknown as { error: (obj: Record<string, unknown>) => void }).error = (obj) => {
    logged.push(obj);
  };

  try {
    const html200Fetch: typeof fetch = async () =>
      new Response("<html><body>Maintenance</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });

    const jsonRes = await fetchGroupJson("visual", 5000, html200Fetch);
    assert.equal(jsonRes.ok, false);
    assert.ok(jsonRes.error?.startsWith("JSON parse error:"));
    assert.equal(logged.length, 1);
    assert.equal(logged[0].failureKind, "json_parse_error");
    assert.equal(logged[0].format, "JSON");
    assert.equal(logged[0].feedKey, "celestrak_visual");
    assert.equal(logged[0].httpStatus, 200);
  } finally {
    logger.error = origError;
  }
});

test("fetchAllCatalogs preserves 3LE fallback when JSON fails with nested transport cause", async () => {
  const logged: Array<Record<string, unknown>> = [];
  const origError = logger.error.bind(logger);
  (logger as unknown as { error: (obj: Record<string, unknown>) => void }).error = (obj) => {
    logged.push(obj);
  };

  try {
    const mixedFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("GROUP=stations") && url.includes("FORMAT=json")) {
        const cause = Object.assign(new Error("Connect Timeout Error"), {
          name: "ConnectTimeoutError",
          code: "UND_ERR_CONNECT_TIMEOUT",
        });
        throw new TypeError("fetch failed", { cause });
      }
      if (url.includes("GROUP=stations") && url.includes("FORMAT=3le")) {
        return new Response(SAMPLE_3LE, { status: 200 });
      }
      return new Response("Unavailable", { status: 503 });
    };

    const catalog = await fetchAllCatalogs(mixedFetch, new Date("2026-12-11T12:00:00Z"));
    const stationsReport = catalog.feedReports.find((r) => r.feedKey === "celestrak_stations");
    assert.ok(stationsReport);
    assert.equal(stationsReport.status, "connected");
    assert.equal(stationsReport.recordCount, 1);
    assert.equal(
      stationsReport.errorMessage,
      "fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error)",
    );
    assert.equal(catalog.satellites.length, 1);
    assert.equal(catalog.satellites[0].noradId, 25544);

    const transportLog = logged.find(
      (entry) => entry.feedKey === "celestrak_stations" && entry.format === "JSON",
    );
    assert.ok(transportLog);
    assert.equal(transportLog.errorName, "TypeError");
    assert.equal(transportLog.causeCode, "UND_ERR_CONNECT_TIMEOUT");
    assert.equal(transportLog.causeMessage, "Connect Timeout Error");
    assert.equal(
      transportLog.url,
      "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json",
    );
  } finally {
    logger.error = origError;
  }
});

test("fetchAllCatalogs reports concise cause details when both JSON and 3LE fail on all feeds", async () => {
  const failingTransportFetch: typeof fetch = async () => {
    const cause = Object.assign(new Error("read ECONNRESET"), {
      name: "Error",
      code: "ECONNRESET",
      errno: -104,
      syscall: "read",
      address: "104.168.149.178",
    });
    throw new TypeError("fetch failed", { cause });
  };

  const catalog = await fetchAllCatalogs(failingTransportFetch, new Date("2026-12-11T12:00:00Z"));
  assert.equal(catalog.satellites.length, 0);
  assert.equal(catalog.debris.length, 0);
  assert.equal(catalog.feedReports.length, 8);
  assert.ok(catalog.feedReports.every((r) => r.status === "unavailable"));
  assert.ok(catalog.feedReports.every((r) => r.lastSuccessAt === null));
  assert.ok(
    catalog.feedReports.every(
      (r) =>
        r.errorMessage ===
        "fetch failed (ECONNRESET: read ECONNRESET); fetch failed (ECONNRESET: read ECONNRESET)",
    ),
  );
});
