-- Pazaryeri kargo bildirimi: kendi kargo anlaşmasıyla takip linki ve bildirim hatası
ALTER TABLE "MarketplaceShipment" ADD COLUMN "trackingUrl" TEXT;
ALTER TABLE "MarketplaceShipment" ADD COLUMN "notifyError" TEXT;
