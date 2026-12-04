-- KK personeli her hücreyi (dış kasa yüzeyleri dahil) "Yok" olarak işaretleyebilir
UPDATE "SchemaPart" SET "allowMissing" = true WHERE "allowMissing" = false;
