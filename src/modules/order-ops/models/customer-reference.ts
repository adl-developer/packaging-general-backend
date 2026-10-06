import { model } from "@medusajs/framework/utils"

/**
 * The admin-only Customer ID, e.g. "C-TLRA-1Y8H" (client, 2026-10-06). One
 * row per customer EMAIL, because the portal shows one customer per email
 * (a guest and a registered account with the same address are one person —
 * see admin/pg/customers).
 *
 * ⚠ Assigned once and NEVER changed: the letters come from the company and
 * name known at that moment (see `utils/customer-code.ts`), and stay put if
 * either changes later. An ID that changed would break every note and
 * spreadsheet that quoted it.
 *
 * Both columns are unique (partial, live rows): the email index makes
 * "get or create" safe under concurrent requests, the code index makes a
 * random-suffix clash a retry instead of a duplicate.
 */
const CustomerReference = model
  .define("customer_reference", {
    id: model.id({ prefix: "custref" }).primaryKey(),
    email: model.text(),
    code: model.text(),
  })
  .indexes([
    { on: ["email"], unique: true },
    { on: ["code"], unique: true },
  ])

export default CustomerReference
