-- Trigger güncellemesi: Kalite Kontrol aşamasında (QC_PENDING, QC_IN_PROGRESS, QC_DONE_AWAITING_RELEASE)
-- aynı ERP seri numaralı cihazın ürün varyantı / EAN / SKU kodu zorunlu yorum ile değiştirilebilsin.
CREATE OR REPLACE FUNCTION unit_identity_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW."erpSerial" IS DISTINCT FROM OLD."erpSerial" THEN
    RAISE EXCEPTION 'ERP seri numarası değiştirilemez';
  END IF;
  IF NEW."variantId" IS DISTINCT FROM OLD."variantId" THEN
    IF NOT (
      (OLD."goodsReceivedAt" IS NULL AND OLD."status" = 'PRE_ACCEPTED')
      OR OLD."status" IN ('QC_PENDING', 'QC_IN_PROGRESS', 'QC_DONE_AWAITING_RELEASE')
    ) THEN
      RAISE EXCEPTION 'İç kabul sonrası cihazın ürün varyantı yalnızca Kalite Kontrol aşamasında değiştirilebilir';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
