-- AlterTable
ALTER TABLE "PurchaseBatch" ADD COLUMN IF NOT EXISTS "isPurchased" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "purchasedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PurchaseBatchItem" ADD COLUMN IF NOT EXISTS "isCancelled" BOOLEAN NOT NULL DEFAULT false;

-- Mevcut aktif/tamamlanmış veya seferi açılmış partileri geriye dönük satın alınmış olarak işaretle
UPDATE "PurchaseBatch"
SET "isPurchased" = true, "purchasedAt" = COALESCE("purchasedAt", "createdAt")
WHERE "stage"::text IN ('PRE_ACCEPTING', 'IN_TRANSIT', 'GOODS_RECEIPT', 'COMPLETED')
   OR EXISTS (SELECT 1 FROM "PreAcceptTrip" t WHERE t."batchId" = "PurchaseBatch"."id");
