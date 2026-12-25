-- ACISI QMS integration API: keys for a hospital's own system, signed webhooks,
-- and the hospital's own reference on a ticket. Additive.
ALTER TABLE "qms_tickets" ADD COLUMN "qmsExternalRef" TEXT;

CREATE TABLE "qms_api_keys" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "createdByStaffId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "qms_api_keys_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "qms_api_keys_keyHash_key" ON "qms_api_keys"("keyHash");
CREATE INDEX "qms_api_keys_clinicId_idx" ON "qms_api_keys"("clinicId");

CREATE TABLE "qms_webhooks" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "signingSecret" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdByStaffId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastAttemptAt" TIMESTAMP(3),
    "lastResult" TEXT,
    "failuresInRow" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "qms_webhooks_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "qms_webhooks_clinicId_idx" ON "qms_webhooks"("clinicId");
