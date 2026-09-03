import { Migration } from "@mikro-orm/migrations"

/**
 * Hand-written initial migration for the sms module's `sms_message` table
 * (delivery tracking for transactional SMS/WhatsApp, 2026-09-03). Mirrors the
 * column/index conventions `medusa db:generate` produces (text ids, timestamptz
 * audit columns, soft-delete partial index) so a future generated migration
 * diffs cleanly — same approach as order-ops' Migration20260703120000.
 */
export class Migration20260903020000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "sms_message" (
      "id" text not null,
      "provider" text not null,
      "provider_id" text null,
      "order_id" text null,
      "tag" text null,
      "recipient" text not null,
      "status" text not null,
      "delivered_at" timestamptz null,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      "deleted_at" timestamptz null,
      constraint "sms_message_pkey" primary key ("id")
    );`)
    this.addSql(
      `create index if not exists "IDX_sms_message_provider_provider_id" on "sms_message" ("provider", "provider_id") where "deleted_at" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_sms_message_order_id" on "sms_message" ("order_id") where "deleted_at" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_sms_message_deleted_at" on "sms_message" ("deleted_at") where "deleted_at" is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "sms_message" cascade;`)
  }
}
