export const STATUS_TR: Record<string, string> = {
  DRAFT: 'Taslak',
  ACTIVE: 'Aktif',
  PASSIVE: 'Pasif',
  ARCHIVED: 'Arşiv',
};

export const SERIAL_TR: Record<string, string> = {
  NONE: 'Seri takipsiz',
  OPTIONAL: 'İsteğe bağlı seri takipli',
  REQUIRED: 'Zorunlu seri takipli',
};

export const BARCODE_TYPE_TR: Record<string, string> = {
  EAN: 'EAN / GTIN Barkod',
  AMAZON_ASIN: 'Amazon ASIN',
  AMAZON_FNSKU: 'Amazon FNSKU',
  HB_SKU: 'Hepsiburada Kodu',
  TRENDYOL_CODE: 'Trendyol Kodu',
  IDEFIX_CODE: 'idefix Kodu',
  PTTAVM_CODE: 'PTTAVM Kodu',
  INTERNAL: 'İç / Mağaza Kodu',
};

export const BATCH_STATUS_TR: Record<string, string> = {
  OPEN: 'Açık (Kabul Bekliyor)',
  RECEIVING: 'Kabul Sürüyor',
  COMPLETED: 'Tamamlandı',
  CANCELLED: 'İptal',
};

export interface SharedBarcodeRef {
  barcodeId: string;
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  codeType: string;
}

export interface Barcode {
  id: string;
  codeType: string;
  code: string;
  isPrimary: boolean;
  verified: boolean;
  sharedWith?: SharedBarcodeRef[];
}

export interface Variant {
  id: string;
  sku: string;
  name: string;
  status: string;
  attributes: Record<string, string>;
  barcodes: Barcode[];
}

export interface Product {
  id: string;
  name: string;
  model: string | null;
  description: string | null;
  status: string;
  serialPolicy: string;
  needsEnrichment: boolean;
  enrichmentStatus: string;
  version: number;
  brand: { id: string; name: string };
  category: { id: string; name: string };
  variants: Variant[];
}

export interface PurchaseBatch {
  id: string;
  referenceNo: string;
  supplierName: string | null;
  waybillNo: string | null;
  sourceFile: string | null;
  status: string;
  createdAt: string;
  items: {
    id: string;
    barcodeCode: string;
    codeType: string;
    expectedQty: number;
    receivedQty: number;
    variant: {
      id: string;
      sku: string;
      product: { id: string; name: string; status: string; needsEnrichment: boolean };
    };
  }[];
}
