-- Undo for prisma/migrations/20261204100000_visit_feedback. NOT run
-- automatically. Run by hand only to roll that migration back, after
-- deploying the previous version of the app:
--
--   sudo -u postgres psql acisi -f prisma/rollback/20261204100000_visit_feedback.down.sql
--   sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261204100000_visit_feedback'"
--
-- Loses all patient feedback (ratings and comments).

BEGIN;
DROP TABLE IF EXISTS "visit_feedback";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "feedbackChangedAt";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "feedbackEnabled";
COMMIT;
