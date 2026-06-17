import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

// ⚠ TEMPORARY — Sentry verification only. Delete this whole folder
// (src/api/sentry-test) once the error shows up in the Sentry dashboard.
//
// GET http://localhost:9000/sentry-test (no auth / publishable-key needed — it's
// outside /store and /admin). The thrown error flows through the wrapped
// errorHandler in src/api/middlewares.ts → Sentry.captureException → the
// `packaging-general-backend` Sentry project.
export const GET = async (_req: MedusaRequest, _res: MedusaResponse) => {
  throw new Error("Sentry backend test error — delete src/api/sentry-test")
}
