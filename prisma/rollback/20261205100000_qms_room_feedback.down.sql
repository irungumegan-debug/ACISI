-- Undo for prisma/migrations/20261205100000_qms_room_feedback. NOT run
-- automatically. Run by hand only to roll that migration back, after
-- deploying the previous version of the app:
--
--   sudo -u postgres psql acisi -f prisma/rollback/20261205100000_qms_room_feedback.down.sql
--   sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261205100000_qms_room_feedback'"
--
-- Loses the per-room feedback, the help/recommend answers and the room
-- types. The visit ratings and comments stay.

BEGIN;
DROP TABLE IF EXISTS "qms_feedback_rooms";
ALTER TABLE "qms_feedback" DROP COLUMN IF EXISTS "recommend";
ALTER TABLE "qms_feedback" DROP COLUMN IF EXISTS "gotHelp";
ALTER TABLE "qms_service_points" DROP COLUMN IF EXISTS "kind";
COMMIT;
