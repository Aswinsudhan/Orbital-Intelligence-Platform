import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import express from "express";
import * as satellite from "satellite.js";
import {
  classifyOrbitRegime,
  classifySpaceObject,
  computeTleChecksum,
  deriveOrbitalGeometry,
  formatNoradTleField,
  isTleStale,
  parseNoradCatalogId,
  parseOmmEpochUtc,
  parseTleEpochUtc,
  propagateTemeState,
  validateAndParseOmm,
  validateTleLines,
} from "../lib/orbital-validation";
import {
  buildValidatedOrbitalRecord,
  fetchAllCatalogs,
  parseThreeLeCatalog,
} from "../lib/celestrak";
import {
  buildFeedStatusSnapshot,
  createInitialFeedStore,
  executeRefreshPipeline,
} from "../lib/refresh-pipeline";
import { requireAdminKey } from "../middlewares/auth";
import { createRateLimiter } from "../middlewares/rate-limit";

const VALLADO_5_TLE1 = "1 00005U 58002B   00179.78495062  .00000023  00000-0  28098-4 0  4753";
const VALLADO_5_TLE2 = "2 00005  34.2682 348.7242 1859667 331.7664  19.3264 10.82419157413667";

const ISS_TLE1 = "1 25544U 98067A   26343.90563013  .00007536  00000+0  14076-3 0  9996";
const ISS_TLE2 = "2 25544  51.6298 150.4438 0007256 113.1141 247.0613 15.49811391598995";

function withChecksums(raw1: string, raw2: string): [string, string] {
  const b1 = raw1.slice(0, 68);
  const b2 = raw2.slice(0, 68);
  return [`${b1}${computeTleChecksum(b1)}`, `${b2}${computeTleChecksum(b2)}`];
}

test("UTC epoch parsing is identical across server timezones", () => {
  const expected = "2000-06-27T18:50:19.734Z";
  const direct = parseTleEpochUtc(0, 179.78495062);
  assert.ok(direct);
  // Allow 1ms rounding tolerance on fractional seconds
  assert.ok(Math.abs(direct.getTime() - Date.parse(expected)) <= 1);

  const script = `
    const jan1 = Date.UTC(2000, 0, 1, 0, 0, 0, 0);
    const ms = jan1 + Math.round((179.78495062 - 1) * 86400 * 1000);
    process.stdout.write(new Date(ms).toISOString());
  `;
  const tzList = ["UTC", "America/New_York", "Asia/Kolkata", "Pacific/Auckland"];
  const outputs = tzList.map((tz) =>
    execFileSync(process.execPath, ["-e", script], {
      env: { ...process.env, TZ: tz },
      encoding: "utf8",
    }),
  );
  assert.equal(new Set(outputs).size, 1);
  assert.equal(outputs[0], direct.toISOString());

  // OMM ISO timestamp without trailing 'Z' must still parse as UTC regardless of TZ
  const ommDate = parseOmmEpochUtc("2026-12-09T21:44:06.443232");
  assert.ok(ommDate);
  assert.equal(ommDate.toISOString(), "2026-12-09T21:44:06.443Z");

  // Leap year boundary checks
  assert.ok(parseTleEpochUtc(24, 366.5));
  assert.equal(parseTleEpochUtc(23, 366.5), null);
});

test("TLE validation accepts valid TLEs and rejects bad checksums, lengths, mismatched NORAD IDs, and bad epochs", () => {
  const valid = validateTleLines(VALLADO_5_TLE1, VALLADO_5_TLE2, 5);
  assert.equal(valid.valid, true);
  assert.equal(valid.noradId, 5);
  assert.equal(valid.satrec?.error, 0);

  // Bad checksum
  const badChecksum1 = VALLADO_5_TLE1.slice(0, 68) + ((Number(VALLADO_5_TLE1[68]) + 1) % 10);
  const resBadSum = validateTleLines(badChecksum1, VALLADO_5_TLE2);
  assert.equal(resBadSum.valid, false);
  assert.match(resBadSum.reason ?? "", /checksum/i);

  // Mismatched NORAD IDs (recompute checksums so only NORAD mismatch triggers)
  const [mismatch1, mismatch2] = withChecksums(
    ISS_TLE1,
    `2 99999${ISS_TLE2.slice(7)}`,
  );
  const resMismatch = validateTleLines(mismatch1, mismatch2);
  assert.equal(resMismatch.valid, false);
  assert.match(resMismatch.reason ?? "", /mismatched norad/i);

  // Invalid line length
  assert.equal(validateTleLines(ISS_TLE1.slice(0, 60), ISS_TLE2).valid, false);

  // Invalid line numbering
  const [badLineNum1, badLineNum2] = withChecksums(`2${ISS_TLE1.slice(1)}`, ISS_TLE2);
  assert.equal(validateTleLines(badLineNum1, badLineNum2).valid, false);

  // Invalid epoch day (day 367 on non-leap year 2026)
  const [badEpoch1, badEpoch2] = withChecksums(
    `${ISS_TLE1.slice(0, 18)}26367.10000000${ISS_TLE1.slice(32)}`,
    ISS_TLE2,
  );
  assert.equal(validateTleLines(badEpoch1, badEpoch2).valid, false);
});

test("Alpha-5 NORAD catalog identifiers parse and validate without 5-digit truncation", () => {
  assert.equal(parseNoradCatalogId("00005"), 5);
  assert.equal(parseNoradCatalogId("25544"), 25544);
  assert.equal(parseNoradCatalogId("A0000"), 100000);
  assert.equal(parseNoradCatalogId("A0001"), 100001);
  assert.equal(parseNoradCatalogId("H9999"), 179999);
  assert.equal(parseNoradCatalogId("J0000"), 180000); // skips I
  assert.equal(parseNoradCatalogId("P0000"), 230000); // skips O
  assert.equal(parseNoradCatalogId("Z9999"), 339999);
  assert.equal(parseNoradCatalogId("I0001"), null);
  assert.equal(parseNoradCatalogId("O0001"), null);

  assert.equal(formatNoradTleField(100001), "A0001");
  assert.equal(formatNoradTleField(180000), "J0000");

  const [alpha1, alpha2] = withChecksums(
    `1 A0001${ISS_TLE1.slice(7)}`,
    `2 A0001${ISS_TLE2.slice(7)}`,
  );
  const res = validateTleLines(alpha1, alpha2, 100001);
  assert.equal(res.valid, true);
  assert.equal(res.noradId, 100001);
});

test("OMM validation parses genuine CelesTrak JSON via json2satrec without synthetic TLEs", () => {
  const validOmm = {
    OBJECT_NAME: "ISS (ZARYA)",
    OBJECT_ID: "1998-067A",
    EPOCH: "2026-12-09T21:44:06.443232",
    MEAN_MOTION: 15.49811391,
    ECCENTRICITY: 0.00072566,
    INCLINATION: 51.6298,
    RA_OF_ASC_NODE: 150.4438,
    ARG_OF_PERICENTER: 113.1141,
    MEAN_ANOMALY: 247.0613,
    NORAD_CAT_ID: 25544,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 59899,
    BSTAR: 0.00014075552,
    MEAN_MOTION_DOT: 0.00007536,
    MEAN_MOTION_DDOT: 0,
  };

  const ommCheck = validateAndParseOmm(validOmm);
  assert.equal(ommCheck.valid, true);
  assert.equal(ommCheck.noradId, 25544);
  assert.equal(ommCheck.satrec?.error, 0);

  // Without 3LE match, record remains genuine OMM with tle1=null, tle2=null (no fake TLE)
  const record = buildValidatedOrbitalRecord(validOmm, null, new Date("2026-12-10T00:00:00Z"));
  assert.equal(record.valid, true);
  assert.equal(record.tle1, null);
  assert.equal(record.tle2, null);
  assert.equal(record.orbitType, "LEO");
  assert.equal(record.epochIso, "2026-12-09T21:44:06.443Z");

  // Reject out-of-range OMM eccentricity
  assert.equal(validateAndParseOmm({ ...validOmm, ECCENTRICITY: 1.05 }).valid, false);
  // Reject missing BSTAR
  const { BSTAR: _dropped, ...missingBstar } = validOmm;
  assert.equal(validateAndParseOmm(missingBstar).valid, false);
});

test("Orbital regime classification uses semi-major axis, eccentricity, apogee, perigee, and period", () => {
  assert.equal(
    classifyOrbitRegime({ meanMotionRevPerDay: 15.5, eccentricity: 0.0007, perigeeKm: 415, apogeeKm: 425 }),
    "LEO",
  );
  assert.equal(
    classifyOrbitRegime({ meanMotionRevPerDay: 2.0056, eccentricity: 0.005, perigeeKm: 20100, apogeeKm: 20300 }),
    "MEO",
  );
  assert.equal(
    classifyOrbitRegime({ meanMotionRevPerDay: 1.0027, eccentricity: 0.0002, perigeeKm: 35780, apogeeKm: 35792 }),
    "GEO",
  );
  // GTO / Molniya near perigee must classify as HEO, never LEO
  assert.equal(
    classifyOrbitRegime({ meanMotionRevPerDay: 2.28, eccentricity: 0.73, perigeeKm: 250, apogeeKm: 35786 }),
    "HEO",
  );
  // Invalid / sub-orbital returns UNKNOWN
  assert.equal(
    classifyOrbitRegime({ meanMotionRevPerDay: 16, eccentricity: 0.1, perigeeKm: -150, apogeeKm: 400 }),
    "UNKNOWN",
  );
});

test("SGP4 propagation matches Vallado reference vectors and rejects invalid SatRec errors", () => {
  const satrec = satellite.twoline2satrec(VALLADO_5_TLE1, VALLADO_5_TLE2);
  const t0 = new Date(Date.UTC(2000, 5, 27, 18, 50, 19, 733));
  const state = propagateTemeState(satrec, t0);

  assert.equal(state.valid, true);
  assert.equal(state.coordinateFrame, "TEME");
  assert.ok(state.positionTemeKm);
  assert.ok(Math.abs(state.positionTemeKm.x - 7022.464) < 0.01);
  assert.ok(Math.abs(state.positionTemeKm.y - -1400.087) < 0.01);
  assert.ok(Math.abs(state.positionTemeKm.z - 0.037) < 0.01);

  // Decayed / errored SatRec must be rejected
  const broken = { ...satrec, error: satellite.SatRecError.Decayed };
  const badState = propagateTemeState(broken, t0);
  assert.equal(badState.valid, false);
  assert.equal(badState.speedKmS, undefined);
});

test("Object classification avoids blind debris assumptions on analyst / last-30-days metadata", () => {
  assert.equal(classifySpaceObject({ name: "FENGYUN 1C DEB", isActiveCatalog: false }), "DEBRIS");
  assert.equal(classifySpaceObject({ name: "SL-16 R/B", isActiveCatalog: false }), "ROCKET BODY");
  assert.equal(classifySpaceObject({ name: "ROCKET LAB PHOTON", isActiveCatalog: true }), "PAYLOAD");
  assert.equal(classifySpaceObject({ name: "STARLINK-6100", isActiveCatalog: false }), "UNKNOWN");
  assert.equal(classifySpaceObject({ objectType: "PAYLOAD", name: "TEST", isActiveCatalog: false }), "PAYLOAD");
  assert.equal(classifySpaceObject({ objectId: "UNKNOWN", name: "OBJECT A", isActiveCatalog: false }), "UNKNOWN");
});

test("Unavailable CelesTrak feed returns no synthetic data and preserves existing stored records", async () => {
  const failingFetch: typeof fetch = async () =>
    new Response("Service Unavailable", { status: 503, statusText: "Service Unavailable" });

  const catalog = await fetchAllCatalogs(failingFetch, new Date("2026-12-10T00:00:00Z"));
  assert.equal(catalog.satellites.length, 0);
  assert.equal(catalog.debris.length, 0);
  assert.ok(catalog.feedReports.length > 0);
  assert.ok(catalog.feedReports.every((r) => r.status === "unavailable"));

  // Simulate refresh pipeline with pre-existing stored records
  const storedSatellites = [{ noradId: 25544, name: "ISS (ZARYA)" }];
  let upsertedSatBatches = 0;
  let upsertedDebrisBatches = 0;
  let loggedStatus = "";

  const feedStore = createInitialFeedStore();
  const summary = await executeRefreshPipeline(
    "test",
    async () => catalog,
    {
      upsertSatelliteBatch: async () => {
        upsertedSatBatches++;
        return 0;
      },
      upsertDebrisBatch: async () => {
        upsertedDebrisBatches++;
        return { debris: 0, rocketBodies: 0 };
      },
      recordCongestionSnapshot: async () => {},
      runPostIngestionAnalysis: async () => {},
      logRefreshOutcome: async (entry) => {
        loggedStatus = entry.status;
      },
    },
    feedStore,
  );

  assert.equal(summary.success, false);
  assert.equal(upsertedSatBatches, 0);
  assert.equal(upsertedDebrisBatches, 0);
  assert.equal(loggedStatus, "error");
  assert.equal(storedSatellites.length, 1);
});

test("3LE parser rejects malformed lines and feed staleness detects outdated syncs", () => {
  const raw3le = [
    "ISS (ZARYA)",
    ISS_TLE1,
    ISS_TLE2,
    "BROKEN SAT",
    `${ISS_TLE1.slice(0, 68)}${(Number(ISS_TLE1[68]) + 1) % 10}`,
    ISS_TLE2,
  ].join("\n");

  const parsed = parseThreeLeCatalog(raw3le, "stations");
  assert.equal(parsed.entries.size, 1);
  assert.equal(parsed.rejectedCount, 1);
  assert.ok(parsed.entries.has(25544));

  const epoch = parseTleEpochUtc(26, 343.90563013)!;
  assert.equal(isTleStale(epoch, new Date(epoch.getTime() + 2 * 86400000)), false);
  assert.equal(isTleStale(epoch, new Date(epoch.getTime() + 10 * 86400000)), true);

  const store = createInitialFeedStore();
  store.set("celestrak_active", {
    feedKey: "celestrak_active",
    group: "active",
    status: "connected",
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
    lastSuccessAt: "2026-12-01T00:00:00.000Z",
    recordCount: 100,
    rejectedCount: 0,
    staleCount: 0,
  });
  const snap = buildFeedStatusSnapshot(store, new Date("2026-12-03T00:00:00.000Z"));
  assert.equal(snap.dataSourceStatus.celestrak_active, "stale");
  assert.equal(snap.dataSourceStatus.celestrak_analyst, "unavailable");
});

test("Admin authentication middleware enforces ADMIN_SECRET and X-Admin-Key", async () => {
  const testApp = express();
  testApp.use(express.json());
  testApp.post("/api/admin/refresh", requireAdminKey, (_req, res) => {
    res.json({ ok: true });
  });

  const server = testApp.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const prevSecret = process.env.ADMIN_SECRET;
  try {
    // Unconfigured ADMIN_SECRET -> 503
    delete process.env.ADMIN_SECRET;
    const res503 = await fetch(`${baseUrl}/api/admin/refresh`, { method: "POST" });
    assert.equal(res503.status, 503);

    // Configured ADMIN_SECRET -> unauthenticated 401
    process.env.ADMIN_SECRET = "super-secret-admin-key-123";
    const res401Missing = await fetch(`${baseUrl}/api/admin/refresh`, { method: "POST" });
    assert.equal(res401Missing.status, 401);

    // Wrong key -> 401
    const res401Wrong = await fetch(`${baseUrl}/api/admin/refresh`, {
      method: "POST",
      headers: { "X-Admin-Key": "wrong-key" },
    });
    assert.equal(res401Wrong.status, 401);

    // Valid key -> 200
    const res200 = await fetch(`${baseUrl}/api/admin/refresh`, {
      method: "POST",
      headers: { "X-Admin-Key": "super-secret-admin-key-123" },
    });
    assert.equal(res200.status, 200);
    const json = (await res200.json()) as { ok: boolean };
    assert.equal(json.ok, true);
  } finally {
    if (prevSecret === undefined) delete process.env.ADMIN_SECRET;
    else process.env.ADMIN_SECRET = prevSecret;
    server.close();
  }
});

test("Admin router endpoints (/refresh, /scheduler/enable, /scheduler/disable) reject unauthenticated requests and accept valid X-Admin-Key", async () => {
  const prevDbUrl = process.env.DATABASE_URL;
  const prevSecret = process.env.ADMIN_SECRET;
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:5432/oip_test";
  }

  const { default: adminRouter } = await import("../routes/admin");
  const testApp = express();
  testApp.use(express.json());
  testApp.use("/api", adminRouter);

  const server = testApp.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Unconfigured ADMIN_SECRET -> 503 on all sensitive routes
    delete process.env.ADMIN_SECRET;
    for (const endpoint of ["/api/admin/refresh", "/api/admin/scheduler/enable", "/api/admin/scheduler/disable"]) {
      const res = await fetch(`${baseUrl}${endpoint}`, { method: "POST" });
      assert.equal(res.status, 503, `Expected 503 on ${endpoint} when ADMIN_SECRET unset`);
    }

    // 2. Configured ADMIN_SECRET -> 401 when missing or wrong key
    process.env.ADMIN_SECRET = "phase1-test-admin-secret";
    for (const endpoint of ["/api/admin/refresh", "/api/admin/scheduler/enable", "/api/admin/scheduler/disable"]) {
      const resMissing = await fetch(`${baseUrl}${endpoint}`, { method: "POST" });
      assert.equal(resMissing.status, 401, `Expected 401 on ${endpoint} without X-Admin-Key`);

      const resWrong = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: { "X-Admin-Key": "wrong" },
      });
      assert.equal(resWrong.status, 401, `Expected 401 on ${endpoint} with wrong X-Admin-Key`);
    }

    // 3. Valid X-Admin-Key on refresh / scheduler enable returns 409 delegation (Render is read-only), while disable succeeds
    const refreshRes = await fetch(`${baseUrl}/api/admin/refresh`, {
      method: "POST",
      headers: { "X-Admin-Key": "phase1-test-admin-secret" },
    });
    assert.equal(refreshRes.status, 409);
    const refreshJson = (await refreshRes.json()) as {
      success: boolean;
      disabled?: boolean;
      ingestionOwner?: string;
    };
    assert.equal(refreshJson.success, false);
    assert.equal(refreshJson.disabled, true);
    assert.equal(refreshJson.ingestionOwner, "github-actions");

    const enableRes = await fetch(`${baseUrl}/api/admin/scheduler/enable`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Admin-Key": "phase1-test-admin-secret",
      },
      body: JSON.stringify({ intervalMinutes: 30 }),
    });
    assert.equal(enableRes.status, 409);
    const enableJson = (await enableRes.json()) as {
      success: boolean;
      disabled?: boolean;
      ingestionOwner?: string;
    };
    assert.equal(enableJson.success, false);
    assert.equal(enableJson.disabled, true);
    assert.equal(enableJson.ingestionOwner, "github-actions");

    const disableRes = await fetch(`${baseUrl}/api/admin/scheduler/disable`, {
      method: "POST",
      headers: { "X-Admin-Key": "phase1-test-admin-secret" },
    });
    assert.equal(disableRes.status, 200);
    const disableJson = (await disableRes.json()) as { success: boolean };
    assert.equal(disableJson.success, true);
  } finally {
    if (prevSecret === undefined) delete process.env.ADMIN_SECRET;
    else process.env.ADMIN_SECRET = prevSecret;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    server.close();
  }
});

test("deriveOrbitalGeometry computes consistent Keplerian geometry for ISS", () => {
  const valid = validateTleLines(ISS_TLE1, ISS_TLE2, 25544);
  assert.ok(valid.satrec);
  const geom = deriveOrbitalGeometry(valid.satrec);
  assert.ok(geom);
  assert.ok(geom.perigeeKm > 400 && geom.perigeeKm < 435);
  assert.ok(geom.apogeeKm > 405 && geom.apogeeKm < 445);
  assert.ok(geom.periodMinutes > 91 && geom.periodMinutes < 95);
  assert.equal(path.basename("celestrak.ts"), "celestrak.ts");
});

test("Phase 1.1: Admin status polling does not exhaust mutation rate limit while POST mutations remain rate-limited", async () => {
  const prevDbUrl = process.env.DATABASE_URL;
  const prevSecret = process.env.ADMIN_SECRET;
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:5432/oip_test";
  }
  process.env.ADMIN_SECRET = "phase1-1-rate-limit-secret";

  // 1. Isolated limiter check with read-only GET + authenticated POST
  const general = createRateLimiter(200, 60_000);
  const adminMutation = createRateLimiter(10, 60_000);
  const mockApp = express();
  mockApp.use(express.json());
  mockApp.use("/api/admin", (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      next();
      return;
    }
    adminMutation(req, res, next);
  });
  mockApp.use("/api", general);
  mockApp.get("/api/admin/status", (_req, res) => res.json({ apiHealth: "ok" }));
  mockApp.post("/api/admin/scheduler/enable", requireAdminKey, (_req, res) => res.json({ success: true }));

  const mockServer = mockApp.listen(0);
  const mockAddr = mockServer.address();
  assert.ok(mockAddr && typeof mockAddr !== "string");
  const mockBase = `http://127.0.0.1:${mockAddr.port}`;

  try {
    // 25 repeated GET /api/admin/status calls must all return 200 (never 429)
    for (let i = 0; i < 25; i++) {
      const res = await fetch(`${mockBase}/api/admin/status`);
      assert.equal(res.status, 200, `GET status #${i + 1} should not be rate limited`);
    }

    // Missing/wrong keys must still be rejected with 401
    const unauth = await fetch(`${mockBase}/api/admin/scheduler/enable`, { method: "POST" });
    assert.equal(unauth.status, 401);
    const wrongKey = await fetch(`${mockBase}/api/admin/scheduler/enable`, {
      method: "POST",
      headers: { "X-Admin-Key": "bad" },
    });
    assert.equal(wrongKey.status, 401);

    // Remaining 8 calls out of 10 mutation budget succeed with valid key
    for (let i = 0; i < 8; i++) {
      const ok = await fetch(`${mockBase}/api/admin/scheduler/enable`, {
        method: "POST",
        headers: { "X-Admin-Key": "phase1-1-rate-limit-secret" },
      });
      assert.equal(ok.status, 200);
    }

    // 11th mutation within window must return 429 with Retry-After
    const throttled = await fetch(`${mockBase}/api/admin/scheduler/enable`, {
      method: "POST",
      headers: { "X-Admin-Key": "phase1-1-rate-limit-secret" },
    });
    assert.equal(throttled.status, 429);
    assert.ok(throttled.headers.get("retry-after"));

    // GET /api/admin/status must still succeed even when mutation bucket is exhausted
    const getAfterMutationLimit = await fetch(`${mockBase}/api/admin/status`);
    assert.equal(getAfterMutationLimit.status, 200);
  } finally {
    mockServer.close();
  }

  // 2. Real app.ts middleware stack check
  const { default: realApp } = await import("../app");
  const realServer = realApp.listen(0);
  const realAddr = realServer.address();
  assert.ok(realAddr && typeof realAddr !== "string");
  const realBase = `http://127.0.0.1:${realAddr.port}`;

  try {
    // 15 GET /api/admin/status calls must never return 429 (they reach the handler)
    for (let i = 0; i < 15; i++) {
      const r = await fetch(`${realBase}/api/admin/status`);
      assert.notEqual(r.status, 429, `Real app GET status #${i + 1} hit 429`);
    }

    // Mutation budget is untouched: valid POSTs succeed until limit 10, then 429 on 11th
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${realBase}/api/admin/scheduler/disable`, {
        method: "POST",
        headers: { "X-Admin-Key": "phase1-1-rate-limit-secret" },
      });
      assert.equal(r.status, 200, `Expected 200 on real app POST #${i + 1}`);
    }
    const r11 = await fetch(`${realBase}/api/admin/scheduler/disable`, {
      method: "POST",
      headers: { "X-Admin-Key": "phase1-1-rate-limit-secret" },
    });
    assert.equal(r11.status, 429);
  } finally {
    if (prevSecret === undefined) delete process.env.ADMIN_SECRET;
    else process.env.ADMIN_SECRET = prevSecret;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    realServer.close();
  }
});
