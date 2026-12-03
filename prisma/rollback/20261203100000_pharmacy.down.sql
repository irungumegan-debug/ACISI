-- Undo for prisma/migrations/20261203100000_pharmacy. NOT run
-- automatically. Run by hand only to roll that migration back, after
-- deploying the previous version of the app:
--
--   sudo -u postgres psql acisi -f prisma/rollback/20261203100000_pharmacy.down.sql
--   sudo -u postgres psql acisi -c "DELETE FROM _prisma_migrations WHERE migration_name = '20261203100000_pharmacy'"
--
-- Loses pharmacy orders and prescription reference numbers (already-issued
-- PDFs then can't be verified). Which medicines were given stays on
-- prescription_items. The PHARMACIST role value stays in the StaffRole enum
-- (Postgres can't drop an enum value); first change any PHARMACIST staff to
-- another role or deactivate them.

BEGIN;
DROP TABLE IF EXISTS "pharmacy_orders";
DROP TYPE IF EXISTS "PharmacyOrderStatus";
DROP INDEX IF EXISTS "encounters_prescriptionRef_key";
ALTER TABLE "encounters" DROP COLUMN IF EXISTS "prescriptionRef";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "pharmacyChangedAt";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "pharmacyEnabled";
COMMIT;
