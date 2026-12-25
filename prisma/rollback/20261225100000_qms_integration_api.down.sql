-- Undo 20261225100000_qms_integration_api (only together with rolling back the release).
DROP TABLE IF EXISTS "qms_webhooks";
DROP TABLE IF EXISTS "qms_api_keys";
ALTER TABLE "qms_tickets" DROP COLUMN IF EXISTS "qmsExternalRef";
