-- CreateEnum
CREATE TYPE "MarketplaceOrderStatus" AS ENUM ('NEW', 'RESERVED', 'PICKING', 'PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'PARTIAL_CANCELLED', 'STOCK_SHORTAGE');

-- CreateEnum
CREATE TYPE "MarketplacePackageStatus" AS ENUM ('CREATED', 'PICKING', 'PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED');

-- CreateTable
CREATE TABLE "MarketplaceOrder" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "externalOrderId" TEXT NOT NULL,
    "externalOrderNumber" TEXT,
    "status" "MarketplaceOrderStatus" NOT NULL DEFAULT 'NEW',
    "customerSummaryJson" JSONB,
    "totalAmount" DECIMAL(12,2),
    "currency" TEXT NOT NULL DEFAULT 'TRY',
    "orderedAt" TIMESTAMP(3),
    "cargoDeadlineAt" TIMESTAMP(3),
    "rawPayloadJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplacePackage" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "externalPackageId" TEXT NOT NULL,
    "status" "MarketplacePackageStatus" NOT NULL DEFAULT 'CREATED',
    "carrierCode" TEXT,
    "trackingNumber" TEXT,
    "cargoDeadlineAt" TIMESTAMP(3),
    "packedAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplacePackage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceOrderItem" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "packageId" TEXT,
    "listingId" TEXT,
    "variantId" TEXT,
    "externalLineId" TEXT,
    "externalSku" TEXT,
    "externalBarcode" TEXT,
    "productName" TEXT,
    "quantity" INTEGER NOT NULL,
    "cancelledQty" INTEGER NOT NULL DEFAULT 0,
    "unitPrice" DECIMAL(12,2),
    "vatRate" INTEGER NOT NULL DEFAULT 20,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceOrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderUnitAllocation" (
    "id" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "allocatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pickedAt" TIMESTAMP(3),
    "packedAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "OrderUnitAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceOrder_accountId_externalOrderId_key" ON "MarketplaceOrder"("accountId", "externalOrderId");

-- CreateIndex
CREATE INDEX "MarketplaceOrder_accountId_status_idx" ON "MarketplaceOrder"("accountId", "status");

-- CreateIndex
CREATE INDEX "MarketplaceOrder_orderedAt_idx" ON "MarketplaceOrder"("orderedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplacePackage_orderId_externalPackageId_key" ON "MarketplacePackage"("orderId", "externalPackageId");

-- CreateIndex
CREATE INDEX "MarketplacePackage_status_idx" ON "MarketplacePackage"("status");

-- CreateIndex
CREATE INDEX "MarketplaceOrderItem_orderId_idx" ON "MarketplaceOrderItem"("orderId");

-- CreateIndex
CREATE INDEX "MarketplaceOrderItem_packageId_idx" ON "MarketplaceOrderItem"("packageId");

-- CreateIndex
CREATE INDEX "MarketplaceOrderItem_listingId_idx" ON "MarketplaceOrderItem"("listingId");

-- CreateIndex
CREATE INDEX "OrderUnitAllocation_orderItemId_idx" ON "OrderUnitAllocation"("orderItemId");

-- CreateIndex
CREATE INDEX "OrderUnitAllocation_unitId_idx" ON "OrderUnitAllocation"("unitId");

-- AddForeignKey
ALTER TABLE "MarketplaceOrder" ADD CONSTRAINT "MarketplaceOrder_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MarketplaceAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplacePackage" ADD CONSTRAINT "MarketplacePackage_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketplaceOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceOrderItem" ADD CONSTRAINT "MarketplaceOrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketplaceOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceOrderItem" ADD CONSTRAINT "MarketplaceOrderItem_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "MarketplacePackage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceOrderItem" ADD CONSTRAINT "MarketplaceOrderItem_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketplaceListing"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceOrderItem" ADD CONSTRAINT "MarketplaceOrderItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "Variant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderUnitAllocation" ADD CONSTRAINT "OrderUnitAllocation_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "MarketplaceOrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderUnitAllocation" ADD CONSTRAINT "OrderUnitAllocation_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
