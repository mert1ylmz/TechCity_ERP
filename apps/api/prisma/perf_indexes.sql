-- Sunucu performansı: 60.000+ üründe ILIKE '%...%' ve dizi (array) aramalarını hızlandırmak için PostgreSQL GIN & Trigram indexleri.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_product_name_trgm ON "Product" USING GIN ("name" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_product_model_trgm ON "Product" USING GIN ("model" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_product_tags_gin ON "Product" USING GIN ("tags");

CREATE INDEX IF NOT EXISTS idx_variant_sku_trgm ON "Variant" USING GIN ("sku" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_variant_sku2_trgm ON "Variant" USING GIN ("sku2" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_variant_supplier_code_trgm ON "Variant" USING GIN ("supplierCode" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_product_barcode_code_trgm ON "ProductBarcode" USING GIN ("code" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_equiv_group_altcode_trgm ON "ProductEquivalenceGroup" USING GIN ("altCode" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_trip_assignee_ids_gin ON "PreAcceptTrip" USING GIN ("assigneeIds");
CREATE INDEX IF NOT EXISTS idx_trip_receiver_ids_gin ON "PreAcceptTrip" USING GIN ("receiverIds");
