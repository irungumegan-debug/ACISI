-- ACISI QMS: check in from home (additive).
ALTER TABLE "clinics" ADD COLUMN "qmsRemoteEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "clinics" ADD COLUMN "qmsRemoteCode" TEXT;
ALTER TABLE "clinics" ADD COLUMN "qmsRemoteOpens" TEXT NOT NULL DEFAULT '07:00';
ALTER TABLE "clinics" ADD COLUMN "qmsRemoteCloses" TEXT NOT NULL DEFAULT '17:00';
ALTER TABLE "clinics" ADD COLUMN "qmsRemoteDailyLimit" INTEGER NOT NULL DEFAULT 40;
CREATE UNIQUE INDEX "clinics_qmsRemoteCode_key" ON "clinics"("qmsRemoteCode");

ALTER TABLE "qms_tickets" ADD COLUMN "travelMinutes" INTEGER;
ALTER TABLE "qms_tickets" ADD COLUMN "arrivedAt" TIMESTAMP(3);
ALTER TABLE "qms_tickets" ADD COLUMN "leaveNowSentAt" TIMESTAMP(3);
ALTER TABLE "qms_tickets" ADD COLUMN "turnReachedAt" TIMESTAMP(3);
