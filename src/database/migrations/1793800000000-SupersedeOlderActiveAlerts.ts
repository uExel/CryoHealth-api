import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Data-only, one time: a lake now keeps only its newest alert active (AlertsService
 * clears the older ones whenever a new alert is created). Before that rule existed every
 * alert stayed active forever, so lakes carried several active alerts at different tiers.
 * This clears all but each lake's newest active alert and writes one `alert.supersede`
 * audit row per cleared alert, the same entry the service writes. Alerts without a lake
 * are left alone.
 *
 * down() is a no-op: re-activating superseded alerts would bring back the stuck tiers.
 */
export class SupersedeOlderActiveAlerts1793800000000 implements MigrationInterface {
  name = 'SupersedeOlderActiveAlerts1793800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      WITH ranked AS (
        SELECT id, tier,
          row_number() OVER w AS rn,
          first_value(id) OVER w AS newest_id,
          first_value(tier) OVER w AS newest_tier
        FROM "alerts"
        WHERE "status" = 'active' AND "lakeId" IS NOT NULL
        WINDOW w AS (PARTITION BY "lakeId" ORDER BY "createdAt" DESC, id DESC)
      ),
      cleared AS (
        UPDATE "alerts" a
        SET "status" = 'cleared', "clearedAt" = now()
        FROM ranked r
        WHERE a.id = r.id AND r.rn > 1
        RETURNING a.id, r.newest_id, r.newest_tier
      )
      INSERT INTO "audit" ("actorId", "action", "entityType", "entityId", "reason", "meta")
      SELECT NULL, 'alert.supersede', 'Alert', c.id::text,
        'Superseded by newer ' || c.newest_tier::text || ' alert ' || c.newest_id::text
          || ' (one-time cleanup: only the newest alert per lake stays active)',
        jsonb_build_object('supersededBy', c.newest_id, 'newTier', c.newest_tier::text, 'migration', '1793800000000')
      FROM cleared c
    `);
  }

  public async down(): Promise<void> {
    // Intentionally irreversible; see the class comment.
  }
}
