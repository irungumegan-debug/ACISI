-- Single sign-on for staff (Microsoft 365 / Google Workspace). Additive; off until configured.
ALTER TABLE "staff" ADD COLUMN "ssoSubject" TEXT;
CREATE UNIQUE INDEX "staff_ssoSubject_key" ON "staff"("ssoSubject");

CREATE TABLE "clinic_sso" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "tenantId" TEXT,
    "clientId" TEXT NOT NULL,
    "ssoClientSecret" TEXT NOT NULL,
    "emailDomain" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedByStaffId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "clinic_sso_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_sso_clinicId_key" ON "clinic_sso"("clinicId");
CREATE UNIQUE INDEX "clinic_sso_emailDomain_key" ON "clinic_sso"("emailDomain");
