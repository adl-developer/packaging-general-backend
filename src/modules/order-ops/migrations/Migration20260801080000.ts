import { Migration } from "@mikro-orm/migrations"

/**
 * Widen order_activity.type's check constraint for the cancel/refund route
 * (src/api/admin/pg/orders/[id]/cancel/route.ts, task 11 of the admin-medusa
 * wiring plan). Adds the 5 new activity types used to build a Paystack-safe
 * audit trail: refund_initiated (written BEFORE Paystack is called),
 * refund_failed, refunded, cancelled, and cancel_failed_after_refund (the
 * money-moved-but-order-didn't-cancel case that also triggers a staff email).
 *
 * Constraint name mirrors Postgres's auto-generated name for the unnamed
 * column-level check in Migration20260703120000 ("<table>_<column>_check").
 */
export class Migration20260801080000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "order_activity" drop constraint if exists "order_activity_type_check";`
    )
    this.addSql(
      `alter table "order_activity" add constraint "order_activity_type_check" check ("type" in ('created', 'claimed', 'stage_changed', 'note', 'refund_initiated', 'refund_failed', 'refunded', 'cancelled', 'cancel_failed_after_refund'));`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table "order_activity" drop constraint if exists "order_activity_type_check";`
    )
    this.addSql(
      `alter table "order_activity" add constraint "order_activity_type_check" check ("type" in ('created', 'claimed', 'stage_changed', 'note'));`
    )
  }
}
