import { Migration } from "@mikro-orm/migrations"

/**
 * Order numbers and Customer IDs (client, 2026-10-06).
 *
 * 1. `customer_reference`: the admin-only "C-TLRA-1Y8H" Customer ID, one per
 *    email. Rows are created by the app (utils/customer-code.ts), never here:
 *    the letters need the name/company rules, which live in TypeScript.
 *
 * 2. Every existing order gets a customer-facing "PG-ORD-XXXXXX" code in
 *    Medusa's own `order.custom_display_id` (unique index). New orders get
 *    theirs from the order module's `generateCustomDisplayId` option
 *    (medusa-config.ts). Before this, the column held "PG-2026-019"-style
 *    numbers (or nothing); those are REPLACED. Customers who were sent the
 *    old numbers can still use them: the lookup reads them as a display_id.
 *    Alphabet and format must match src/utils/order-number.ts.
 *
 *    Touches the order module's table from this module on purpose: it is a
 *    one-time data fix, and `to_regclass` makes it a no-op on a database
 *    where the order table doesn't exist yet.
 */
export class Migration20261006020000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "customer_reference" (
      "id" text not null,
      "email" text not null,
      "code" text not null,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      "deleted_at" timestamptz null,
      constraint "customer_reference_pkey" primary key ("id")
    );`)
    this.addSql(
      `create unique index if not exists "IDX_customer_reference_email_unique" on "customer_reference" ("email") where "deleted_at" is null;`
    )
    this.addSql(
      `create unique index if not exists "IDX_customer_reference_code_unique" on "customer_reference" ("code") where "deleted_at" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_customer_reference_deleted_at" on "customer_reference" ("deleted_at") where "deleted_at" is null;`
    )

    this.addSql(`
      DO $$
      DECLARE
        r record;
        c text;
        tries int;
      BEGIN
        IF to_regclass('"order"') IS NULL THEN
          RETURN;
        END IF;
        FOR r IN
          SELECT id FROM "order"
          WHERE custom_display_id IS NULL
             OR custom_display_id !~ '^PG-ORD-[0-9A-HJKMNP-TV-Z]{6}$'
          ORDER BY display_id
        LOOP
          tries := 0;
          LOOP
            SELECT 'PG-ORD-' || string_agg(
                     substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', 1 + floor(random() * 32)::int, 1),
                     '')
              INTO c
              FROM generate_series(1, 6);
            EXIT WHEN NOT EXISTS (SELECT 1 FROM "order" WHERE custom_display_id = c);
            tries := tries + 1;
            IF tries > 20 THEN
              RAISE EXCEPTION 'order number backfill: no free code after 20 tries';
            END IF;
          END LOOP;
          UPDATE "order" SET custom_display_id = c WHERE id = r.id;
        END LOOP;
      END $$;
    `)
  }

  override async down(): Promise<void> {
    // The order codes are left in place: customers may already hold them.
    this.addSql(`drop table if exists "customer_reference" cascade;`)
  }
}
