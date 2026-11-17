-- CreateEnum
CREATE TYPE "BarcodeType" AS ENUM ('EAN', 'AMAZON_ASIN', 'AMAZON_FNSKU', 'HB_SKU', 'TRENDYOL_CODE', 'IDEFIX_CODE', 'PTTAVM_CODE', 'INTERNAL');

-- CreateEnum
CREATE TYPE "EnrichmentStatus" AS ENUM ('NONE', 'PENDING', 'SUGGESTED', 'APPLIED', 'NOT_FOUND');

-- CreateEnum
CREATE TYPE "PurchaseBatchStatus" AS ENUM ('OPEN', 'RECEIVING', 'COMPLETED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Product"
    ADD COLUMN "needsEnrichment" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "enrichmentStatus" "EnrichmentStatus" NOT NULL DEFAULT 'NONE',
    ADD COLUMN "enrichmentData" JSONB;

-- AlterTable
ALTER TABLE "ProductBarcode"
    ADD COLUMN "codeType" "BarcodeType" NOT NULL DEFAULT 'EAN';

-- DropIndex
DROP INDEX "ProductBarcode_code_key";

-- CreateIndex
CREATE INDEX "Product_needsEnrichment_idx" ON "Product"("needsEnrichment");

-- CreateIndex
CREATE INDEX "ProductBarcode_code_idx" ON "ProductBarcode"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ProductBarcode_variantId_codeType_code_key" ON "ProductBarcode"("variantId", "codeType", "code");

-- CreateTable
CREATE TABLE "PurchaseBatch" (
    "id" TEXT NOT NULL,
    "referenceNo" TEXT NOT NULL,
    "supplierName" TEXT,
    "waybillNo" TEXT,
    "sourceFile" TEXT,
    "status" "PurchaseBatchStatus" NOT NULL DEFAULT 'OPEN',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PurchaseBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseBatchItem" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "barcodeCode" TEXT NOT NULL,
    "codeType" "BarcodeType" NOT NULL DEFAULT 'EAN',
    "expectedQty" INTEGER NOT NULL,
    "receivedQty" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PurchaseBatchItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseBatch_referenceNo_key" ON "PurchaseBatch"("referenceNo");

-- CreateIndex
CREATE INDEX "PurchaseBatch_status_idx" ON "PurchaseBatch"("status");

-- CreateIndex
CREATE INDEX "PurchaseBatchItem_variantId_idx" ON "PurchaseBatchItem"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseBatchItem_batchId_variantId_barcodeCode_key" ON "PurchaseBatchItem"("batchId", "variantId", "barcodeCode");

-- AddForeignKey
ALTER TABLE "PurchaseBatchItem" ADD CONSTRAINT "PurchaseBatchItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PurchaseBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBatchItem" ADD CONSTRAINT "PurchaseBatchItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "Variant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
