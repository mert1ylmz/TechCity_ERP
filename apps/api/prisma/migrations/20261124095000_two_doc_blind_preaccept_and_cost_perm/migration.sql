-- AlterTable
ALTER TABLE "PreAcceptTrip" ADD COLUMN IF NOT EXISTS "deliveryMode" TEXT NOT NULL DEFAULT 'SUPPLIER_PICKUP';

-- Mevcut doğrudan iç kabul seferlerini geriye dönük işaretle
UPDATE "PreAcceptTrip"
SET "deliveryMode" = 'DIRECT_WAREHOUSE'
WHERE "destinationName" ILIKE '%Doğrudan%' OR "destinationName" ILIKE '%Kapıda Teslim%';

-- Satın Alma rolüne maliyet / fiyat görme yetkisini ekle; Finans/Ticari'den şimdilik kaldır (Yönetici ve Satın Alma yetkili)
UPDATE "Role"
SET "permissions" = array_append("permissions", 'finance.view_cost')
WHERE "name" = 'Satın Alma' AND NOT ('finance.view_cost' = ANY("permissions"));

UPDATE "Role"
SET "permissions" = array_remove("permissions", 'finance.view_cost')
WHERE "name" = 'Finans/Ticari' AND ('finance.view_cost' = ANY("permissions"));

-- Dış Kabul Görevlisi / Ön Kabul Görevlisi rolünden katalog okuma yetkisini kaldır (kör dış kabul izolasyonu)
UPDATE "Role"
SET "permissions" = array_remove("permissions", 'catalog.read')
WHERE "name" IN ('Dış Kabul Görevlisi', 'Ön Kabul Görevlisi') AND ('catalog.read' = ANY("permissions"));
