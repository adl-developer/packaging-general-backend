import { Migration } from "@mikro-orm/migrations"

/**
 * Per-order rider confirmation codes (2026-09-30). Default OFF (user
 * decision): the booking sends `skip_confirmation: true` on both stops, the
 * way Yango's own portal books. Delivery Setup's switch turns them on.
 *
 * Every claim booked before this column existed was created WITH codes
 * (Yango's default), so rows holding a live booking (booked_at is cleared on
 * cancel) are set to true: the banner must describe the claim Yango has,
 * not the new default.
 */
export class Migration20260930120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "order_assignment" add column if not exists "confirmation_codes" boolean not null default false;`
    )
    this.addSql(
      `update "order_assignment" set "confirmation_codes" = true where "yango_claim_id" is not null and "booked_at" is not null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table "order_assignment" drop column if exists "confirmation_codes";`
    )
  }
}
