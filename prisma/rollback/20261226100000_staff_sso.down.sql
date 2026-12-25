-- Undo 20261226100000_staff_sso (only together with rolling back the release).
DROP TABLE IF EXISTS "clinic_sso";
DROP INDEX IF EXISTS "staff_ssoSubject_key";
ALTER TABLE "staff" DROP COLUMN IF EXISTS "ssoSubject";
