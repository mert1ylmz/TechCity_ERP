-- AlterTable
ALTER TABLE "Unit"
    ADD COLUMN "purchaseBatchId" TEXT,
    ADD COLUMN "purchaseBatchItemId" TEXT,
    ADD COLUMN "barcodeCode" TEXT;

-- CreateIndex
CREATE INDEX "Unit_purchaseBatchId_idx" ON "Unit"("purchaseBatchId");
