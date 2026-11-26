-- CreateEnum
CREATE TYPE "MarketplaceReturnDecision" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "MarketplaceReturnStatus" AS ENUM ('REQUESTED', 'RECEIVED_AT_WAREHOUSE', 'QC_IN_PROGRESS', 'DECIDED_APPROVED', 'DECIDED_REJECTED', 'CLOSED');

-- CreateTable
CREATE TABLE "MarketplaceReturn" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "orderId" TEXT,
    "externalClaimId" TEXT NOT NULL,
    "externalOrderId" TEXT,
    "claimStatus" TEXT,
    "status" "MarketplaceReturnStatus" NOT NULL DEFAULT 'REQUESTED',
    "decision" "MarketplaceReturnDecision" NOT NULL DEFAULT 'PENDING',
    "reasonCode" TEXT,
    "reasonText" TEXT,
    "decisionNote" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "rawPayloadJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceReturn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceReturnItem" (
    "id" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "orderItemId" TEXT,
    "unitId" TEXT,
    "externalClaimItemId" TEXT,
    "externalSku" TEXT,
    "externalBarcode" TEXT,
    "productName" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "receivedAt" TIMESTAMP(3),
    "receivedById" TEXT,
    "qcGradeAfterReturn" "QcGrade",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceReturnItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceReturn_accountId_externalClaimId_key" ON "MarketplaceReturn"("accountId", "externalClaimId");

-- CreateIndex
CREATE INDEX "MarketplaceReturn_accountId_status_idx" ON "MarketplaceReturn"("accountId", "status");

-- CreateIndex
CREATE INDEX "MarketplaceReturnItem_returnId_idx" ON "MarketplaceReturnItem"("returnId");

-- CreateIndex
CREATE INDEX "MarketplaceReturnItem_unitId_idx" ON "MarketplaceReturnItem"("unitId");

-- AddForeignKey
ALTER TABLE "MarketplaceReturn" ADD CONSTRAINT "MarketplaceReturn_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MarketplaceAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceReturn" ADD CONSTRAINT "MarketplaceReturn_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketplaceOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceReturnItem" ADD CONSTRAINT "MarketplaceReturnItem_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "MarketplaceReturn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceReturnItem" ADD CONSTRAINT "MarketplaceReturnItem_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
