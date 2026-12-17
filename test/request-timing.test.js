const assert = require("node:assert/strict");
const { once } = require("node:events");
const { mkdtemp, rm } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const bcrypt = require("bcryptjs");

test("login and board log timing phases without logging query data", async (t) => {
  const logDirectory = await mkdtemp(path.join(os.tmpdir(), "taskboard-timing-test-"));
  process.env.LOG_DIR = logDirectory;
  process.env.LOG_TO_CONSOLE = "false";
  process.env.NODE_ENV = "test";
  process.env.STORAGE_PROVIDER = "local";
  const { config } = require("../src/config/env");
  const logger = require("../src/utils/logger");
  const { pool } = require("../src/config/db");
  const app = require("../src/app");
  const entries = [];
  const password = "test-password-only";
  const user = {
    id: 1, company_id: 1, email: "timing@example.test", first_name: "A",
    last_name: "B", role: "admin", token_version: 0,
    password_hash: await bcrypt.hash(password, 4)
  };
  let acquired = 0;
  let released = 0;
  let firstQuery = 0;

  t.mock.method(logger, "info", (event, fields) => entries.push({ event, ...fields }));
  t.mock.method(logger, "audit", () => {});
  t.mock.method(logger, "warn", () => {});
  t.mock.method(pool, "getConnection", async () => {
    acquired++;
    return {
      execute: async (sql) => {
        assert.match(sql, /FROM auth_login_attempts/);
        firstQuery++;
        return [[]];
      },
      release: () => released++
    };
  });
  t.mock.method(pool, "execute", async (sql) => {
    assert.doesNotMatch(sql, /information_schema|CREATE TABLE|ALTER TABLE|CREATE INDEX|SET company_id = 1/i);
    if (/FROM users\s+WHERE (email|id) =/.test(sql)) return [[{ ...user }]];
    return [[]];
  });

  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(logDirectory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const origin = config.cors.origins[0];
  const preflight = await fetch(base + "/auth/login", { method: "OPTIONS", headers: { Origin: origin } });
  assert.equal(preflight.status, 204);
  assert.equal(acquired, 0);
  const signIn = () => fetch(base + "/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: user.email, password })
  });
  const cold = await signIn();
  assert.equal(cold.status, 200);
  const { token } = await cold.json();
  assert.ok(token);
  const warm = await signIn();
  assert.equal(warm.status, 200);
  await warm.json();
  const names = [
    ["/projects", "projects"], ["/tickets", "tickets"], ["/users/assignable", "users"],
    ["/sprints", "sprints"], ["/teams", "teams"]
  ];
  for (const [route, field] of names) {
    const res = await fetch(base + route + "?filter=do-not-log-in-timing", {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray((await res.json())[field]));
    const event = entries.find(entry => entry.event === "board_request_timing" && entry.requestId === res.headers.get("x-request-id"));
    assert.equal(event.route, "/api" + route);
    assert.equal(event.timingsMs.tenantSchema, undefined);
    assert.ok(event.timingsMs.boardQuery >= 0);
    assert.ok(event.timingsMs.authUserLookup >= 0);
  }
  const coldId = cold.headers.get("x-request-id");
  assert.equal(acquired, 1);
  assert.equal(released, 1);
  assert.equal(firstQuery, 1);
  const first = entries.find(entry => entry.event === "tidb_first_query_timing");
  assert.equal(first.requestId, coldId);
  assert.equal(first.outcome, "ok");
  assert.ok(first.connectionMs >= 0);
  assert.ok(first.queryMs >= 0);
  const timings = entries.filter(entry => entry.event === "board_request_timing");
  const coldTiming = timings.find(entry => entry.requestId === coldId);
  assert.equal(coldTiming.timingsMs.tenantSchema, undefined);
  assert.equal(coldTiming.instanceId, first.instanceId);
  assert.ok(coldTiming.timingsMs.loginUserLookup >= 0);
  assert.ok(coldTiming.timingsMs.passwordCheck >= 0);
  const serialized = JSON.stringify([...timings, first]);
  for (const secret of [user.email, password, token, "SELECT", "do-not-log-in-timing"]) {
    assert.ok(!serialized.includes(secret));
  }
});
