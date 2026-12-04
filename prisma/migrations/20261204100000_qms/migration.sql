-- ACISI QMS (queue management): service points, tickets, their steps,
-- desks, patient feedback and same-day alerts; four clinic columns.
-- Additive only: no existing table or column changes meaning.
-- Undo: prisma/rollback/20261204100000_qms.down.sql

-- CreateEnum
CREATE TYPE "QmsTicketStatus" AS ENUM ('WAITING', 'CALLED', 'DONE', 'NO_SHOW', 'CANCELLED');

-- AlterTable
ALTER TABLE "clinics" ADD COLUMN     "qmsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "qmsJoinCode" TEXT,
ADD COLUMN     "qmsOnly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "qmsWeeklySentFor" TEXT;

-- CreateTable
CREATE TABLE "qms_service_points" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "nextServicePointId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "qms_service_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms_tickets" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "publicCode" TEXT NOT NULL,
    "qmsPhone" TEXT,
    "phoneDeletedAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'DESK',
    "priority" BOOLEAN NOT NULL DEFAULT false,
    "status" "QmsTicketStatus" NOT NULL DEFAULT 'WAITING',
    "servicePointId" TEXT NOT NULL,
    "joinedLineAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "returnToStaffId" TEXT,
    "returnServicePointId" TEXT,
    "calledAt" TIMESTAMP(3),
    "calledByStaffId" TEXT,
    "calledDeskLabel" TEXT,
    "callSmsCount" INTEGER NOT NULL DEFAULT 0,
    "nearlyNextSentAt" TIMESTAMP(3),
    "createdByStaffId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "feedbackSmsSentAt" TIMESTAMP(3),

    CONSTRAINT "qms_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms_ticket_steps" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "servicePointId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "calledAt" TIMESTAMP(3),
    "calledByStaffId" TEXT,
    "deskLabel" TEXT,
    "endedAt" TIMESTAMP(3),
    "outcome" TEXT,

    CONSTRAINT "qms_ticket_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms_desks" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "servicePointId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "qms_desks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms_feedback" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "tags" TEXT[],
    "qmsComment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qms_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms_alerts" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "servicePointId" TEXT,
    "ticketId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByStaffId" TEXT,

    CONSTRAINT "qms_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "qms_service_points_clinicId_idx" ON "qms_service_points"("clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "qms_tickets_publicCode_key" ON "qms_tickets"("publicCode");

-- CreateIndex
CREATE INDEX "qms_tickets_clinicId_status_servicePointId_idx" ON "qms_tickets"("clinicId", "status", "servicePointId");

-- CreateIndex
CREATE INDEX "qms_tickets_clinicId_day_idx" ON "qms_tickets"("clinicId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "qms_tickets_clinicId_day_number_key" ON "qms_tickets"("clinicId", "day", "number");

-- CreateIndex
CREATE INDEX "qms_ticket_steps_clinicId_joinedAt_idx" ON "qms_ticket_steps"("clinicId", "joinedAt");

-- CreateIndex
CREATE INDEX "qms_ticket_steps_ticketId_idx" ON "qms_ticket_steps"("ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "qms_desks_staffId_key" ON "qms_desks"("staffId");

-- CreateIndex
CREATE INDEX "qms_desks_clinicId_idx" ON "qms_desks"("clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "qms_feedback_ticketId_key" ON "qms_feedback"("ticketId");

-- CreateIndex
CREATE INDEX "qms_feedback_clinicId_createdAt_idx" ON "qms_feedback"("clinicId", "createdAt");

-- CreateIndex
CREATE INDEX "qms_alerts_clinicId_resolvedAt_idx" ON "qms_alerts"("clinicId", "resolvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "clinics_qmsJoinCode_key" ON "clinics"("qmsJoinCode");

-- AddForeignKey
ALTER TABLE "qms_service_points" ADD CONSTRAINT "qms_service_points_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms_tickets" ADD CONSTRAINT "qms_tickets_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms_tickets" ADD CONSTRAINT "qms_tickets_servicePointId_fkey" FOREIGN KEY ("servicePointId") REFERENCES "qms_service_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms_ticket_steps" ADD CONSTRAINT "qms_ticket_steps_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "qms_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms_ticket_steps" ADD CONSTRAINT "qms_ticket_steps_servicePointId_fkey" FOREIGN KEY ("servicePointId") REFERENCES "qms_service_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms_feedback" ADD CONSTRAINT "qms_feedback_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "qms_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

