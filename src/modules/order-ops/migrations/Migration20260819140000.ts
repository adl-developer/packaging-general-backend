import { Migration } from "@mikro-orm/migrations"

/**
 * Yango booking state on order_assignment (step 2 of the go-live sequence).
 * See the model header for why these live here and not on fulfillment.data
 * (query.graph cannot filter JSONB — the poller needs an indexed read).
 */
export class Migration20260819140000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "order_assignment"
      add column if not exists "yango_claim_id" text null,
      add column if not exists "yango_request_id" text null,
      add column if not exists "yango_status" text null,
      add column if not exists "yango_tracking_url" text null,
      add column if not exists "yango_price" text null,
      add column if not exists "yango_currency" text null,
      add column if not exists "booked_at" timestamptz null;`)
    this.addSql(
      `create index if not exists "IDX_order_assignment_yango_claim_id" on "order_assignment" ("yango_claim_id") where "deleted_at" is null;`
    )

    this.addSql(
      `alter table "order_activity" drop constraint if exists "order_activity_type_check";`
    )
    this.addSql(
      `alter table "order_activity" add constraint "order_activity_type_check" check ("type" in ('created', 'claimed', 'stage_changed', 'note', 'refund_initiated', 'refund_failed', 'refunded', 'cancelled', 'cancel_failed_after_refund', 'delivery_updated', 'delivery_scheduled', 'delivery_booked', 'delivery_booking_cancelled'));`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table "order_activity" drop constraint if exists "order_activity_type_check";`
    )
    this.addSql(
      `alter table "order_activity" add constraint "order_activity_type_check" check ("type" in ('created', 'claimed', 'stage_changed', 'note', 'refund_initiated', 'refund_failed', 'refunded', 'cancelled', 'cancel_failed_after_refund', 'delivery_updated', 'delivery_scheduled'));`
    )
    this.addSql(
      `drop index if exists "IDX_order_assignment_yango_claim_id";`
    )
    this.addSql(`alter table "order_assignment"
      drop column if exists "yango_claim_id",
      drop column if exists "yango_request_id",
      drop column if exists "yango_status",
      drop column if exists "yango_tracking_url",
      drop column if exists "yango_price",
      drop column if exists "yango_currency",
      drop column if exists "booked_at";`)
  }
}
