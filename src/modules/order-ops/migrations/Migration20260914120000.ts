import { Migration } from "@mikro-orm/migrations"

/**
 * order_assignment.yango_progress — the courier/vehicle/ETA/stop-visit
 * snapshot distilled from Yango's claims/info (see
 * modules/yango-delivery/claim-progress.ts). Written by the status poller
 * and the dialog's Refresh status; read by the booked banner.
 */
export class Migration20260914120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "order_assignment" add column if not exists "yango_progress" jsonb null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "order_assignment" drop column if exists "yango_progress";`)
  }
}
