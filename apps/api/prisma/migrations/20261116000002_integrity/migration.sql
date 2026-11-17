-- Veri bütünlüğü korumaları (Prisma ile ifade edilemeyen kurallar)

-- Append-only: denetim izi ve stok hareketleri değiştirilemez / silinemez.
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% tablosu salt-eklemelidir; % işlemi yasak', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_immutable
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER stock_movement_immutable
  BEFORE UPDATE OR DELETE ON "StockMovement"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ERP seri numarası ve ilişkili varyant, oluşturulduktan sonra değiştirilemez.
CREATE OR REPLACE FUNCTION unit_identity_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW."erpSerial" IS DISTINCT FROM OLD."erpSerial" THEN
    RAISE EXCEPTION 'ERP seri numarası değiştirilemez';
  END IF;
  IF NEW."variantId" IS DISTINCT FROM OLD."variantId" THEN
    RAISE EXCEPTION 'Cihazın ürün varyantı değiştirilemez';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER unit_identity_guard
  BEFORE UPDATE ON "Unit"
  FOR EACH ROW EXECUTE FUNCTION unit_identity_immutable();

-- ERP seri formatı: tam 10 hane, 1000000000'dan başlar.
ALTER TABLE "Unit" ADD CONSTRAINT unit_erp_serial_format CHECK ("erpSerial" ~ '^[1-9][0-9]{9}$');
