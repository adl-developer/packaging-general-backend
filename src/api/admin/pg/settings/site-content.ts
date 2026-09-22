/**
 * Site content — pure rules for the admin portal's Settings screen sections
 * that are NOT money: the Terms & Conditions and Privacy Policy text, and the
 * store's business hours.
 *
 * All three live in **`store.metadata`** — the same no-migration home as the
 * promo banner and the platform fee. Medusa has no settings module, and none
 * of these is a Medusa concept; they are copy and opening times the client
 * edits from the portal.
 *
 * ⚠ LEGAL TEXT HAS A CANONICAL DEFAULT. The storefront ships polished /terms
 * and /privacy pages (ported from packaginggeneral.com, the canonical legal
 * text). Until an admin actually edits a document here, the storefront keeps
 * rendering its own built-in page — so `readLegalDoc` reports `customized`
 * and the DEFAULT text below exists to prefill the admin editor, never to be
 * served to customers as a "new" document. If the defaults and the storefront
 * pages drift apart, the storefront pages win; update both together.
 *
 * ⚠ BUSINESS HOURS FAIL TOWARD NO ALERT. Until an admin saves hours,
 * `readBusinessHours` reports `configured: false` and the storefront must not
 * warn anybody about ordering "outside hours" it invented. Same fail-open
 * shape as the platform fee's zero default.
 *
 * Body text format (markdown-lite, rendered by the storefront's custom legal
 * renderer AND kept simple enough to survive a textarea):
 *   `## Heading`   — a numbered section (drives the on-page table of contents)
 *   `### Heading`  — a subheading inside a section
 *   `- item`       — a bullet list item
 *   blank line     — paragraph break
 */

export type LegalDocKey = "terms" | "privacy"

export type LegalDoc = {
  /** ISO date (YYYY-MM-DD) shown as "Last updated" on the storefront page. */
  effective_date: string
  /** Markdown-lite body — see the header. */
  body: string
}

export type StoredLegalDoc = LegalDoc & {
  /** False until an admin has saved this document; the storefront keeps its
   *  built-in page while false. */
  customized: boolean
}

export const DAY_KEYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const

export type DayKey = (typeof DAY_KEYS)[number]

export type DayHours = {
  open: boolean
  /** "HH:MM" 24h, required when `open`. */
  from: string
  to: string
}

export type BusinessHours = Record<DayKey, DayHours>

export type StoredBusinessHours = {
  /** False until an admin has saved hours — the storefront shows no
   *  outside-hours notice while false. */
  configured: boolean
  hours: BusinessHours
}

/** Keys under `store.metadata`. Shared verbatim with the admin portal's
 *  `lib/data/site-content.ts` and the storefront's `lib/site-content.ts` —
 *  change all three together or the content silently stops round-tripping. */
export const LEGAL_TERMS_KEY = "pg_legal_terms"
export const LEGAL_PRIVACY_KEY = "pg_legal_privacy"
export const BUSINESS_HOURS_KEY = "pg_business_hours"

export const LEGAL_METADATA_KEY: Record<LegalDocKey, string> = {
  terms: LEGAL_TERMS_KEY,
  privacy: LEGAL_PRIVACY_KEY,
}

/** The editor form's prefill. Nothing is "configured" until saved, but the
 *  times are the SAME hours the storefront footer already prints as its static
 *  fallback (`storefront/src/components/layout/site-footer.tsx`,
 *  `STATIC_HOURS_LINES`: Mon–Fri 8:00 AM–6:00 PM, Sat 9:00 AM–2:00 PM, closed
 *  Sunday) — so the admin sees what customers see and can save it as-is.
 *  Change both together or the portal and the footer disagree. */
export function defaultBusinessHours(): BusinessHours {
  const weekday = { open: true, from: "08:00", to: "18:00" }
  return {
    monday: { ...weekday },
    tuesday: { ...weekday },
    wednesday: { ...weekday },
    thursday: { ...weekday },
    friday: { ...weekday },
    saturday: { open: true, from: "09:00", to: "14:00" },
    sunday: { open: false, from: "", to: "" },
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type FieldError = { field: string; message: string }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
/** Anything larger than this in a metadata jsonb column is almost certainly a
 *  paste mistake, and Postgres will take it without complaint — so it is
 *  refused here instead. The real documents are ~10–15k characters. */
const MAX_BODY_LENGTH = 100_000

export function validateLegalDoc(input: {
  effective_date?: unknown
  body?: unknown
}): FieldError[] {
  const errors: FieldError[] = []
  const date = input.effective_date
  if (typeof date !== "string" || !ISO_DATE.test(date)) {
    errors.push({
      field: "effective_date",
      message: "Effective date must be a date (YYYY-MM-DD).",
    })
  } else if (Number.isNaN(Date.parse(date))) {
    errors.push({
      field: "effective_date",
      message: "Effective date is not a real date.",
    })
  }
  const body = input.body
  if (typeof body !== "string" || body.trim().length === 0) {
    errors.push({
      field: "body",
      message: "The document text cannot be empty.",
    })
  } else if (body.length > MAX_BODY_LENGTH) {
    errors.push({
      field: "body",
      message: `The document text is too long (over ${MAX_BODY_LENGTH.toLocaleString()} characters).`,
    })
  }
  return errors
}

const DAY_LABEL: Record<DayKey, string> = {
  monday: "Monday",
  tuesday: "Tuesday",
  wednesday: "Wednesday",
  thursday: "Thursday",
  friday: "Friday",
  saturday: "Saturday",
  sunday: "Sunday",
}

export function validateBusinessHours(input: unknown): FieldError[] {
  if (!input || typeof input !== "object") {
    return [{ field: "business_hours", message: "Business hours are malformed." }]
  }
  const errors: FieldError[] = []
  const record = input as Record<string, unknown>
  let anyOpen = false
  for (const day of DAY_KEYS) {
    const raw = record[day]
    if (!raw || typeof raw !== "object") {
      errors.push({ field: day, message: `${DAY_LABEL[day]} is missing.` })
      continue
    }
    const d = raw as Record<string, unknown>
    if (typeof d.open !== "boolean") {
      errors.push({
        field: day,
        message: `${DAY_LABEL[day]} must say whether the store is open.`,
      })
      continue
    }
    if (!d.open) continue
    anyOpen = true
    const from = d.from
    const to = d.to
    if (typeof from !== "string" || !HHMM.test(from)) {
      errors.push({
        field: day,
        message: `${DAY_LABEL[day]} needs an opening time (HH:MM).`,
      })
      continue
    }
    if (typeof to !== "string" || !HHMM.test(to)) {
      errors.push({
        field: day,
        message: `${DAY_LABEL[day]} needs a closing time (HH:MM).`,
      })
      continue
    }
    if (from >= to) {
      errors.push({
        field: day,
        message: `${DAY_LABEL[day]} closes before it opens (${from}–${to}).`,
      })
    }
  }
  // Every day closed would tell every customer, on every order, that their
  // order is outside business hours. Nobody means that; refuse it.
  if (!errors.length && !anyOpen) {
    errors.push({
      field: "business_hours",
      message: "Every day is marked closed — open at least one day.",
    })
  }
  return errors
}

// ---------------------------------------------------------------------------
// Readers (metadata → typed value, malformed falls back WHOLE)
// ---------------------------------------------------------------------------

export function readLegalDoc(
  metadata: Record<string, unknown> | null,
  key: LegalDocKey
): StoredLegalDoc {
  const fallback: StoredLegalDoc = {
    ...DEFAULT_LEGAL[key],
    customized: false,
  }
  const raw = metadata?.[LEGAL_METADATA_KEY[key]]
  if (!raw || typeof raw !== "object") return fallback
  const r = raw as Record<string, unknown>
  if (
    typeof r.effective_date !== "string" ||
    !ISO_DATE.test(r.effective_date) ||
    typeof r.body !== "string" ||
    r.body.trim().length === 0
  ) {
    // Half a document is worse than the default — ignored whole, same rule as
    // readLevies / readPlatformFee.
    return fallback
  }
  return {
    effective_date: r.effective_date,
    body: r.body,
    customized: true,
  }
}

export function readBusinessHours(
  metadata: Record<string, unknown> | null
): StoredBusinessHours {
  const fallback: StoredBusinessHours = {
    configured: false,
    hours: defaultBusinessHours(),
  }
  const raw = metadata?.[BUSINESS_HOURS_KEY]
  if (!raw || typeof raw !== "object") return fallback
  if (validateBusinessHours(raw).length) return fallback
  const record = raw as Record<string, Record<string, unknown>>
  const hours = {} as BusinessHours
  for (const day of DAY_KEYS) {
    const d = record[day]
    hours[day] = {
      open: d.open === true,
      from: typeof d.from === "string" ? d.from : "",
      to: typeof d.to === "string" ? d.to : "",
    }
  }
  return { configured: true, hours }
}

// ---------------------------------------------------------------------------
// Default legal text — prefills the admin editor.
//
// ⚠ This is the SAME text as the storefront's built-in /terms and /privacy
// pages (ported 2026-07-15 from packaginggeneral.com, the canonical legal
// text), converted to the markdown-lite format above. It is served to the
// ADMIN as an editing starting point; customers only ever see it once an
// admin saves an edited version — until then the storefront renders its own
// built-in page.
// ---------------------------------------------------------------------------

const TERMS_BODY = `These Terms & Conditions ("Terms") govern your use of the Packaging General website, your account, and any quote, order, or purchase of our packaging products and services (together, the "Services"), operated by EON Investments & Industries ("Packaging General", "we", "us", "our"). By using the Services or placing an order, you agree to these Terms. If you do not agree, please do not use the Services.

## Our services

Packaging General supplies standardized and custom packaging — including boxes, bags, pouches, food packaging, and related products — together with optional branding and design, to businesses across Ghana and West Africa. Product images, descriptions, dimensions, and samples are provided to help you choose and are indicative; slight variations in colour, size, and finish can occur, particularly for printed and custom items.

## Accounts

To use certain features you may need an account. You agree to provide accurate, current information and to keep your login details confidential. You are responsible for activity that happens under your account. Tell us promptly if you believe your account has been used without your authorisation. We may refuse, suspend, or close accounts at our discretion, including where information is inaccurate or the Services are misused.

## Orders and contract formation

A quote, product listing, or price is an invitation to order, not an offer. When you place an order you are making an offer to buy. A binding contract is formed only when we confirm acceptance of your order (for example, by an order confirmation) or, for custom work, when we confirm your approved specification and any required deposit. We may decline or cancel an order before that point — for example, if a product is unavailable, there is a pricing or description error, payment fails, or we suspect fraud or misuse — in which case we will refund any amount already paid for that order.

## Pricing and taxes

Prices are shown in Ghana Cedis (GHS) unless stated otherwise and may change over time. Unless stated, prices exclude delivery, which is added at checkout or in your quote. You are responsible for any applicable taxes, levies, or duties. Where a price is obviously wrong (a manifest error), we are not obliged to supply at that price and will let you know before proceeding.

## Payment

Payment is made through our approved payment methods, which may include card and mobile-money payments handled by third-party processors. You authorise us (and our processors) to charge the amount due for your order. We may require full payment before an order is processed, or a deposit for custom and large orders with the balance due before dispatch. If a payment fails or is reversed, we may pause or cancel the affected order. Payment details are handled as described in our Privacy Policy.

## Custom and branded orders

For custom, printed, or branded packaging, you are responsible for reviewing and approving the specification and artwork (sizes, colours, text, and design) before production. Once you approve and production begins, custom orders generally cannot be changed, cancelled, or returned except where the goods are faulty or not as approved. You confirm that any logo, text, or artwork you supply is yours to use or properly licensed, and that it does not infringe anyone's rights or break the law. You agree to indemnify us against claims arising from artwork or instructions you provide.

## Delivery, risk, and title

We deliver to the address you provide, within the areas we serve. Delivery times and lead times are estimates and may be affected by production, stock, and logistics. Please check your order on delivery; risk in the goods passes to you on delivery (or when they are made available for collection). Title to the goods passes to you once we have received payment in full. If delivery fails because of incorrect details or repeated unavailability, we may charge a reasonable re-delivery fee.

## Cancellations, returns, and refunds

For standard stock items, you may cancel or return an order in line with any returns window we communicate, provided the goods are unused and in their original condition; return delivery may be at your cost. Custom, printed, and perishable food-packaging items are made or supplied for you and are not returnable unless faulty. If your goods are faulty, damaged, or not as described, contact us promptly with details and photos and we will repair, replace, or refund as appropriate. Approved refunds are made to your original payment method.

## Your responsibilities

You agree to use the Services lawfully and not to:

- provide false, misleading, or fraudulent information or payment details;
- resell or misrepresent our products in a way that is unlawful or misleading;
- attempt to gain unauthorised access to the Services, other accounts, or our systems;
- disrupt, overload, or interfere with the Services or their security; or
- use the Services for any unlawful, harmful, or abusive purpose.

## Intellectual property

The Packaging General name, logo, website, content, and designs are owned by or licensed to us and are protected by law. You may not copy, reproduce, or reuse them without our written permission. You keep ownership of artwork you supply, and grant us the licence needed to produce your order.

## Warranties and disclaimers

We provide the Services with reasonable care and skill. Except as required by law, the website and its content are provided "as is" and "as available", and we do not guarantee that they will be uninterrupted or error-free. Nothing in these Terms excludes rights or guarantees you have under applicable consumer-protection law that cannot lawfully be excluded.

## Limitation of liability

To the fullest extent permitted by law, our total liability for any order is limited to the amount you paid for that order, and we will not be liable for indirect, incidental, or consequential loss, or for loss of profit, revenue, data, or business. Nothing in these Terms limits liability that cannot be excluded by law, including for death or personal injury caused by negligence, or for fraud.

## Indemnity

You agree to indemnify and hold us harmless against claims, losses, and costs arising from your breach of these Terms, your misuse of the Services, or artwork, content, or instructions you provide to us.

## Force majeure

We are not responsible for delays or failures caused by events beyond our reasonable control, including supply shortages, utility or logistics disruption, strikes, natural events, or government action. We will take reasonable steps to limit any impact and keep you informed.

## Suspension and termination

We may suspend or end your access to the Services, or cancel an order, if you breach these Terms, if we suspect fraud or misuse, or as needed to comply with the law. You may stop using the Services and close your account at any time; amounts due for orders already accepted remain payable.

## Governing law and disputes

These Terms are governed by the laws of the Republic of Ghana, and any dispute is subject to the jurisdiction of the courts of Ghana. We would rather resolve any issue directly, so please contact us first and we will work in good faith to sort it out.

## Changes to these Terms

We may update these Terms from time to time. The current version, with its "last updated" date, will always be posted on this page. Orders are governed by the Terms in force when the order is accepted; continuing to use the Services after a change means you accept the updated Terms.`

const PRIVACY_BODY = `This Privacy Policy explains how Packaging General (operated by EON Investments & Industries, "we", "us", "our") collects, uses, shares, and protects your personal information when you visit our website, create an account, place an order, or otherwise use our packaging products and services (together, the "Services"). We are the data controller for the personal information described here.

## Information we collect

### Information you give us

- Account details — your name, business name, email, phone/WhatsApp number, and password when you register or sign in.
- Order and enquiry details — the packaging products, quantities, sizes, colours, branding/artwork, timelines, and any notes you submit when you request a quote or place an order.
- Delivery information — delivery address, recipient name and contact number, and any delivery instructions.
- Payment information — payment is processed by our third-party payment providers. We receive confirmation of payment and limited details (such as the payment method type and a transaction reference); we do not store your full card or mobile-money credentials.
- Communications — messages you send us by email, WhatsApp, phone, or web form, and our correspondence with you (including support and feedback).

### Information we collect automatically

- Device and usage data — IP address, browser and device type, pages viewed, and how you interact with the site, collected through cookies and similar technologies and our server logs.
- Transaction history — a record of your orders, quotes, and account activity.

## How we use your information

We use your information to:

- create and manage your account and authenticate you;
- prepare quotes, process and fulfil your orders, and arrange production and delivery;
- take payment and manage refunds, invoices, and receipts;
- provide customer support and respond to your enquiries;
- send you service messages about your orders (for example, order confirmations, delivery updates, and password resets) by email, SMS, or WhatsApp;
- understand demand and improve our products, pricing, and website;
- send marketing about our products where you have agreed to receive it;
- keep our Services secure and prevent fraud and abuse; and
- comply with our legal and tax obligations.

We rely on your consent, the performance of our contract with you, our legitimate business interests, and our legal obligations as the lawful bases for using your information under the Data Protection Act, 2012 (Act 843) of Ghana.

## Payments

Payments are handled by third-party payment processors (for example, providers supporting card and mobile-money payments). When you pay, your payment details are provided directly to the processor under their own terms and privacy policy. We do not receive or store your full card number, PIN, or mobile-money credentials. We keep records of your transactions for order, accounting, and tax purposes.

## Cookies and analytics

We use cookies and similar technologies to keep you signed in, remember your preferences, keep the site secure, and understand how the site is used so we can improve it. You can control cookies through your browser settings; blocking some cookies may affect how parts of the site work. We do not use your information for third-party advertising.

## How we share your information

We do not sell your personal information. We share it only as needed to run our Services, with:

- Payment processors — to take payment and confirm transactions;
- Delivery and logistics partners — to fulfil and deliver your orders;
- Production and supply partners — where an order (for example, custom or branded packaging) is produced with a partner;
- Technology providers — hosting, database, email, and SMS/messaging providers that operate our platform;
- Professional advisers — such as accountants and lawyers, where reasonably necessary; and
- Authorities — where we are required to by law, or to protect our rights, users, or others.

These parties may only use your information to provide their services to us, and are required to keep it secure.

## International transfers

Some of our technology providers store and process data on servers located outside Ghana. Where your information is transferred abroad, we take reasonable steps to ensure it remains protected in line with this policy and applicable data-protection law.

## How long we keep it

We keep your information for as long as your account is active and as long as we need it to provide the Services, and thereafter as required to meet our legal, accounting, and tax obligations or to resolve disputes. When we no longer need it, we securely delete or anonymise it. You can ask us to delete your account and details at any time (see Your rights).

## How we protect it

We use appropriate technical and organisational measures to protect your information, including encrypted connections (HTTPS), hashed passwords, access controls limiting who on our team can see your data, and session protections. No system is completely secure, but we work to keep your information safe and to respond promptly to any incident.

## Your rights

Subject to applicable law, you have the right to:

- access the personal information we hold about you;
- ask us to correct information that is inaccurate or incomplete;
- ask us to delete your information or close your account;
- object to or restrict certain uses of your information;
- withdraw consent where we rely on it (this does not affect earlier processing); and
- ask for a copy of information you provided to us in a portable format.

To exercise any of these rights, contact us using the details below. You also have the right to lodge a complaint with the Data Protection Commission of Ghana.

## Marketing choices

If you have opted in to marketing, you can opt out at any time by using the unsubscribe link in our emails, replying STOP to a marketing SMS, or contacting us. We will still send you essential service messages about your account and orders.

## Children

Our Services are intended for businesses and adults. We do not knowingly collect personal information from children. If you believe a child has provided us information, contact us and we will delete it.

## Changes to this policy

We may update this policy from time to time. The current version, with its "last updated" date, will always be posted on this page. If we make a significant change, we will take reasonable steps to let you know.`

export const DEFAULT_LEGAL: Record<LegalDocKey, LegalDoc> = {
  terms: { effective_date: "2026-07-15", body: TERMS_BODY },
  privacy: { effective_date: "2026-07-15", body: PRIVACY_BODY },
}
