-- CreateEnum
CREATE TYPE "MarketplaceInvoiceType" AS ENUM ('E_ARSIV', 'E_FATURA');

-- CreateEnum
CREATE TYPE "MarketplaceInvoiceStatus" AS ENUM ('PENDING', 'ISSUED', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "MarketplaceShipment" (
    "id" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "carrierCode" TEXT,
    "carrierName" TEXT,
    "trackingNumber" TEXT,
    "labelStorageKey" TEXT,
    "labelFormat" TEXT,
    "notifiedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'CREATED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceShipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceInvoice" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "packageId" TEXT,
    "invoiceType" "MarketplaceInvoiceType" NOT NULL DEFAULT 'E_ARSIV',
    "invoiceNumber" TEXT NOT NULL,
    "ettn" TEXT,
    "pdfStorageKey" TEXT,
    "publicUrl" TEXT,
    "status" "MarketplaceInvoiceStatus" NOT NULL DEFAULT 'ISSUED',
    "sentToMarketplaceAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceShipment_packageId_key" ON "MarketplaceShipment"("packageId");

-- CreateIndex
CREATE INDEX "MarketplaceShipment_orderId_idx" ON "MarketplaceShipment"("orderId");

-- CreateIndex
CREATE INDEX "MarketplaceInvoice_orderId_idx" ON "MarketplaceInvoice"("orderId");

-- CreateIndex
CREATE INDEX "MarketplaceInvoice_status_idx" ON "MarketplaceInvoice"("status");

-- AddForeignKey
ALTER TABLE "MarketplaceShipment" ADD CONSTRAINT "MarketplaceShipment_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "MarketplacePackage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceShipment" ADD CONSTRAINT "MarketplaceShipment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketplaceOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceInvoice" ADD CONSTRAINT "MarketplaceInvoice_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketplaceOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
