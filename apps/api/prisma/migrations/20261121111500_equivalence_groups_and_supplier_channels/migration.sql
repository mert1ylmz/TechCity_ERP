-- CreateSequence for TCH-ALT-001...
CREATE SEQUENCE IF NOT EXISTS alt_code_seq START WITH 1 INCREMENT BY 1;

-- CreateEnum SupplierChannel
DO $$ BEGIN
  CREATE TYPE "SupplierChannel" AS ENUM ('HEPSIBURADA', 'AMAZON', 'TRENDYOL', 'IDEFIX', 'PTTAVM', 'DIRECT_BRAND', 'OTHER');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum EquivalenceGroupStatus
DO $$ BEGIN
  CREATE TYPE "EquivalenceGroupStatus" AS ENUM ('ACTIVE', 'MERGED', 'ARCHIVED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable ProductEquivalenceGroup
CREATE TABLE IF NOT EXISTS "ProductEquivalenceGroup" (
  "id" TEXT NOT NULL,
  "altCode" TEXT NOT NULL,
  "canonicalName" TEXT NOT NULL,
  "masterVariantId" TEXT,
  "unifiedSalePrice" DECIMAL(12,2),
  "allocationStrategy" TEXT NOT NULL DEFAULT 'FIFO',
  "status" "EquivalenceGroupStatus" NOT NULL DEFAULT 'ACTIVE',
  "note" TEXT,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ProductEquivalenceGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable EquivalenceChannelMapping
CREATE TABLE IF NOT EXISTS "EquivalenceChannelMapping" (
  "id" TEXT NOT NULL,
  "groupId" TEXT NOT NULL,
  "channel" "SupplierChannel" NOT NULL,
  "listingBarcode" TEXT,
  "listingSku" TEXT,
  "sourceVariantId" TEXT,
  "note" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "EquivalenceChannelMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable EquivalenceCodeAlias
CREATE TABLE IF NOT EXISTS "EquivalenceCodeAlias" (
  "id" TEXT NOT NULL,
  "oldCode" TEXT NOT NULL,
  "groupId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "EquivalenceCodeAlias_pkey" PRIMARY KEY ("id")
);

-- AlterTable Variant
ALTER TABLE "Variant" ADD COLUMN IF NOT EXISTS "sourceChannel" "SupplierChannel";
ALTER TABLE "Variant" ADD COLUMN IF NOT EXISTS "equivalenceGroupId" TEXT;
ALTER TABLE "Variant" ADD COLUMN IF NOT EXISTS "equivalencePriority" INTEGER NOT NULL DEFAULT 100;

-- AlterTable ProductBarcode
ALTER TABLE "ProductBarcode" ADD COLUMN IF NOT EXISTS "supplierChannel" "SupplierChannel";
ALTER TABLE "ProductBarcode" ADD COLUMN IF NOT EXISTS "supplierName" TEXT;
ALTER TABLE "ProductBarcode" ADD COLUMN IF NOT EXISTS "isAutoAbsorbed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable PurchaseBatch
ALTER TABLE "PurchaseBatch" ADD COLUMN IF NOT EXISTS "supplierChannel" "SupplierChannel" NOT NULL DEFAULT 'OTHER';

-- AlterTable Unit
ALTER TABLE "Unit" ADD COLUMN IF NOT EXISTS "originalBarcodeCode" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ProductEquivalenceGroup_altCode_key" ON "ProductEquivalenceGroup"("altCode");
CREATE INDEX IF NOT EXISTS "ProductEquivalenceGroup_status_idx" ON "ProductEquivalenceGroup"("status");
CREATE INDEX IF NOT EXISTS "ProductEquivalenceGroup_altCode_idx" ON "ProductEquivalenceGroup"("altCode");

CREATE UNIQUE INDEX IF NOT EXISTS "EquivalenceChannelMapping_groupId_channel_key" ON "EquivalenceChannelMapping"("groupId", "channel");
CREATE UNIQUE INDEX IF NOT EXISTS "EquivalenceCodeAlias_oldCode_key" ON "EquivalenceCodeAlias"("oldCode");

CREATE INDEX IF NOT EXISTS "Variant_equivalenceGroupId_idx" ON "Variant"("equivalenceGroupId");
CREATE INDEX IF NOT EXISTS "Variant_sourceChannel_idx" ON "Variant"("sourceChannel");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "EquivalenceChannelMapping"
    ADD CONSTRAINT "EquivalenceChannelMapping_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "ProductEquivalenceGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "EquivalenceCodeAlias"
    ADD CONSTRAINT "EquivalenceCodeAlias_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "ProductEquivalenceGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "Variant"
    ADD CONSTRAINT "Variant_equivalenceGroupId_fkey"
    FOREIGN KEY ("equivalenceGroupId") REFERENCES "ProductEquivalenceGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Backfill existing Unit originalBarcodeCode (temiz orijinal kod)
UPDATE "Unit"
SET "originalBarcodeCode" = "barcodeCode"
WHERE "originalBarcodeCode" IS NULL AND "barcodeCode" IS NOT NULL;

-- Backfill PurchaseBatch supplierChannel from supplierName
UPDATE "PurchaseBatch"
SET "supplierChannel" = CASE
  WHEN "supplierName" ILIKE '%hepsi%' OR "supplierName" ILIKE '%hb%' THEN 'HEPSIBURADA'::"SupplierChannel"
  WHEN "supplierName" ILIKE '%amazon%' OR "supplierName" ILIKE '%amzn%' THEN 'AMAZON'::"SupplierChannel"
  WHEN "supplierName" ILIKE '%trendyol%' THEN 'TRENDYOL'::"SupplierChannel"
  WHEN "supplierName" ILIKE '%idefix%' THEN 'IDEFIX'::"SupplierChannel"
  WHEN "supplierName" ILIKE '%ptt%' THEN 'PTTAVM'::"SupplierChannel"
  ELSE 'OTHER'::"SupplierChannel"
END
WHERE "supplierName" IS NOT NULL AND "supplierChannel" = 'OTHER';
