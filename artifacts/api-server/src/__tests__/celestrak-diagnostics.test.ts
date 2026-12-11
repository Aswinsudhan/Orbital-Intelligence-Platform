import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCelestrakFeedUrl,
  extractFetchErrorDiagnostics,
  fetchAllCatalogs,
  fetchGroup3le,
  fetchGroupJson,
  resolveCelestrakFeed,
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

test("fetchGroupJson detects HTTP 200 provider error text, HTML pages, and malformed JSON distinctly", async () => {
  const logged: Array<Record<string, unknown>> = [];
  const origError = logger.error.bind(logger);
  (logger as unknown as { error: (obj: Record<string, unknown>) => void }).error = (obj) => {
    logged.push(obj);
  };

  try {
    const providerErrFetch: typeof fetch = async () =>
      new Response('Invalid query: "GROUP=1999-025&FORMAT=json" (GROUP=1999-025 not found)', {
        status: 200,
        headers: { "content-type": "text/plain" },
      });

    const providerRes = await fetchGroupJson("1999-025", 5000, providerErrFetch);
    assert.equal(providerRes.ok, false);
    assert.ok(providerRes.error?.startsWith("Provider error in HTTP 200 response:"));

    const noGpFetch: typeof fetch = async () =>
      new Response("No GP data found", { status: 200, headers: { "content-type": "text/plain" } });
    const threeProviderRes = await fetchGroup3le("last-30-days", 5000, noGpFetch);
    assert.equal(threeProviderRes.ok, false);
    assert.ok(threeProviderRes.error?.startsWith("Provider error in HTTP 200 response:"));

    const html200Fetch: typeof fetch = async () =>
      new Response("<html><body>Maintenance</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    const htmlRes = await fetchGroupJson("visual", 5000, html200Fetch);
    assert.equal(htmlRes.ok, false);
    assert.ok(htmlRes.error?.startsWith("Provider HTML error in HTTP 200 response:"));

    const badJsonFetch: typeof fetch = async () =>
      new Response('[{"OBJECT_NAME": "BROKEN"', {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const badJsonRes = await fetchGroupJson("visual", 5000, badJsonFetch);
    assert.equal(badJsonRes.ok, false);
    assert.ok(badJsonRes.error?.startsWith("JSON parse error:"));

    assert.equal(logged.length, 4);
    assert.equal(logged[0].failureKind, "provider_error");
    assert.equal(logged[1].failureKind, "provider_error");
    assert.equal(logged[2].failureKind, "provider_error");
    assert.equal(logged[3].failureKind, "json_parse_error");
  } finally {
    logger.error = origError;
  }
});

test("fetchAllCatalogs requests single OMM JSON format per feed using INTDES=1999-025 and never duplicates 3LE", async () => {
  const logged: Array<Record<string, unknown>> = [];
  const origError = logger.error.bind(logger);
  (logger as unknown as { error: (obj: Record<string, unknown>) => void }).error = (obj) => {
    logged.push(obj);
  };

  const requestedUrls: string[] = [];

  try {
    const sampleStationsJson = [
      {
        OBJECT_NAME: "ISS (ZARYA)",
        OBJECT_ID: "1998-067A",
        NORAD_CAT_ID: 25544,
        OBJECT_TYPE: "PAYLOAD",
        EPOCH: "2026-12-10T12:00:00.000000",
        MEAN_MOTION: 15.5,
        ECCENTRICITY: 0.0005,
        INCLINATION: 51.64,
        RA_OF_ASC_NODE: 120.5,
        ARG_OF_PERICENTER: 80.2,
        MEAN_ANOMALY: 240.1,
        EPHEMERIS_TYPE: 0,
        CLASSIFICATION_TYPE: "U",
        ELEMENT_SET_NO: 999,
        REV_AT_EPOCH: 45000,
        BSTAR: 0.00012,
        MEAN_MOTION_DOT: 0.00004,
        MEAN_MOTION_DDOT: 0,
      },
    ];

    const mixedFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("GROUP=stations") && url.includes("FORMAT=json")) {
        return new Response(JSON.stringify(sampleStationsJson), { status: 200 });
      }
      if (url.includes("INTDES=1999-025") && url.includes("FORMAT=json")) {
        return new Response("Invalid query: temporary provider error", { status: 200 });
      }
      const cause = Object.assign(new Error("Connect Timeout Error"), {
        name: "ConnectTimeoutError",
        code: "UND_ERR_CONNECT_TIMEOUT",
      });
      throw new TypeError("fetch failed", { cause });
    };

    const catalog = await fetchAllCatalogs(mixedFetch, new Date("2026-12-11T12:00:00Z"));
    assert.equal(requestedUrls.length, 8, "Exactly 8 single-format requests must be issued");
    assert.equal(
      requestedUrls.some((u) => u.includes("FORMAT=3le")),
      false,
      "3LE format must not be requested alongside JSON",
    );
    assert.ok(
      requestedUrls.some((u) => u.includes("INTDES=1999-025&FORMAT=json")),
      "1999-025 must use INTDES query param",
    );
    assert.equal(
      requestedUrls.some((u) => u.includes("GROUP=1999-025")),
      false,
      "GROUP=1999-025 must never be requested",
    );

    const stationsReport = catalog.feedReports.find((r) => r.feedKey === "celestrak_stations");
    assert.ok(stationsReport);
    assert.equal(stationsReport.status, "connected");
    assert.equal(stationsReport.recordCount, 1);
    assert.equal(catalog.satellites.length, 1);
    assert.equal(catalog.satellites[0].noradId, 25544);

    const fy1cReport = catalog.feedReports.find((r) => r.feedKey === "celestrak_1999_025");
    assert.ok(fy1cReport);
    assert.equal(fy1cReport.status, "unavailable");
    assert.equal(fy1cReport.recordCount, 0);
    assert.ok(fy1cReport.errorMessage?.includes("Provider error in HTTP 200 response"));

    const visualReport = catalog.feedReports.find((r) => r.feedKey === "celestrak_visual");
    assert.ok(visualReport);
    assert.equal(visualReport.status, "unavailable");
    assert.equal(
      visualReport.errorMessage,
      "fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error)",
    );

    const transportLog = logged.find(
      (entry) => entry.feedKey === "celestrak_visual" && entry.format === "JSON",
    );
    assert.ok(transportLog);
    assert.equal(transportLog.errorName, "TypeError");
    assert.equal(transportLog.causeCode, "UND_ERR_CONNECT_TIMEOUT");
  } finally {
    logger.error = origError;
  }
});

test("fetchAllCatalogs reports concise cause details when all single-format JSON feeds fail", async () => {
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
    catalog.feedReports.every((r) => r.errorMessage === "fetch failed (ECONNRESET: read ECONNRESET)"),
  );
});

test("resolveCelestrakFeed, buildCelestrakFeedUrl, and fetchers reject unsupported or invalid feed identifiers", async () => {
  assert.equal(
    buildCelestrakFeedUrl("1999-025", "json"),
    "https://celestrak.org/NORAD/elements/gp.php?INTDES=1999-025&FORMAT=json",
  );
  assert.equal(
    buildCelestrakFeedUrl("last-30-days", "json"),
    "https://celestrak.org/NORAD/elements/gp.php?GROUP=last-30-days&FORMAT=json",
  );
  assert.equal(resolveCelestrakFeed("nonexistent-group"), null);
  assert.equal(buildCelestrakFeedUrl("../etc/passwd", "json"), null);

  let fetchCalled = false;
  const guardedFetch: typeof fetch = async () => {
    fetchCalled = true;
    return new Response("[]", { status: 200 });
  };

  const invalidJson = await fetchGroupJson("unsupported-feed", 5000, guardedFetch);
  assert.equal(invalidJson.ok, false);
  assert.match(invalidJson.error ?? "", /Unsupported or invalid CelesTrak feed identifier/);

  const invalid3le = await fetchGroup3le("", 5000, guardedFetch);
  assert.equal(invalid3le.ok, false);
  assert.match(invalid3le.error ?? "", /Unsupported or invalid CelesTrak feed identifier/);

  assert.equal(fetchCalled, false, "Unsupported feed identifiers must be rejected before calling fetch");
});
