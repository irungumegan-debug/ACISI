-- Pharmacy: front desk sends a visit's prescription to the clinic's own
-- pharmacy queue; a pharmacist marks it dispensed or partly dispensed.
-- Also a unique prescription reference per visit, printed on the patient's
-- prescription PDF so the issuing clinic can verify it.
-- Additive only: one role value, one enum, one table, three new optional /
-- defaulted columns. Undo: prisma/rollback/20261203100000_pharmacy.down.sql

-- CreateEnum
CREATE TYPE "PharmacyOrderStatus" AS ENUM ('SENT', 'DISPENSED', 'PARTLY_DISPENSED');

-- AlterEnum
ALTER TYPE "StaffRole" ADD VALUE IF NOT EXISTS 'PHARMACIST';

-- AlterTable
ALTER TABLE "clinics" ADD COLUMN     "pharmacyChangedAt" TIMESTAMP(3),
ADD COLUMN     "pharmacyEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "encounters" ADD COLUMN     "prescriptionRef" TEXT;

-- CreateTable
CREATE TABLE "pharmacy_orders" (
    "id" TEXT NOT NULL,
    "encounterId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "status" "PharmacyOrderStatus" NOT NULL DEFAULT 'SENT',
    "sentByStaffId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispensedByStaffId" TEXT,
    "dispensedAt" TIMESTAMP(3),
    "pharmacyNote" TEXT,

    CONSTRAINT "pharmacy_orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pharmacy_orders_encounterId_key" ON "pharmacy_orders"("encounterId");

-- CreateIndex
CREATE INDEX "pharmacy_orders_clinicId_status_idx" ON "pharmacy_orders"("clinicId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "encounters_prescriptionRef_key" ON "encounters"("prescriptionRef");

-- AddForeignKey
ALTER TABLE "pharmacy_orders" ADD CONSTRAINT "pharmacy_orders_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pharmacy_orders" ADD CONSTRAINT "pharmacy_orders_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pharmacy_orders" ADD CONSTRAINT "pharmacy_orders_sentByStaffId_fkey" FOREIGN KEY ("sentByStaffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pharmacy_orders" ADD CONSTRAINT "pharmacy_orders_dispensedByStaffId_fkey" FOREIGN KEY ("dispensedByStaffId") REFERENCES "staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

