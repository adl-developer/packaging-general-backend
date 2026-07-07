import { Migration } from "@mikro-orm/migrations"

/**
 * Hand-written initial migration for the order-ops module (order_assignment +
 * order_activity). Mirrors the column/index conventions `medusa db:generate`
 * produces (text ids, check-constrained enums, soft-delete partial indexes)
 * so a future generated migration diffs cleanly.
 */
export class Migration20260703120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "order_assignment" (
      "id" text not null,
      "order_id" text not null,
      "assigned_to_id" text null,
      "assigned_to_name" text null,
      "claimed_at" timestamptz null,
      "stage" text check ("stage" in ('new', 'in_progress', 'ready_for_delivery', 'delivered', 'cancelled')) not null default 'new',
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      "deleted_at" timestamptz null,
      constraint "order_assignment_pkey" primary key ("id")
    );`)
    this.addSql(
      `create unique index if not exists "IDX_order_assignment_order_id_unique" on "order_assignment" ("order_id") where "deleted_at" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_order_assignment_deleted_at" on "order_assignment" ("deleted_at") where "deleted_at" is null;`
    )

    this.addSql(`create table if not exists "order_activity" (
      "id" text not null,
      "order_id" text not null,
      "type" text check ("type" in ('created', 'claimed', 'stage_changed', 'note')) not null,
      "actor_id" text null,
      "actor_name" text null,
      "detail" text null,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      "deleted_at" timestamptz null,
      constraint "order_activity_pkey" primary key ("id")
    );`)
    this.addSql(
      `create index if not exists "IDX_order_activity_order_id" on "order_activity" ("order_id") where "deleted_at" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_order_activity_deleted_at" on "order_activity" ("deleted_at") where "deleted_at" is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "order_activity" cascade;`)
    this.addSql(`drop table if exists "order_assignment" cascade;`)
  }
}
