import { Migration } from "@mikro-orm/migrations"

/**
 * Add 'van_xs' to order_assignment.vehicle_type — OUR value for Accra's XS
 * cargo tariff (the pricing API has no XS enum; booking maps it to 'van',
 * see order-assignment.ts / yango-booking.ts, probed live 2026-08-19).
 */
export class Migration20260819190000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_vehicle_type_check";`
    )
    this.addSql(
      `alter table "order_assignment" add constraint "order_assignment_vehicle_type_check" check ("vehicle_type" is null or "vehicle_type" in ('van_xs', 'van', 'lcv_m', 'lcv_l', 'lcv_xl'));`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `update "order_assignment" set "vehicle_type" = 'van' where "vehicle_type" = 'van_xs';`
    )
    this.addSql(
      `alter table "order_assignment" drop constraint if exists "order_assignment_vehicle_type_check";`
    )
    this.addSql(
      `alter table "order_assignment" add constraint "order_assignment_vehicle_type_check" check ("vehicle_type" is null or "vehicle_type" in ('van', 'lcv_m', 'lcv_l', 'lcv_xl'));`
    )
  }
}
