-- AlterTable Brand
ALTER TABLE "Brand"
  ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "defaultAttributes" JSONB,
  ADD COLUMN IF NOT EXISTS "description" TEXT,
  ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "logoUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "originCountry" TEXT,
  ADD COLUMN IF NOT EXISTS "serviceInfo" TEXT,
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "warrantyMonths" INTEGER,
  ADD COLUMN IF NOT EXISTS "website" TEXT;

-- AlterTable Product
ALTER TABLE "Product"
  ADD COLUMN IF NOT EXISTS "intelReviewPending" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "intelReviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "intelReviewedById" TEXT,
  ADD COLUMN IF NOT EXISTS "intelReviewedByName" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Product_intelReviewPending_idx" ON "Product"("intelReviewPending");

-- Tüm mevcut ürünleri zorunlu seri takipli (REQUIRED) standardına geçir
UPDATE "Product" SET "serialPolicy" = 'REQUIRED' WHERE "serialPolicy" <> 'REQUIRED';
