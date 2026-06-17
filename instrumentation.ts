import * as Sentry from "@sentry/node"

// Initialize Sentry at module load. Medusa imports this file for its `register`
// export during bootstrap, which runs this top-level code early enough for the
// @sentry/node auto-instrumentation (HTTP, Postgres) to attach.
//
// Gated on SENTRY_DSN: with no DSN set the SDK stays fully inert (no events,
// no OpenTelemetry setup), so dev/CI without Sentry is unaffected.
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || "development",
    // Attach request/user context (IP, headers). Review against PII policy.
    sendDefaultPii: true,
    // 100% traces in dev, 10% in production.
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1.0,
    enableLogs: true,
  })
}

// Medusa calls register() during startup. We intentionally do NOT call
// `registerOtel` here: @sentry/node v8+ installs its own OpenTelemetry
// pipeline, and Medusa's registerOtel would register a second, conflicting
// tracer provider. Error capture is wired in src/api/middlewares.ts; HTTP + DB
// tracing comes from Sentry's own instrumentation.
//
// To instead get Medusa-aware spans (workflows/query), follow Medusa's official
// Sentry guide, which pins the older Sentry v7 line + @sentry/opentelemetry-node.
export function register() {}
