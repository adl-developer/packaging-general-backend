import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * Guards the build-time patch that `POST /admin/pg/orders/:id/cancel` depends
 * on for correctness — see `scripts/patch-paystack-rounding.mjs`.
 *
 * ⚠ WHY A TEST OVER SOURCE TEXT RATHER THAN BEHAVIOUR.
 *
 * The defect is not in our code. `medusa-payment-paystack` sends refunds in
 * MAJOR units (cedis) while sending charges in MINOR units (pesewas), so a
 * GH₵100 refund paid out GH₵1 while Medusa recorded GH₵100 as refunded. There
 * is nothing to inject or stub: the multiplication is inside the vendored
 * provider, and the fix is a patch applied to its compiled source at build
 * time.
 *
 * That makes the realistic failure mode "the patch silently stopped
 * applying" — a plugin upgrade that moves the call site, a build phase that
 * skips the script, a fresh `npm ci` with no postinstall. Every one of those
 * ships a 100× under-refund with all other tests green. Reading the file back
 * is the only assertion that catches them.
 *
 * If this fails: run `node scripts/patch-paystack-rounding.mjs`. If it still
 * fails, the plugin changed and the patch's FIND strings need re-deriving —
 * treat that as release-blocking and re-verify with a real test-mode refund.
 */
const PLUGIN = join(
  process.cwd(),
  "node_modules/medusa-payment-paystack/dist/services/paystack-payment-processor.js"
)

const describeIfInstalled = existsSync(PLUGIN) ? describe : describe.skip

describeIfInstalled("medusa-payment-paystack amount patch", () => {
  const source = existsSync(PLUGIN) ? readFileSync(PLUGIN, "utf8") : ""

  it("sends CHARGES in minor units, rounded to an integer", () => {
    // Unrounded, Ghana tax totals produce floats (40.78 * 100 =
    // 4078.0000000005) and Paystack rejects the transaction outright.
    expect(source).toContain("Math.round(Number(amount) * 100)")
  })

  it("sends REFUNDS in minor units, rounded to an integer", () => {
    // The money-losing one: unpatched this is `Number(input.amount)`, which
    // pays out 1% of the intended refund without erroring.
    expect(source).toContain("Math.round(Number(input.amount) * 100)")
  })

  it("leaves no bare major-unit refund amount behind", () => {
    // Catches a partially-applied patch, where the rounded form was added but
    // the original call site survived somewhere else in the file.
    expect(source).not.toMatch(/amount:\s*Number\(input\.amount\)\s*[,)]/)
  })
})
