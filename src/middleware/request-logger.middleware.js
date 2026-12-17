const crypto = require("crypto");
const { performance } = require("node:perf_hooks");
const { config } = require("../config/env");
const logger = require("../utils/logger");
const { elapsedMs, instanceId } = require("../utils/request-timing");

const boardRoutes = new Set([
  "/api/projects",
  "/api/tickets",
  "/api/users/assignable",
  "/api/sprints",
  "/api/teams"
]);

function requestLogger(req, res, next) {
  const startedAt = performance.now();
  const route = req.path.replace(/\/$/, "");
  const isLogin = route === "/api/auth/login" && ["OPTIONS", "POST"].includes(req.method);
  if (isLogin || (req.method === "GET" && boardRoutes.has(route))) {
    req.timingsMs = {};
  }
  req.requestId = crypto.randomUUID();
  res.setHeader("X-Request-Id", req.requestId);

  res.on("finish", () => {
    const durationMs = elapsedMs(startedAt);
    const shouldLogBody =
      req.method !== "GET" &&
      (res.statusCode >= 400 || config.logging.includeRequestBody);

    logger.info("api_request_completed", {
      requestId: req.requestId,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs,
      userId: req.user?.id,
      userRole: req.user?.role,
      ip: req.ip,
      userAgent: req.get("user-agent"),
      body: shouldLogBody ? req.body : undefined
    });

    if (req.timingsMs) {
      logger.info("board_request_timing", {
        instanceId,
        requestId: req.requestId,
        method: req.method,
        route,
        statusCode: res.statusCode,
        instanceAgeMsAtRequestStart: Math.round(startedAt),
        durationMs,
        tenantSchemaState: req.tenantSchemaState,
        timingsMs: req.timingsMs
      });
    }
  });

  next();
}

module.exports = {
  requestLogger
};
