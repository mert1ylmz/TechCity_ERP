-- CreateEnum
CREATE TYPE "BatchItemResolution" AS ENUM ('OPEN', 'COMPLETED', 'SHORTAGE', 'SUBSTITUTED');

-- CreateEnum
CREATE TYPE "SubstitutionDecision" AS ENUM ('OFFERED', 'REJECTED', 'ACCEPTED');

-- CreateEnum
CREATE TYPE "UnitReceiptKind" AS ENUM ('PLANNED', 'EXTRA', 'SUBSTITUTE');

-- AlterEnum
ALTER TYPE "UnitStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- AlterTable ProductBarcode
ALTER TABLE "ProductBarcode" ADD COLUMN IF NOT EXISTS "note" TEXT;

-- AlterTable PurchaseBatchItem
ALTER TABLE "PurchaseBatchItem"
  ADD COLUMN IF NOT EXISTS "shortageQty" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "resolutionStatus" "BatchItemResolution" NOT NULL DEFAULT 'OPEN',
  ADD COLUMN IF NOT EXISTS "resolutionNote" TEXT,
  ADD COLUMN IF NOT EXISTS "expectedUnitPrice" DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS "replacesItemId" TEXT,
  ADD COLUMN IF NOT EXISTS "needsProductCard" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable Unit
ALTER TABLE "Unit"
  ADD COLUMN IF NOT EXISTS "receiptKind" "UnitReceiptKind" NOT NULL DEFAULT 'PLANNED',
  ADD COLUMN IF NOT EXISTS "extraNote" TEXT;

-- CreateTable BatchSubstitution
CREATE TABLE IF NOT EXISTS "BatchSubstitution" (
  "id" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "tripId" TEXT,
  "originalItemId" TEXT NOT NULL,
  "offeredVariantId" TEXT,
  "offeredBarcode" TEXT NOT NULL,
  "offeredName" TEXT NOT NULL,
  "originalPrice" DECIMAL(12, 2),
  "offeredPrice" DECIMAL(12, 2),
  "priceDiff" DECIMAL(12, 2),
  "qty" INTEGER NOT NULL DEFAULT 1,
  "decision" "SubstitutionDecision" NOT NULL DEFAULT 'OFFERED',
  "note" TEXT,
  "decidedById" TEXT,
  "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "BatchSubstitution_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PurchaseBatchItem_replacesItemId_idx" ON "PurchaseBatchItem"("replacesItemId");
CREATE INDEX IF NOT EXISTS "BatchSubstitution_batchId_idx" ON "BatchSubstitution"("batchId");
CREATE INDEX IF NOT EXISTS "BatchSubstitution_originalItemId_idx" ON "BatchSubstitution"("originalItemId");
CREATE INDEX IF NOT EXISTS "BatchSubstitution_tripId_idx" ON "BatchSubstitution"("tripId");

-- AddForeignKey
ALTER TABLE "BatchSubstitution"
  ADD CONSTRAINT "BatchSubstitution_originalItemId_fkey"
  FOREIGN KEY ("originalItemId") REFERENCES "PurchaseBatchItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BatchSubstitution"
  ADD CONSTRAINT "BatchSubstitution_offeredVariantId_fkey"
  FOREIGN KEY ("offeredVariantId") REFERENCES "Variant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Trigger güncellemesi: İç kabul öncesi (PRE_ACCEPTED ve goodsReceivedAt IS NULL) aşamada
-- ürün kartı değiştirme / yeniden atama yapılabilsin; İç kabul sonrası yine kilitli kalsın.
CREATE OR REPLACE FUNCTION unit_identity_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW."erpSerial" IS DISTINCT FROM OLD."erpSerial" THEN
    RAISE EXCEPTION 'ERP seri numarası değiştirilemez';
  END IF;
  IF NEW."variantId" IS DISTINCT FROM OLD."variantId" THEN
    IF OLD."goodsReceivedAt" IS NOT NULL OR OLD."status" <> 'PRE_ACCEPTED' THEN
      RAISE EXCEPTION 'İç kabul sonrası cihazın ürün varyantı değiştirilemez';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
