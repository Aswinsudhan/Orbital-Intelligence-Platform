import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createProbeApp, runDnsCheck, runHttpsFetchCheck, runTcpCheckSingle } from "./server.js";

function listenTemp(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeTemp(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("Authentication rejects missing config (503), missing token (401), and invalid token (401) without consuming lock", async () => {
  const unconfigured = createProbeApp({ getProbeToken: () => "" });
  const uUrl = await listenTemp(unconfigured);
  try {
    const res503 = await fetch(`${uUrl}/probe`);
    assert.equal(res503.status, 503);
  } finally {
    await closeTemp(unconfigured);
  }

  let logs = [];
  const secretToken = "probe-secret-unit-test-token-98765";
  const app = createProbeApp({
    getProbeToken: () => secretToken,
    lookupFn: async () => [{ address: "104.168.149.178", family: 4 }],
    connectFn: () => {
      const sock = new EventEmitter();
      sock.setTimeout = () => {};
      sock.destroy = () => {};
      queueMicrotask(() => sock.emit("connect"));
      return sock;
    },
    fetchFn: async () => new Response('[{"OBJECT_NAME":"ISS (ZARYA)"}]', {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
    logFn: (line) => logs.push(line),
  });

  const baseUrl = await listenTemp(app);
  try {
    const healthBefore = await fetch(`${baseUrl}/health`);
    assert.equal(healthBefore.status, 200);
    assert.deepStrictEqual(await healthBefore.json(), { status: "ok", probeExecuted: false });

    const missingAuth = await fetch(`${baseUrl}/probe`);
    assert.equal(missingAuth.status, 401);

    const wrongAuth = await fetch(`${baseUrl}/probe`, {
      headers: { "X-Probe-Token": "wrong-token" },
    });
    assert.equal(wrongAuth.status, 401);
    assert.equal(logs.length, 0);

    // Valid call still works after 401s and enforces single-run lock afterward
    const valid = await fetch(`${baseUrl}/probe?host=evil.example.com&url=http://127.0.0.1`, {
      headers: { "X-Probe-Token": secretToken },
    });
    assert.equal(valid.status, 200);
    const body = await valid.json();

    assert.equal(body.runtime.nodeVersion, process.version);
    assert.equal(body.dns.ok, true);
    assert.equal(body.dns.hostname, "celestrak.org");
    assert.equal(body.tcp.length, 1);
    assert.equal(body.tcp[0].ok, true);
    assert.equal(body.tcp[0].address, "104.168.149.178");
    assert.equal(body.https.ok, true);
    assert.equal(body.https.status, 200);
    assert.equal(body.https.bytesRead, 31);
    assert.equal(body.https.url, "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json");

    // Verify no secret token, env vars, or dataset payload leaked to logs
    assert.equal(logs.length, 1);
    assert.equal(logs[0].includes(secretToken), false);
    assert.equal(logs[0].includes("ISS (ZARYA)"), false);
    assert.equal(logs[0].includes("DATABASE_URL"), false);

    // Second authorized call MUST be rejected with HTTP 409
    const second = await fetch(`${baseUrl}/probe`, {
      headers: { "X-Probe-Token": secretToken },
    });
    assert.equal(second.status, 409);

    const healthAfter = await fetch(`${baseUrl}/health`);
    assert.deepStrictEqual(await healthAfter.json(), { status: "ok", probeExecuted: true });
  } finally {
    await closeTemp(app);
  }
});

test("Timeout and error reporting capture DNS timeout, TCP timeout/error, and Undici fetch cause cleanly", async () => {
  // DNS timeout
  const dnsTimeout = await runDnsCheck(
    () => new Promise(() => {}),
    25,
  );
  assert.equal(dnsTimeout.ok, false);
  assert.equal(dnsTimeout.errorCode, "DNS_TIMEOUT");

  // TCP connect timeout
  let destroyed = false;
  const tcpTimeout = await runTcpCheckSingle(
    "104.168.149.178",
    () => {
      const sock = new EventEmitter();
      sock.setTimeout = () => {};
      sock.destroy = () => {
        destroyed = true;
      };
      return sock;
    },
    25,
  );
  assert.equal(tcpTimeout.ok, false);
  assert.equal(tcpTimeout.errorCode, "TCP_CONNECT_TIMEOUT");
  assert.equal(destroyed, true);

  // TCP error
  const tcpErr = await runTcpCheckSingle(
    "104.168.149.178",
    () => {
      const sock = new EventEmitter();
      sock.setTimeout = () => {};
      sock.destroy = () => {};
      queueMicrotask(() => {
        const e = Object.assign(new Error("connect ECONNREFUSED 104.168.149.178:443"), {
          code: "ECONNREFUSED",
        });
        sock.emit("error", e);
      });
      return sock;
    },
    500,
  );
  assert.equal(tcpErr.ok, false);
  assert.equal(tcpErr.errorCode, "ECONNREFUSED");

  // HTTPS fetch nested Undici cause
  const httpsErr = await runHttpsFetchCheck(async () => {
    const cause = Object.assign(new Error("Connect Timeout Error"), {
      name: "ConnectTimeoutError",
      code: "UND_ERR_CONNECT_TIMEOUT",
    });
    throw new TypeError("fetch failed", { cause });
  }, 500);
  assert.equal(httpsErr.ok, false);
  assert.equal(httpsErr.status, null);
  assert.equal(httpsErr.errorName, "TypeError");
  assert.equal(httpsErr.errorMessage, "fetch failed");
  assert.equal(httpsErr.causeName, "ConnectTimeoutError");
  assert.equal(httpsErr.causeCode, "UND_ERR_CONNECT_TIMEOUT");
});
