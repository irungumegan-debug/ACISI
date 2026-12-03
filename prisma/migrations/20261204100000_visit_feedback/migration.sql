-- Patient feedback: after checkout the patient may get one SMS with a
-- private link to rate the visit. Off per clinic by default.
-- Additive only: two new clinic columns, one table.
-- Undo: prisma/rollback/20261204100000_visit_feedback.down.sql

-- AlterTable
ALTER TABLE "clinics" ADD COLUMN     "feedbackChangedAt" TIMESTAMP(3),
ADD COLUMN     "feedbackEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "visit_feedback" (
    "id" TEXT NOT NULL,
    "encounterId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "departmentId" TEXT,
    "doctorId" TEXT,
    "tokenHash" TEXT,
    "smsOutcome" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "rating" INTEGER,
    "aspects" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "feedbackComment" TEXT,
    "contactOk" BOOLEAN NOT NULL DEFAULT false,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "visit_feedback_encounterId_key" ON "visit_feedback"("encounterId");

-- CreateIndex
CREATE UNIQUE INDEX "visit_feedback_tokenHash_key" ON "visit_feedback"("tokenHash");

-- CreateIndex
CREATE INDEX "visit_feedback_clinicId_createdAt_idx" ON "visit_feedback"("clinicId", "createdAt");

-- AddForeignKey
ALTER TABLE "visit_feedback" ADD CONSTRAINT "visit_feedback_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_feedback" ADD CONSTRAINT "visit_feedback_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
