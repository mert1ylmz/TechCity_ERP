-- CreateEnum
CREATE TYPE "QcTransferStatus" AS ENUM ('PENDING_ACCEPTANCE', 'ACCEPTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "QcReleaseStatus" AS ENUM ('PENDING_ACCEPTANCE', 'ACCEPTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "QcReleaseDecision" AS ENUM ('PUTAWAY', 'SERVICE_INTERNAL', 'SERVICE_EXTERNAL', 'SCRAP');

-- AlterEnum
ALTER TYPE "UnitStatus" ADD VALUE 'QC_DONE_AWAITING_RELEASE';

-- AlterTable
ALTER TABLE "ProcessEvent" ADD COLUMN     "qcReleaseId" TEXT,
ADD COLUMN     "qcTransferId" TEXT,
ADD COLUMN     "unitId" TEXT;

-- AlterTable
ALTER TABLE "QcInspection" ADD COLUMN     "completedAt" TIMESTAMP(3),
ADD COLUMN     "correctionReason" TEXT,
ADD COLUMN     "isCorrection" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "previousInspectionId" TEXT,
ADD COLUMN     "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "grade" DROP NOT NULL,
ALTER COLUMN "passed" SET DEFAULT true;

-- AlterTable
ALTER TABLE "Unit" ADD COLUMN     "qcCompletedAt" TIMESTAMP(3),
ADD COLUMN     "qcCompletedById" TEXT,
ADD COLUMN     "qcStartedAt" TIMESTAMP(3),
ADD COLUMN     "qcStartedById" TEXT;

-- CreateTable
CREATE TABLE "QcTransfer" (
    "id" TEXT NOT NULL,
    "transferNo" TEXT NOT NULL,
    "status" "QcTransferStatus" NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
    "handedOverById" TEXT NOT NULL,
    "handedOverToId" TEXT NOT NULL,
    "handedOverAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "acceptedById" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QcTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QcTransferItem" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,

    CONSTRAINT "QcTransferItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QcRelease" (
    "id" TEXT NOT NULL,
    "releaseNo" TEXT NOT NULL,
    "status" "QcReleaseStatus" NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
    "releasedById" TEXT NOT NULL,
    "receivedById" TEXT NOT NULL,
    "releasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "acceptedById" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QcRelease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QcReleaseItem" (
    "id" TEXT NOT NULL,
    "releaseId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "transferItemId" TEXT,
    "grade" "QcGrade" NOT NULL,
    "notes" TEXT,
    "decision" "QcReleaseDecision" NOT NULL DEFAULT 'PUTAWAY',
    "issueDescription" TEXT,
    "externalVendor" TEXT,

    CONSTRAINT "QcReleaseItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "QcTransfer_transferNo_key" ON "QcTransfer"("transferNo");

-- CreateIndex
CREATE INDEX "QcTransfer_status_idx" ON "QcTransfer"("status");

-- CreateIndex
CREATE INDEX "QcTransfer_handedOverById_idx" ON "QcTransfer"("handedOverById");

-- CreateIndex
CREATE INDEX "QcTransfer_handedOverToId_idx" ON "QcTransfer"("handedOverToId");

-- CreateIndex
CREATE INDEX "QcTransferItem_unitId_idx" ON "QcTransferItem"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "QcTransferItem_transferId_unitId_key" ON "QcTransferItem"("transferId", "unitId");

-- CreateIndex
CREATE UNIQUE INDEX "QcRelease_releaseNo_key" ON "QcRelease"("releaseNo");

-- CreateIndex
CREATE INDEX "QcRelease_status_idx" ON "QcRelease"("status");

-- CreateIndex
CREATE INDEX "QcRelease_releasedById_idx" ON "QcRelease"("releasedById");

-- CreateIndex
CREATE INDEX "QcRelease_receivedById_idx" ON "QcRelease"("receivedById");

-- CreateIndex
CREATE UNIQUE INDEX "QcReleaseItem_transferItemId_key" ON "QcReleaseItem"("transferItemId");

-- CreateIndex
CREATE INDEX "QcReleaseItem_unitId_idx" ON "QcReleaseItem"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "QcReleaseItem_releaseId_unitId_key" ON "QcReleaseItem"("releaseId", "unitId");

-- CreateIndex
CREATE INDEX "ProcessEvent_unitId_at_idx" ON "ProcessEvent"("unitId", "at");

-- CreateIndex
CREATE INDEX "ProcessEvent_qcTransferId_at_idx" ON "ProcessEvent"("qcTransferId", "at");

-- CreateIndex
CREATE INDEX "ProcessEvent_qcReleaseId_at_idx" ON "ProcessEvent"("qcReleaseId", "at");

-- AddForeignKey
ALTER TABLE "QcTransferItem" ADD CONSTRAINT "QcTransferItem_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "QcTransfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QcTransferItem" ADD CONSTRAINT "QcTransferItem_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QcReleaseItem" ADD CONSTRAINT "QcReleaseItem_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "QcRelease"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QcReleaseItem" ADD CONSTRAINT "QcReleaseItem_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QcReleaseItem" ADD CONSTRAINT "QcReleaseItem_transferItemId_fkey" FOREIGN KEY ("transferItemId") REFERENCES "QcTransferItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessEvent" ADD CONSTRAINT "ProcessEvent_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessEvent" ADD CONSTRAINT "ProcessEvent_qcTransferId_fkey" FOREIGN KEY ("qcTransferId") REFERENCES "QcTransfer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessEvent" ADD CONSTRAINT "ProcessEvent_qcReleaseId_fkey" FOREIGN KEY ("qcReleaseId") REFERENCES "QcRelease"("id") ON DELETE SET NULL ON UPDATE CASCADE;
