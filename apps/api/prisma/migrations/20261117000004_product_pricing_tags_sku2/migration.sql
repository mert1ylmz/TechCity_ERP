-- AlterTable
ALTER TABLE "Product"
    ADD COLUMN "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Variant"
    ADD COLUMN "sku2" TEXT,
    ADD COLUMN "supplierCode" TEXT,
    ADD COLUMN "listPrice" DECIMAL(12,2),
    ADD COLUMN "salePrice" DECIMAL(12,2),
    ADD COLUMN "vatRate" INTEGER NOT NULL DEFAULT 20;

-- CreateIndex
CREATE INDEX "Variant_sku2_idx" ON "Variant"("sku2");

-- CreateIndex
CREATE INDEX "Variant_supplierCode_idx" ON "Variant"("supplierCode");
