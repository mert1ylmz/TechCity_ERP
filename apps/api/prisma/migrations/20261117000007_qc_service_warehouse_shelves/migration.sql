-- CreateEnum
CREATE TYPE "QcGrade" AS ENUM ('A', 'B', 'C', 'D1', 'D2', 'D3', 'E1', 'E2', 'E3');

-- CreateEnum
CREATE TYPE "ConditionTag" AS ENUM ('NORMAL', 'OUTLET', 'DAMAGED_BOX');

-- CreateEnum
CREATE TYPE "ServiceType" AS ENUM ('INTERNAL', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "ServiceTicketStatus" AS ENUM ('OPEN', 'AWAITING_PART', 'IN_PROGRESS', 'EXTERNAL_WAIT', 'RESOLVED', 'SCRAP');

-- AlterTable Warehouse
ALTER TABLE "Warehouse"
    ADD COLUMN "code" TEXT,
    ADD COLUMN "category" TEXT NOT NULL DEFAULT 'GENERAL';

CREATE UNIQUE INDEX "Warehouse_code_key" ON "Warehouse"("code");

-- AlterTable Unit
ALTER TABLE "Unit"
    ADD COLUMN "qcGrade" "QcGrade",
    ADD COLUMN "conditionTag" "ConditionTag" NOT NULL DEFAULT 'NORMAL',
    ADD COLUMN "qcNotes" TEXT;

-- CreateTable QcInspection
CREATE TABLE "QcInspection" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "inspectorId" TEXT,
    "grade" "QcGrade" NOT NULL,
    "conditionTag" "ConditionTag" NOT NULL DEFAULT 'NORMAL',
    "passed" BOOLEAN NOT NULL,
    "relabelRequired" BOOLEAN NOT NULL DEFAULT false,
    "checklist" JSONB NOT NULL DEFAULT '{}',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QcInspection_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "QcInspection_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "QcInspection_unitId_createdAt_idx" ON "QcInspection"("unitId", "createdAt");

-- CreateTable ServiceTicket
CREATE TABLE "ServiceTicket" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "type" "ServiceType" NOT NULL,
    "status" "ServiceTicketStatus" NOT NULL DEFAULT 'OPEN',
    "issueDescription" TEXT NOT NULL,
    "externalVendor" TEXT,
    "resolutionNotes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    CONSTRAINT "ServiceTicket_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ServiceTicket_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ServiceTicket_status_idx" ON "ServiceTicket"("status");
CREATE INDEX "ServiceTicket_unitId_idx" ON "ServiceTicket"("unitId");
