-- ACISI QMS: feedback per room. Each service point gets a room type
-- (which decides its feedback questions); a feedback answer gets
-- "did you get the help you came for?", a 0-10 recommendation and one
-- row per room of the visit (stars, what went well, what could be better).
-- Additive only. Undo: prisma/rollback/20261205100000_qms_room_feedback.down.sql

-- AlterTable
ALTER TABLE "qms_service_points" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'OTHER';

-- Room types for existing service points, guessed from their names
-- (the clinic admin can change them in Queue setup).
UPDATE "qms_service_points" SET "kind" = CASE
  WHEN "name" ~* '(recep|regist|front|records)' THEN 'RECEPTION'
  WHEN "name" ~* '(triage|nurs|vital)' THEN 'TRIAGE'
  WHEN "name" ~* '(doctor|consult|clinician|physician|\mdr\M)' THEN 'DOCTOR'
  WHEN "name" ~* '(lab|sample|specimen)' THEN 'LAB'
  WHEN "name" ~* '(pharm|dispens|chemist|drug)' THEN 'PHARMACY'
  WHEN "name" ~* '(cash|pay|bill|account|finance)' THEN 'CASHIER'
  ELSE 'OTHER' END;

-- AlterTable
ALTER TABLE "qms_feedback" ADD COLUMN "gotHelp" TEXT,
ADD COLUMN "recommend" INTEGER;

-- CreateTable
CREATE TABLE "qms_feedback_rooms" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "feedbackId" TEXT NOT NULL,
    "servicePointId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "praise" TEXT[],
    "issues" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qms_feedback_rooms_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "qms_feedback_rooms_clinicId_servicePointId_createdAt_idx" ON "qms_feedback_rooms"("clinicId", "servicePointId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "qms_feedback_rooms_feedbackId_servicePointId_key" ON "qms_feedback_rooms"("feedbackId", "servicePointId");

-- AddForeignKey
ALTER TABLE "qms_feedback_rooms" ADD CONSTRAINT "qms_feedback_rooms_feedbackId_fkey" FOREIGN KEY ("feedbackId") REFERENCES "qms_feedback"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms_feedback_rooms" ADD CONSTRAINT "qms_feedback_rooms_servicePointId_fkey" FOREIGN KEY ("servicePointId") REFERENCES "qms_service_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
