const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const logger = require("./logger");

const instanceId = randomUUID();
let firstTimedQuery = true;

function elapsedMs(startedAt) {
  return Math.round(performance.now() - startedAt);
}

async function timeRequestPhase(req, phase, operation) {
  if (!req.timingsMs) {
    return operation();
  }

  const startedAt = performance.now();
  try {
    return await operation();
  } finally {
    req.timingsMs[phase] = elapsedMs(startedAt);
  }
}

async function executeTimedQuery(pool, req, step, sql, values) {
  if (!req.timingsMs || !firstTimedQuery) {
    return pool.execute(sql, values);
  }

  firstTimedQuery = false;
  const start = performance.now();
  let connection;
  let connectionMs;
  let queryStart;
  let outcome = "error";
  try {
    connection = await pool.getConnection();
    connectionMs = elapsedMs(start);
    queryStart = performance.now();
    const result = await connection.execute(sql, values);
    outcome = "ok";
    return result;
  } finally {
    const durationMs = elapsedMs(start);
    const queryMs = queryStart === undefined ? undefined : elapsedMs(queryStart);
    connection?.release();
    logger.info("tidb_first_query_timing", {
      instanceId, requestId: req.requestId, step, outcome, durationMs, connectionMs, queryMs
    });
  }
}

module.exports = { elapsedMs, executeTimedQuery, instanceId, timeRequestPhase };
