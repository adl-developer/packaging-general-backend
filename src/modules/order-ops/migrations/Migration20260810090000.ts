import { Migration } from "@mikro-orm/migrations"

/**
 * `order_cancellation` — the single-writer claim that makes the cancel/refund
 * route idempotent (defect 3 of the three that kept `POST /admin/pg/orders/
 * :id/cancel` parked). See `models/order-cancellation.ts` for why a row insert
 * rather than a lock or a check.
 *
 * ⚠ The UNIQUE index on order_id is the guard itself, not an optimisation.
 * Dropping it re-opens the concurrent double-refund window.
 */
export class Migration20260810090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "order_cancellation" (
        "id" text not null,
        "order_id" text not null,
        "outcome" text check ("outcome" in ('in_progress', 'completed', 'refund_failed', 'cancel_failed_after_refund')) not null default 'in_progress',
        "mode" text not null,
        "amount" numeric null,
        "actor_id" text null,
        "actor_name" text null,
        "reference" text null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "order_cancellation_pkey" primary key ("id")
      );
    `)
    this.addSql(
      `create unique index if not exists "IDX_order_cancellation_order_id_unique" on "order_cancellation" ("order_id") where "deleted_at" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_order_cancellation_deleted_at" on "order_cancellation" ("deleted_at") where "deleted_at" is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "order_cancellation" cascade;`)
  }
}
