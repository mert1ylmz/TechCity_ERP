-- CreateEnum
CREATE TYPE "QcRequestStatus" AS ENUM ('PENDING', 'ACCEPTED', 'NOT_AVAILABLE', 'CANCELLED');

-- CreateTable
CREATE TABLE IF NOT EXISTS "QcRequest" (
  "id" TEXT NOT NULL,
  "requestNo" TEXT NOT NULL,
  "status" "QcRequestStatus" NOT NULL DEFAULT 'PENDING',
  "requestedById" TEXT NOT NULL,
  "assignedWarehouseUserId" TEXT,
  "productId" TEXT,
  "variantId" TEXT,
  "barcodeCode" TEXT,
  "productName" TEXT NOT NULL,
  "requestedQty" INTEGER NOT NULL DEFAULT 1,
  "note" TEXT,
  "responseNote" TEXT,
  "qcTransferId" TEXT,
  "respondedById" TEXT,
  "respondedAt" TIMESTAMP(3),
  "dismissedByRequester" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "QcRequest_pkey" PRIMARY KEY ("id")
);

-- AlterTable ProcessEvent
ALTER TABLE "ProcessEvent" ADD COLUMN IF NOT EXISTS "qcRequestId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "QcRequest_requestNo_key" ON "QcRequest"("requestNo");
CREATE INDEX IF NOT EXISTS "QcRequest_status_idx" ON "QcRequest"("status");
CREATE INDEX IF NOT EXISTS "QcRequest_requestedById_idx" ON "QcRequest"("requestedById");
CREATE INDEX IF NOT EXISTS "QcRequest_assignedWarehouseUserId_idx" ON "QcRequest"("assignedWarehouseUserId");
CREATE INDEX IF NOT EXISTS "ProcessEvent_qcRequestId_at_idx" ON "ProcessEvent"("qcRequestId", "at");

-- AddForeignKey
ALTER TABLE "QcRequest"
  ADD CONSTRAINT "QcRequest_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "QcRequest"
  ADD CONSTRAINT "QcRequest_variantId_fkey"
  FOREIGN KEY ("variantId") REFERENCES "Variant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "QcRequest"
  ADD CONSTRAINT "QcRequest_qcTransferId_fkey"
  FOREIGN KEY ("qcTransferId") REFERENCES "QcTransfer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ProcessEvent"
  ADD CONSTRAINT "ProcessEvent_qcRequestId_fkey"
  FOREIGN KEY ("qcRequestId") REFERENCES "QcRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
