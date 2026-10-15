import { Migration } from "@mikro-orm/migrations"

/**
 * Stock history (2026-10-15): `stock_movement`, one row per change to an
 * inventory level. Hand-written in the conventions `medusa db:generate`
 * produces (text ids, check-constrained enum, soft-delete partial indexes),
 * like the order-ops migrations. No backfill: the hourly reconcile job writes
 * a "baseline" row per level the first time it runs.
 */
export class Migration20261015180000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "stock_movement" (
      "id" text not null,
      "inventory_item_id" text not null,
      "location_id" text not null,
      "sku" text null,
      "kind" text check ("kind" in ('opening', 'baseline', 'adjustment', 'sale_dispatched', 'dispatch_cancelled', 'staff_hold_fulfilled', 'unexplained')) not null,
      "change" integer not null,
      "stocked_after" integer null,
      "note" text null,
      "actor_id" text null,
      "actor_name" text null,
      "order_id" text null,
      "order_display_id" integer null,
      "order_number" text null,
      "fulfillment_id" text null,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      "deleted_at" timestamptz null,
      constraint "stock_movement_pkey" primary key ("id")
    );`)
    this.addSql(
      `create index if not exists "IDX_stock_movement_inventory_item_id_location_id" on "stock_movement" ("inventory_item_id", "location_id") where "deleted_at" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_stock_movement_fulfillment_id" on "stock_movement" ("fulfillment_id") where "deleted_at" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_stock_movement_deleted_at" on "stock_movement" ("deleted_at") where "deleted_at" is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "stock_movement" cascade;`)
  }
}
