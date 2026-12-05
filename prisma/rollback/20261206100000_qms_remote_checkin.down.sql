-- Undo 20261206100000_qms_remote_checkin (only with the release rollback).
ALTER TABLE "qms_tickets" DROP COLUMN IF EXISTS "turnReachedAt";
ALTER TABLE "qms_tickets" DROP COLUMN IF EXISTS "leaveNowSentAt";
ALTER TABLE "qms_tickets" DROP COLUMN IF EXISTS "arrivedAt";
ALTER TABLE "qms_tickets" DROP COLUMN IF EXISTS "travelMinutes";
DROP INDEX IF EXISTS "clinics_qmsRemoteCode_key";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsRemoteDailyLimit";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsRemoteCloses";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsRemoteOpens";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsRemoteCode";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsRemoteEnabled";
