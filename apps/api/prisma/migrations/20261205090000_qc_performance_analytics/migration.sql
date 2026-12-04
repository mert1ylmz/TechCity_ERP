-- CreateEnum
CREATE TYPE "QcReworkSource" AS ENUM ('MARKETPLACE_RETURN', 'CORRECTION', 'MANUAL');

-- CreateEnum
CREATE TYPE "QcReworkReason" AS ENUM ('CUSTOMER_PREFERENCE', 'NEW_FAULT', 'MISSING_PART', 'WRONG_PRODUCT_INFO', 'WRONG_GRADE', 'UNREPORTED_DEFECT', 'OTHER');

-- CreateEnum
CREATE TYPE "QcResponsibilityType" AS ENUM ('STAFF', 'CUSTOMER', 'PRODUCT', 'PART_WAREHOUSE', 'UNDETERMINED');

-- CreateEnum
CREATE TYPE "QcReworkVerification" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED');

-- AlterTable
ALTER TABLE "QcInspection" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "categoryId" TEXT;

-- CreateTable
CREATE TABLE "QcShiftSchedule" (
    "id" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "week" JSONB NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QcShiftSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QcCategoryTargetHistory" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "targetMinutes" INTEGER,
    "durationType" TEXT NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QcCategoryTargetHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QcRework" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "inspectionId" TEXT,
    "reworkInspectionId" TEXT,
    "source" "QcReworkSource" NOT NULL,
    "reason" "QcReworkReason" NOT NULL DEFAULT 'OTHER',
    "responsibilityType" "QcResponsibilityType" NOT NULL DEFAULT 'UNDETERMINED',
    "responsibleUserId" TEXT,
    "verification" "QcReworkVerification" NOT NULL DEFAULT 'PENDING',
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "outcome" TEXT,
    "note" TEXT,
    "reworkAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QcRework_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QcShiftSchedule_effectiveFrom_idx" ON "QcShiftSchedule"("effectiveFrom");

-- CreateIndex
CREATE INDEX "QcCategoryTargetHistory_categoryId_effectiveFrom_idx" ON "QcCategoryTargetHistory"("categoryId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "QcRework_unitId_idx" ON "QcRework"("unitId");

-- CreateIndex
CREATE INDEX "QcRework_inspectionId_idx" ON "QcRework"("inspectionId");

-- CreateIndex
CREATE INDEX "QcRework_responsibleUserId_verification_idx" ON "QcRework"("responsibleUserId", "verification");

-- CreateIndex
CREATE INDEX "QcRework_reworkAt_idx" ON "QcRework"("reworkAt");

-- CreateIndex
CREATE INDEX "QcInspection_inspectorId_startedAt_idx" ON "QcInspection"("inspectorId", "startedAt");

-- AddForeignKey
ALTER TABLE "QcRework" ADD CONSTRAINT "QcRework_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: muayene anındaki kategori (mevcut kayıtlar için ürünün güncel kategorisi)
UPDATE "QcInspection" qi
SET "categoryId" = p."categoryId"
FROM "Unit" u
JOIN "Variant" v ON v."id" = u."variantId"
JOIN "Product" p ON p."id" = v."productId"
WHERE qi."unitId" = u."id" AND qi."categoryId" IS NULL;

-- Backfill: mevcut kategori hedefleri, geçmiş raporlarda da geçerli kabul edilen ilk sürüm olarak yazılır
INSERT INTO "QcCategoryTargetHistory" ("id", "categoryId", "targetMinutes", "durationType", "effectiveFrom", "createdAt")
SELECT gen_random_uuid()::text, c."id", c."qcTargetMinutes", 'ACTIVE', TIMESTAMP '2000-01-01 00:00:00', CURRENT_TIMESTAMP
FROM "Category" c
WHERE c."qcTargetMinutes" IS NOT NULL;

-- Backfill: etiketli iade sınıflandırmaları → tekrar işlem kaydı (doğrulama bekler)
INSERT INTO "QcRework" ("id", "unitId", "source", "reason", "responsibilityType", "responsibleUserId", "verification", "note", "reworkAt", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, sm."unitId", 'MARKETPLACE_RETURN',
       CASE WHEN sm."note" LIKE '[QC_OVERSIGHT]%' THEN 'UNREPORTED_DEFECT'::"QcReworkReason" ELSE 'CUSTOMER_PREFERENCE'::"QcReworkReason" END,
       CASE WHEN sm."note" LIKE '[QC_OVERSIGHT]%' THEN 'STAFF'::"QcResponsibilityType" ELSE 'CUSTOMER'::"QcResponsibilityType" END,
       u."qcCompletedById", 'PENDING', sm."note", sm."at", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "StockMovement" sm
JOIN "Unit" u ON u."id" = sm."unitId"
WHERE sm."type" = 'RETURN_IN' AND (sm."note" LIKE '[QC_OVERSIGHT]%' OR sm."note" LIKE '[CUSTOMER_PREFERENCE]%');
