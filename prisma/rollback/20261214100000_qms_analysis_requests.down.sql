-- Undo 20261214100000_qms_analysis_requests (only with the release rollback).
-- Drops the added feedback text: export it first if any clinic used it.
ALTER TABLE "qms_feedback" DROP COLUMN IF EXISTS "moreAddedAt";
ALTER TABLE "qms_feedback" DROP COLUMN IF EXISTS "qmsMoreComment";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsMonthlySentFor";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsDailySentFor";
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsSummaryEvery";
