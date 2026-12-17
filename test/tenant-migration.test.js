const assert = require("node:assert/strict");
const { test } = require("node:test");
const mysql = require("mysql2/promise");
const { migrateTenantSchema } = require("../database/migrations/008-tenant-schema");

const socketPath = process.env.TASKBOARD_TEST_MYSQL_SOCKET;
test("reconciles legacy and partially migrated databases, and then becomes a no-op", { skip: !socketPath }, async (t) => {
  const db = await mysql.createConnection({ socketPath, user: "root" });
  const schema = `taskboard_test_${process.pid}_${Date.now()}`;
  await db.query(`CREATE DATABASE ${schema}`);
  t.after(async () => {
    try {
      await db.query(`DROP DATABASE ${schema}`);
    } finally {
      await db.end();
    }
  });
  await db.query(`USE ${schema}`);
  for (const table of ["users", "sprints", "scrum_teams", "issues", "issue_comments",
    "issue_attachments", "issue_attachment_comments", "issue_attachment_analyses", "issue_activity"]) {
    await db.execute(`CREATE TABLE ${table} (id INT PRIMARY KEY)`);
    await db.execute(`INSERT INTO ${table} VALUES (1)`);
  }
  await db.execute("CREATE TABLE projects (id INT PRIMARY KEY, project_key VARCHAR(20) UNIQUE, company_id BIGINT UNSIGNED NULL)");
  await db.execute("INSERT INTO projects VALUES (1, 'A', NULL), (2, 'B', 22)");

  const check = await migrateTenantSchema(db, { check: true });
  assert.equal(check.status, "pending");
  assert.equal(check.plan.missingColumns.length, 9);
  assert.equal(check.plan.dropLegacyProjectIndex, true);
  const [[unassigned]] = await db.execute("SELECT company_id FROM projects WHERE id = 1");
  assert.equal(unassigned.company_id, null);

  const applied = await migrateTenantSchema(db);
  assert.equal(applied.status, "applied");
  assert.equal((await migrateTenantSchema(db)).status, "already_current");
  assert.equal((await migrateTenantSchema(db, { check: true })).status, "already_current");
  const [projects] = await db.execute("SELECT company_id FROM projects ORDER BY id");
  assert.deepEqual(projects.map(row => row.company_id), [1, 22]);
  const [[user]] = await db.execute("SELECT company_id FROM users WHERE id = 1");
  assert.equal(user.company_id, 1);
  await db.execute("INSERT INTO projects VALUES (3, 'A', 22)");
  await assert.rejects(db.execute("INSERT INTO projects VALUES (4, 'A', 1)"), { code: "ER_DUP_ENTRY" });
  await db.execute("INSERT INTO auth_login_attempts (email) VALUES ('fixture@example.test')");
  await db.execute("UPDATE companies SET slug = 'unexpected' WHERE id = 1");
  await assert.rejects(migrateTenantSchema(db, { check: true }), /already in use/);
});
