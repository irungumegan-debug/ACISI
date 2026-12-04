-- Undo for prisma/migrations/20261204100000_qms. NOT run automatically.
-- Run by hand only to roll that migration back, after deploying the
-- previous version of the app:
--
--   sudo -u postgres psql acisi -f prisma/rollback/20261204100000_qms.down.sql
--   sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261204100000_qms'"
--
-- Loses all queue tickets, feedback and alerts, and the QMS settings of
-- every clinic. Patient records are not touched.

BEGIN;
DROP TABLE IF EXISTS "qms_alerts";
DROP TABLE IF EXISTS "qms_feedback";
DROP TABLE IF EXISTS "qms_desks";
DROP TABLE IF EXISTS "qms_ticket_steps";
DROP TABLE IF EXISTS "qms_tickets";
DROP TABLE IF EXISTS "qms_service_points";
DROP TYPE IF EXISTS "QmsTicketStatus";
DROP INDEX IF EXISTS "clinics_qmsJoinCode_key";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsWeeklySentFor";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsJoinCode";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsOnly";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsEnabled";
COMMIT;
