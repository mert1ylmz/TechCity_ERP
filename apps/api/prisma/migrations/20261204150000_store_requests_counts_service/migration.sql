-- CreateEnum
CREATE TYPE "StoreStockRequestStatus" AS ENUM ('OPEN', 'FULFILLED', 'REJECTED', 'CANCELLED');
CREATE TYPE "StoreStockCountStatus" AS ENUM ('SCHEDULED', 'CLOSED', 'CANCELLED');

-- AlterTable
ALTER TABLE "ServiceTicket" ADD COLUMN "sourceStoreId" TEXT;

-- CreateTable
CREATE TABLE "StoreStockRequest" (
    "id" TEXT NOT NULL,
    "requestNo" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "direction" "StoreTransferDirection" NOT NULL,
    "status" "StoreStockRequestStatus" NOT NULL DEFAULT 'OPEN',
    "note" TEXT,
    "requestedById" TEXT,
    "respondedById" TEXT,
    "respondedAt" TIMESTAMP(3),
    "responseNote" TEXT,
    "transferId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StoreStockRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StoreStockRequestItem" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "variantId" TEXT,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "StoreStockRequestItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StoreStockCount" (
    "id" TEXT NOT NULL,
    "countNo" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" "StoreStockCountStatus" NOT NULL DEFAULT 'SCHEDULED',
    "assigneeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "note" TEXT,
    "createdById" TEXT,
    "closedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "expectedCount" INTEGER,
    "missingCount" INTEGER,
    "extraCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StoreStockCount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StoreStockCountEntry" (
    "id" TEXT NOT NULL,
    "countId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "locationId" TEXT,
    "isExpected" BOOLEAN NOT NULL DEFAULT true,
    "scannedById" TEXT,
    "scannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StoreStockCountEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StoreStockRequest_requestNo_key" ON "StoreStockRequest"("requestNo");
CREATE INDEX "StoreStockRequest_storeId_status_idx" ON "StoreStockRequest"("storeId", "status");
CREATE INDEX "StoreStockRequest_status_createdAt_idx" ON "StoreStockRequest"("status", "createdAt");
CREATE INDEX "StoreStockRequestItem_requestId_idx" ON "StoreStockRequestItem"("requestId");
CREATE INDEX "StoreStockRequestItem_variantId_idx" ON "StoreStockRequestItem"("variantId");
CREATE UNIQUE INDEX "StoreStockCount_countNo_key" ON "StoreStockCount"("countNo");
CREATE INDEX "StoreStockCount_storeId_status_idx" ON "StoreStockCount"("storeId", "status");
CREATE INDEX "StoreStockCount_startsAt_idx" ON "StoreStockCount"("startsAt");
CREATE UNIQUE INDEX "StoreStockCountEntry_countId_unitId_key" ON "StoreStockCountEntry"("countId", "unitId");
CREATE INDEX "StoreStockCountEntry_unitId_idx" ON "StoreStockCountEntry"("unitId");
CREATE INDEX "ServiceTicket_sourceStoreId_idx" ON "ServiceTicket"("sourceStoreId");

-- AddForeignKey
ALTER TABLE "ServiceTicket" ADD CONSTRAINT "ServiceTicket_sourceStoreId_fkey" FOREIGN KEY ("sourceStoreId") REFERENCES "PhysicalStore"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "StoreStockRequest" ADD CONSTRAINT "StoreStockRequest_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "PhysicalStore"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StoreStockRequestItem" ADD CONSTRAINT "StoreStockRequestItem_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "StoreStockRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StoreStockRequestItem" ADD CONSTRAINT "StoreStockRequestItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "Variant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "StoreStockCount" ADD CONSTRAINT "StoreStockCount_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "PhysicalStore"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StoreStockCountEntry" ADD CONSTRAINT "StoreStockCountEntry_countId_fkey" FOREIGN KEY ("countId") REFERENCES "StoreStockCount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StoreStockCountEntry" ADD CONSTRAINT "StoreStockCountEntry_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
