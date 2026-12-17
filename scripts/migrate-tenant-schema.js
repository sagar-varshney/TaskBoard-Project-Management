const { migrateTenantSchema } = require("../database/migrations/008-tenant-schema");

async function main() {
  const mode = process.argv[2];
  if (!["--apply", "--check"].includes(mode) || process.argv.length !== 3) {
    throw new Error("Usage: npm run migrate:tenants -- --check or --apply");
  }
  const { pool } = require("../src/config/db");
  try {
    const result = await migrateTenantSchema(pool, { check: mode === "--check" });
    console.log(JSON.stringify({ migration: "008-tenant-schema", ...result }));
    if (result.status === "pending") process.exitCode = 2;
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(`Tenant migration failed: ${error.code || error.message}`);
  process.exitCode = 1;
});
