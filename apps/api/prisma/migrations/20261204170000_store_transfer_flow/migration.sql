-- AlterEnum
ALTER TYPE "StoreTransferStatus" ADD VALUE 'PREPARING';
ALTER TYPE "StoreTransferStatus" ADD VALUE 'READY';
ALTER TYPE "StoreTransferStatus" ADD VALUE 'HANDOVER_PENDING';
ALTER TYPE "StoreTransferStatus" ADD VALUE 'CARRIER_ACCEPTED';
ALTER TYPE "StoreTransferStatus" ADD VALUE 'ARRIVED';
ALTER TYPE "StoreStockRequestStatus" ADD VALUE 'IN_PROGRESS';

-- AlterTable
ALTER TABLE "StoreTransfer"
  ADD COLUMN "requestId" TEXT,
  ADD COLUMN "createdById" TEXT,
  ADD COLUMN "preparedById" TEXT,
  ADD COLUMN "preparedAt" TIMESTAMP(3),
  ADD COLUMN "handedOverById" TEXT,
  ADD COLUMN "handedOverAt" TIMESTAMP(3),
  ADD COLUMN "carrierId" TEXT,
  ADD COLUMN "carrierAcceptedAt" TIMESTAMP(3),
  ADD COLUMN "arrivedAt" TIMESTAMP(3);

ALTER TABLE "StoreTransferItem"
  ADD COLUMN "requestItemId" TEXT,
  ADD COLUMN "preparedAt" TIMESTAMP(3),
  ADD COLUMN "preparedById" TEXT,
  ADD COLUMN "carrierScannedAt" TIMESTAMP(3),
  ADD COLUMN "carrierScannedById" TEXT,
  ADD COLUMN "receiveScannedAt" TIMESTAMP(3),
  ADD COLUMN "receiveScannedById" TEXT;

ALTER TABLE "StoreStockRequestItem"
  ADD COLUMN "ean" TEXT,
  ADD COLUMN "unitId" TEXT;

-- CreateTable
CREATE TABLE "StoreTransferEvent" (
    "id" BIGSERIAL NOT NULL,
    "transferId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT,
    "eventType" TEXT NOT NULL,
    "unitId" TEXT,
    "note" TEXT,
    "data" JSONB,
    CONSTRAINT "StoreTransferEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StoreStockCountScan" (
    "id" BIGSERIAL NOT NULL,
    "countId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT,
    "code" TEXT NOT NULL,
    "unitId" TEXT,
    "result" TEXT NOT NULL,
    CONSTRAINT "StoreStockCountScan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreTransfer_carrierId_status_idx" ON "StoreTransfer"("carrierId", "status");
CREATE INDEX "StoreTransfer_requestId_idx" ON "StoreTransfer"("requestId");
CREATE INDEX "StoreTransferEvent_transferId_at_idx" ON "StoreTransferEvent"("transferId", "at");
CREATE INDEX "StoreStockCountScan_countId_at_idx" ON "StoreStockCountScan"("countId", "at");

-- AddForeignKey
ALTER TABLE "StoreTransfer" ADD CONSTRAINT "StoreTransfer_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "StoreStockRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "StoreTransferEvent" ADD CONSTRAINT "StoreTransferEvent_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "StoreTransfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StoreStockRequestItem" ADD CONSTRAINT "StoreStockRequestItem_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "StoreStockCountScan" ADD CONSTRAINT "StoreStockCountScan_countId_fkey" FOREIGN KEY ("countId") REFERENCES "StoreStockCount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
