-- ACISI QMS: admins choose how often the analysis comes; patients can add more feedback (additive).
ALTER TABLE "clinics" ADD COLUMN "qmsSummaryEvery" TEXT NOT NULL DEFAULT 'WEEKLY';
ALTER TABLE "clinics" ADD COLUMN "qmsDailySentFor" TEXT;
ALTER TABLE "clinics" ADD COLUMN "qmsMonthlySentFor" TEXT;

ALTER TABLE "qms_feedback" ADD COLUMN "qmsMoreComment" TEXT;
ALTER TABLE "qms_feedback" ADD COLUMN "moreAddedAt" TIMESTAMP(3);
