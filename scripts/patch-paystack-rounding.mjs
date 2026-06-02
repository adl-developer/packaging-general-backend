// Patch medusa-payment-paystack so the Paystack amount is rounded to an integer.
//
// WHY: the plugin computes `Number(amount) * 100` with no rounding. Medusa cart
// totals carry Ghana tax (~21.9%) and, even for clean 2-decimal values, JS
// floating point makes `x * 100` non-integer (e.g. 40.78 * 100 = 4078.0000000005).
// Paystack's /transaction/initialize then rejects with `"amount" must be an
// integer` (code invalid_amount), so `initiatePayment` throws and Pay fails 500.
//
// FIX: rewrite the multiplication to `Math.round(Number(amount) * 100)`.
//
// The plugin is community-maintained and we can't influence the amount from the
// storefront (Medusa computes the payment-collection amount internally), so a
// build-time source patch is the correct place to fix it. Idempotent and safe to
// run repeatedly (postinstall + an explicit step for the Render .medusa/server copy).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const REL =
  "node_modules/medusa-payment-paystack/dist/services/paystack-payment-processor.js";

// The plugin's source copy (used by local dev + the root build) and the compiled
// runtime copy Medusa generates under .medusa/server (what Render actually runs).
const targets = [join(root, REL), join(root, ".medusa/server", REL)];

const FIND = "Number(amount) * 100";
const REPLACE = "Math.round(Number(amount) * 100)";

let patched = 0;
let skipped = 0;
for (const file of targets) {
  if (!existsSync(file)) continue;
  const src = readFileSync(file, "utf8");
  if (src.includes(REPLACE)) {
    skipped++;
    continue; // already rounded — don't double-wrap
  }
  if (!src.includes(FIND)) {
    console.warn(
      `[patch-paystack] target found but '${FIND}' missing (plugin updated?): ${file}`,
    );
    continue;
  }
  writeFileSync(file, src.replace(FIND, REPLACE), "utf8");
  console.info(`[patch-paystack] rounded Paystack amount in ${file}`);
  patched++;
}

if (patched === 0 && skipped === 0) {
  // Not fatal: in the .medusa/server postinstall the plugin path may not exist
  // yet. The explicit build-command step patches the runtime copy.
  console.info("[patch-paystack] no plugin copy found to patch (ok in some build phases)");
} else {
  console.info(`[patch-paystack] done (patched ${patched}, already-ok ${skipped})`);
}
