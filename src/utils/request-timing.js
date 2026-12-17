const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");

const instanceId = randomUUID();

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

module.exports = { elapsedMs, instanceId, timeRequestPhase };
