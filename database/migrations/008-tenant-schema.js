const tables = [
  "users", "projects", "sprints", "scrum_teams", "issues", "issue_comments",
  "issue_attachments", "issue_attachment_comments", "issue_attachment_analyses", "issue_activity"
];

async function inspectTenantSchema(db) {
  const [columns] = await db.execute(
    "SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName FROM information_schema.columns WHERE table_schema = DATABASE()"
  );
  const exists = (table, column) => columns.some(row => row.tableName === table && (!column || row.columnName === column));
  const missingTables = tables.filter(table => !exists(table));
  if (missingTables.length) {
    throw new Error(`Apply the base schema and migrations through 007 first. Missing tables: ${missingTables.join(", ")}`);
  }
  const missingColumns = tables.filter(table => !exists(table, "company_id"));
  const [indexes] = await db.execute(
    `SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName,
            GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columnList, MAX(NON_UNIQUE) AS nonUnique
     FROM information_schema.statistics WHERE table_schema = DATABASE()
     GROUP BY TABLE_NAME, INDEX_NAME`
  );
  const index = (table, name) => indexes.find(row => row.tableName === table && row.indexName === name);
  const projectIndex = index("projects", "uq_projects_company_key");
  const legacyIndex = index("projects", "project_key");
  if (projectIndex && (projectIndex.columnList !== "company_id,project_key" || Number(projectIndex.nonUnique) !== 0)) {
    throw new Error("Unexpected definition for uq_projects_company_key; review it before applying the migration.");
  }
  if (legacyIndex && (legacyIndex.columnList !== "project_key" || Number(legacyIndex.nonUnique) !== 0)) {
    throw new Error("Unexpected definition for the legacy project_key index; review it before applying the migration.");
  }
  const missingIndexes = tables.filter(table => {
    const entry = index(table, `idx_${table}_company_id`);
    if (entry && entry.columnList !== "company_id") throw new Error(`Unexpected company index on ${table}.`);
    return !entry;
  });
  let defaultCompany = false;
  if (exists("companies")) {
    const [rows] = await db.execute("SELECT id, slug FROM companies WHERE id = 1 OR slug = 'default-workspace'");
    if (rows.some(row => Number(row.id) !== 1 || row.slug !== "default-workspace")) {
      throw new Error("Default Workspace id or slug is already in use; resolve the conflict before migrating.");
    }
    defaultCompany = rows.length === 1;
  }
  const needsBackfill = [];
  for (const table of tables) {
    if (missingColumns.includes(table)) {
      needsBackfill.push(table);
      continue;
    }
    const [rows] = await db.execute(`SELECT 1 FROM ${table} WHERE company_id IS NULL LIMIT 1`);
    if (rows.length) needsBackfill.push(table);
  }
  return {
    createCompanies: !exists("companies"),
    seedCompany: !defaultCompany,
    createLoginAttempts: !exists("auth_login_attempts"),
    missingColumns,
    missingIndexes,
    needsBackfill,
    createProjectIndex: !projectIndex,
    dropLegacyProjectIndex: Boolean(legacyIndex)
  };
}

function hasPendingChanges(plan) {
  return Object.values(plan).some(value => Array.isArray(value) ? value.length > 0 : value);
}

async function migrateTenantSchema(db, { check = false } = {}) {
  const plan = await inspectTenantSchema(db);
  if (!hasPendingChanges(plan)) return { status: "already_current", plan };
  if (check) return { status: "pending", plan };

  if (plan.createCompanies) {
    await db.execute(`CREATE TABLE IF NOT EXISTS companies (
      id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
      name VARCHAR(150) NOT NULL,
      slug VARCHAR(80) NOT NULL UNIQUE,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
  }
  if (plan.seedCompany) {
    await db.execute("INSERT IGNORE INTO companies (id, name, slug) VALUES (1, 'Default Workspace', 'default-workspace')");
    const [rows] = await db.execute("SELECT id FROM companies WHERE id = 1 AND slug = 'default-workspace'");
    if (!rows.length) throw new Error("Default Workspace was not created; no legacy rows were reassigned.");
  }
  if (plan.createLoginAttempts) {
    await db.execute(`CREATE TABLE IF NOT EXISTS auth_login_attempts (
      email VARCHAR(255) PRIMARY KEY,
      failed_count INT UNSIGNED NOT NULL DEFAULT 0,
      first_failed_at TIMESTAMP NULL DEFAULT NULL,
      locked_until TIMESTAMP NULL DEFAULT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
  }
  for (const table of plan.missingColumns) {
    await db.execute(`ALTER TABLE ${table} ADD COLUMN company_id BIGINT UNSIGNED NULL`);
  }
  // Preserve the old unique index until the company-scoped replacement is in place.
  if (plan.createProjectIndex) {
    await db.execute("CREATE UNIQUE INDEX uq_projects_company_key ON projects (company_id, project_key)");
  }
  for (const table of plan.needsBackfill) {
    await db.execute(`UPDATE ${table} SET company_id = 1 WHERE company_id IS NULL`);
  }
  if (plan.dropLegacyProjectIndex) {
    await db.execute("ALTER TABLE projects DROP INDEX project_key");
  }
  for (const table of plan.missingIndexes) {
    await db.execute(`CREATE INDEX idx_${table}_company_id ON ${table} (company_id)`);
  }

  if (hasPendingChanges(await inspectTenantSchema(db))) {
    throw new Error("Tenant schema verification failed after applying changes.");
  }
  return { status: "applied", plan };
}

module.exports = { migrateTenantSchema };
