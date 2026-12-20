-- Undo 20261220100000_qms_screen_voice (only with the release rollback).
ALTER TABLE "clinics" DROP COLUMN IF EXISTS "qmsScreenVoice";
