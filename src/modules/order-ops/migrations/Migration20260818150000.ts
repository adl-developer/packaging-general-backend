import { Migration } from "@mikro-orm/migrations"

/**
 * Delivery scheduling (Delivery Setup dialog, Figma 4242:3040 / 4242:7174).
 *
 * 1. Widen order_assignment.stage with 'scheduled' and 'in_transit' — the two
 *    states between ready_for_delivery and delivered that the scheduling flow
 *    introduces.
 * 2. Add the delivery-detail columns the dialog persists. pickup_date /
 *    pickup_time / delivery_time are TEXT wall-clock values (Accra) — see the
 *    model header for why no timestamptz.
 * 3. Widen order_activity.type with 'delivery_updated' / 'delivery_scheduled'.
 *
 * Constraint names mirror Postgres's auto-generated "<table>_<column>_check"
 * (same convention as Migration20260801080000).
 */
export class Migration20260818150000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_stage_check";`
    )
    this.addSql(
      `alter table "order_assignment" add constraint "order_assignment_stage_check" check ("stage" in ('new', 'in_progress', 'ready_for_delivery', 'scheduled', 'in_transit', 'delivered', 'cancelled'));`
    )

    this.addSql(`alter table "order_assignment"
      add column if not exists "delivery_class" text null,
      add column if not exists "vehicle_type" text null,
      add column if not exists "loaders" integer null,
      add column if not exists "pickup_date" text null,
      add column if not exists "pickup_time" text null,
      add column if not exists "delivery_time" text null,
      add column if not exists "driver_note" text null,
      add column if not exists "scheduled_at" timestamptz null;`)
    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_delivery_class_check";`
    )
    this.addSql(
      `alter table "order_assignment" add constraint "order_assignment_delivery_class_check" check ("delivery_class" is null or "delivery_class" in ('express', 'courier', 'cargo'));`
    )
    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_vehicle_type_check";`
    )
    this.addSql(
      `alter table "order_assignment" add constraint "order_assignment_vehicle_type_check" check ("vehicle_type" is null or "vehicle_type" in ('van', 'lcv_m', 'lcv_l', 'lcv_xl'));`
    )

    this.addSql(
      `alter table "order_activity" drop constraint if exists "order_activity_type_check";`
    )
    this.addSql(
      `alter table "order_activity" add constraint "order_activity_type_check" check ("type" in ('created', 'claimed', 'stage_changed', 'note', 'refund_initiated', 'refund_failed', 'refunded', 'cancelled', 'cancel_failed_after_refund', 'delivery_updated', 'delivery_scheduled'));`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table "order_activity" drop constraint if exists "order_activity_type_check";`
    )
    this.addSql(
      `alter table "order_activity" add constraint "order_activity_type_check" check ("type" in ('created', 'claimed', 'stage_changed', 'note', 'refund_initiated', 'refund_failed', 'refunded', 'cancelled', 'cancel_failed_after_refund'));`
    )

    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_delivery_class_check";`
    )
    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_vehicle_type_check";`
    )
    this.addSql(`alter table "order_assignment"
      drop column if exists "delivery_class",
      drop column if exists "vehicle_type",
      drop column if exists "loaders",
      drop column if exists "pickup_date",
      drop column if exists "pickup_time",
      drop column if exists "delivery_time",
      drop column if exists "driver_note",
      drop column if exists "scheduled_at";`)

    // ⚠ Rows already in the new stages would violate the narrow constraint —
    // fold them back onto ready_for_delivery before re-tightening.
    this.addSql(
      `update "order_assignment" set "stage" = 'ready_for_delivery' where "stage" in ('scheduled', 'in_transit');`
    )
    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_stage_check";`
    )
    this.addSql(
      `alter table "order_assignment" add constraint "order_assignment_stage_check" check ("stage" in ('new', 'in_progress', 'ready_for_delivery', 'delivered', 'cancelled'));`
    )
  }
}
