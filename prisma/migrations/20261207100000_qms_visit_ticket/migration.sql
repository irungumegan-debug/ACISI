-- ACISI QMS: one ticket follows each ACISI visit, and the waiting-room screen (additive).
ALTER TABLE "qms_tickets" ADD COLUMN "encounterId" TEXT;
CREATE UNIQUE INDEX "qms_tickets_encounterId_key" ON "qms_tickets"("encounterId");

ALTER TABLE "clinics" ADD COLUMN "qmsScreenCode" TEXT;
CREATE UNIQUE INDEX "clinics_qmsScreenCode_key" ON "clinics"("qmsScreenCode");
