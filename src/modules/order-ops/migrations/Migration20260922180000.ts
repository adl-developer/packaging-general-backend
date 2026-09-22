import { Migration } from "@mikro-orm/migrations"

/**
 * Customer self-pickup (2026-09-22): widen order_assignment.stage with
 * 'ready_for_pickup' — the stage a pickup order sits in once it is packed and
 * waiting at the pickup point (moving there sends the ready-for-pickup SMS +
 * email). Pickup orders then finish on the existing 'delivered' stage.
 *
 * Constraint name mirrors Postgres's auto-generated "<table>_<column>_check",
 * same convention as Migration20260818150000.
 */
export class Migration20260922180000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_stage_check";`
    )
    this.addSql(
      `alter table "order_assignment" add constraint "order_assignment_stage_check" check ("stage" in ('new', 'in_progress', 'ready_for_delivery', 'ready_for_pickup', 'scheduled', 'in_transit', 'delivered', 'cancelled'));`
    )
  }

  override async down(): Promise<void> {
    // ⚠ Rows already waiting for pickup would violate the narrow constraint —
    // fold them onto in_progress (packing done, nothing customer-visible
    // beyond "processing") before re-tightening.
    this.addSql(
      `update "order_assignment" set "stage" = 'in_progress' where "stage" = 'ready_for_pickup';`
    )
    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_stage_check";`
    )
    this.addSql(
      `alter table "order_assignment" add constraint "order_assignment_stage_check" check ("stage" in ('new', 'in_progress', 'ready_for_delivery', 'scheduled', 'in_transit', 'delivered', 'cancelled'));`
    )
  }
}
