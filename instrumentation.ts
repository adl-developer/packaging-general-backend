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
    // Error monitoring only. `skipOpenTelemetrySetup` stops @sentry/node from
    // installing its OpenTelemetry pipeline (the HTTP + Postgres span
    // instrumentation that wraps every request/query) — the bulk of the SDK's
    // RSS + per-request CPU cost, which we can't spare on the 512 MB Render box.
    // Omitting `tracesSampleRate` entirely disables tracing. The default error
    // integrations (uncaught exception / unhandled rejection / dedupe /
    // linked-errors) are retained, and error capture is wired manually in
    // src/api/middlewares.ts — so crash reporting is unaffected.
    skipOpenTelemetrySetup: true,
  })
}

// Medusa calls register() during startup. We run error-only (see
// skipOpenTelemetrySetup above), so Sentry installs no OpenTelemetry pipeline
// and emits no span/DB tracing — there's nothing for Medusa's registerOtel to
// conflict with, and we still don't need it, so we leave this empty. Error
// capture is wired in src/api/middlewares.ts.
//
// To re-enable tracing later (Medusa-aware workflow/query spans), drop
// `skipOpenTelemetrySetup`, restore a `tracesSampleRate`, and follow Medusa's
// official Sentry guide.
export function register() {}
