// Patch medusa-payment-paystack's amount handling. TWO separate defects, both
// on the money path, both fixed here because the plugin is community-maintained
// and neither amount can be influenced from our side (Medusa computes the
// payment-collection amount internally).
//
// (1) CHARGE — `initiatePayment` computes `Number(amount) * 100` with no
//     rounding. Medusa cart totals carry Ghana tax and, even for clean
//     2-decimal values, JS floating point makes `x * 100` non-integer (e.g.
//     40.78 * 100 = 4078.0000000005). Paystack's /transaction/initialize then
//     rejects with `"amount" must be an integer` (code invalid_amount), so
//     `initiatePayment` throws and Pay fails 500.
//     FIX: `Math.round(Number(amount) * 100)`.
//
// (2) REFUND — `refundPayment` sends `amount: Number(input.amount)` with NO
//     ×100 at all, while Paystack's /refund endpoint takes the same MINOR unit
//     (pesewas) as the charge. A GH₵100.00 refund therefore pays out 100
//     pesewas = GH₵1.00 — ~1% of the intended amount — while Medusa records
//     the full GH₵100 as refunded. Silent, and it under-pays the customer.
//     FIX: `Math.round(Number(input.amount) * 100)`, matching the charge.
//
//     ⚠ This patch is what `POST /admin/pg/orders/:id/cancel` depends on. If a
//     plugin upgrade changes this call site the patch prints a warning and
//     leaves the source alone — treat that warning as release-blocking, and
//     re-verify with a real refund before shipping.
//
// (3) CHANNELS (2026-10-06) — not a defect, a missing feature. The plugin
//     forwards only amount/email/currency/metadata to /transaction/initialize,
//     so the storefront's Mobile Money / Card choice never reached Paystack
//     and its hosted page always offered every channel. The storefront now
//     sends `data.channels` (["mobile_money"] or ["card"]) with
//     initiatePaymentSession; these edits carry it through the processor and
//     the HTTP client into the request body. Absent or empty → omitted, so
//     Paystack shows every channel as before.
//
// Idempotent and safe to run repeatedly (postinstall + an explicit step for the
// Render .medusa/server copy).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const PROCESSOR =
  "node_modules/medusa-payment-paystack/dist/services/paystack-payment-processor.js";
const CLIENT = "node_modules/medusa-payment-paystack/dist/lib/paystack.js";

// The plugin's source copy (used by local dev + the root build) and the compiled
// runtime copy Medusa generates under .medusa/server (what Render actually runs).
const bases = [root, join(root, ".medusa/server")];

// Each edit is checked for its own REPLACE first, so a file that already has
// the charge fix but not the refund fix (any build made before this script
// grew the second edit) is still brought fully up to date.
const EDITS = [
  {
    what: "charge",
    file: PROCESSOR,
    find: "Number(amount) * 100",
    replace: "Math.round(Number(amount) * 100)",
  },
  {
    what: "refund",
    file: PROCESSOR,
    find: "amount: Number(input.amount),",
    replace: "amount: Math.round(Number(input.amount) * 100),",
  },
  {
    what: "channels (read from session data)",
    file: PROCESSOR,
    find: "const { email, session_id } = (data ?? {});",
    replace: "const { email, session_id, channels } = (data ?? {});",
  },
  {
    what: "channels (pass to initialize)",
    file: PROCESSOR,
    find: "currency: validatedCurrencyCode,",
    replace:
      "currency: validatedCurrencyCode, channels: Array.isArray(channels) && channels.length ? channels : undefined,",
  },
  {
    what: "channels (client signature)",
    file: CLIENT,
    find: "initialize: ({ amount, email, currency, reference, metadata, })",
    replace: "initialize: ({ amount, email, currency, reference, metadata, channels, })",
  },
  {
    what: "channels (client request body)",
    file: CLIENT,
    find: "metadata: metadata ? JSON.stringify(metadata) : undefined,",
    replace: "metadata: metadata ? JSON.stringify(metadata) : undefined, channels,",
  },
];

let patched = 0;
let skipped = 0;
for (const base of bases) {
  for (const rel of [PROCESSOR, CLIENT]) {
    const file = join(base, rel);
    if (!existsSync(file)) continue;
    let src = readFileSync(file, "utf8");
    let dirty = false;

    for (const { what, file: target, find, replace } of EDITS) {
      if (target !== rel) continue;
      if (src.includes(replace)) {
        skipped++;
        continue; // already applied — don't double-wrap
      }
      if (!src.includes(find)) {
        console.warn(
          `[patch-paystack] ⚠ ${what}: '${find}' missing (plugin updated?): ${file}`,
        );
        continue;
      }
      src = src.replace(find, replace);
      console.info(`[patch-paystack] applied ${what} in ${file}`);
      patched++;
      dirty = true;
    }

    if (dirty) writeFileSync(file, src, "utf8");
  }
}

if (patched === 0 && skipped === 0) {
  // Not fatal: in the .medusa/server postinstall the plugin path may not exist
  // yet. The explicit build-command step patches the runtime copy.
  console.info("[patch-paystack] no plugin copy found to patch (ok in some build phases)");
} else {
  console.info(`[patch-paystack] done (patched ${patched}, already-ok ${skipped})`);
}
