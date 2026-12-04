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
  RECEIVING: 'Dış Kabul Sürüyor',
  COMPLETED: 'Dış Kabul Tamamlandı',
  CANCELLED: 'İptal',
};

export const BATCH_STAGE_TR: Record<string, string> = {
  IMPORTED: 'Excel Alındı',
  ASSIGNED: 'Yönlendirildi',
  CARD_WORK: 'Kartlar Hazırlanıyor',
  CARDS_DONE: 'Kartlar Tamamlandı',
  PRE_ACCEPT: 'Dış Kabul',
  IN_TRANSIT: 'Yolda (Araçta)',
  GOODS_RECEIVING: 'İç Kabul Sürüyor',
  GOODS_RECEIVED: 'İç Kabul Deposunda',
};

export const TRIP_STATUS_TR: Record<string, string> = {
  ASSIGNED: 'Görevlendirildi',
  ACCEPTED: 'Görev Kabul Edildi',
  EN_ROUTE: 'Tedarikçiye Gidiyor',
  AT_SUPPLIER: 'Tedarikçi Deposunda',
  PRE_ACCEPTING: 'Dış Kabul Sürüyor',
  PRE_ACCEPT_DONE: 'Dış Kabul Bitti',
  IN_TRANSIT: 'Yolda (Araçta)',
  HANDED_OVER: 'Depoya Teslim Edildi (Onay Bekliyor)',
  RECEIVING: 'İç Kabul Sürüyor',
  COMPLETED: 'Tamamlandı',
  CANCELLED: 'İptal',
};

export const DOCUMENT_TYPE_TR: Record<string, string> = {
  WAYBILL: 'İrsaliye',
  INVOICE: 'Fatura',
  EXCEL: 'Excel / CSV',
  PHOTO: 'Fotoğraf',
  OTHER: 'Diğer',
};

export const UNIT_STATUS_TR: Record<string, string> = {
  PRE_ACCEPTED: 'Dış Kabul (Yolda)',
  STAGING: 'İç Kabul Deposunda',
  QC_PENDING: 'QC Bekliyor (KK Teslim Aldı)',
  QC_IN_PROGRESS: 'QC Sürüyor (Eleman Aldı)',
  QC_DONE_AWAITING_RELEASE: 'QC Tamamlandı (Çıkış Bekliyor)',
  IN_SERVICE: 'Serviste',
  AWAITING_PART: 'Parça Bekliyor',
  EXTERNAL_SERVICE: 'Dış Serviste',
  SELLABLE_PENDING_PUTAWAY: 'Rafa Kaldırılacak',
  SELLABLE: 'Satılabilir (Rafta)',
  RESERVED: 'Rezerve',
  PICKED: 'Toplandı',
  PACKED: 'Paketlendi',
  SOLD: 'Satıldı',
  RETURN_QUARANTINE: 'İade Karantina',
  SCRAP: 'Hurda',
  CANCELLED: 'İptal Edildi',
};

export const BATCH_ITEM_RESOLUTION_TR: Record<string, string> = {
  OPEN: 'Bekliyor',
  COMPLETED: 'Tamamlandı',
  SHORTAGE: 'Alınamadı (Eksik)',
  SUBSTITUTED: 'İkame Edildi',
};

export const UNIT_RECEIPT_KIND_TR: Record<string, string> = {
  PLANNED: 'Planlanan',
  EXTRA: 'Manuel olarak eklendi',
  SUBSTITUTE: 'İkame (Muadil)',
};

export const QC_TRANSFER_STATUS_TR: Record<string, string> = {
  PENDING_ACCEPTANCE: 'KK Yöneticisi Onayı Bekliyor',
  ACCEPTED: 'TESLİM EDİLDİ (KK)',
  CANCELLED: 'İptal',
};

export const QC_RELEASE_STATUS_TR: Record<string, string> = {
  PENDING_ACCEPTANCE: 'Depo Yöneticisi Onayı Bekliyor',
  ACCEPTED: 'TESLİM EDİLDİ (Depo)',
  CANCELLED: 'İptal',
};

export const QC_RELEASE_DECISION_TR: Record<string, string> = {
  PUTAWAY: 'Rafa Yönlendir (Dereceye Göre)',
  SERVICE_INTERNAL: 'İç Servis',
  SERVICE_EXTERNAL: 'Dış Servis',
  SCRAP: 'Hurda',
};

export const QC_GRADES = ['A', 'B', 'C', 'D', 'D1', 'D2', 'D3', 'D4', 'D5', 'E', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6'] as const;

/** Personelin seçtiği ana dereceler. D ve E için alt derece seçimi zorunludur. */
export const QC_MAIN_GRADES = ['A', 'B', 'C', 'D', 'E'] as const;

export const QC_SUB_GRADES: Record<'D' | 'E', string[]> = {
  D: ['D1', 'D2', 'D3', 'D4', 'D5'],
  E: ['E1', 'E2', 'E3', 'E4', 'E5', 'E6'],
};

export const QC_GRADE_DESC: Record<string, string> = {
  A: 'Sıfır kutu, her şey sıfır',
  B: 'Kutu hasarlı ama ürün sıfır',
  C: 'Vitrin ürün, kutu yırtığı olabilir, içeriği ufak çizikli',
  D: 'Outlet ürün, sınırlı süre kullanılmış, test edilmiş, bariz test izleri var',
  D1: 'Kullanım izleri var',
  D2: 'Ürünün kırığı/çatlağı var, kullanıma engel değil',
  D3: 'Eksik parça var, kullanıma engel değil',
  D4: 'İkinci el, ağır sararma / ağır kullanım izleri var',
  D5: 'Kutu içeriği farklı / alt model / üst model, satılabilir',
  E: 'Ana işlevini yerine getiremeyen bozuk ürünler',
  E1: 'Bozuk, açılmayan ürünler, elektrik gelmiyor',
  E2: 'Ürünün kırığı/çatlağı var, kullanıma engel',
  E3: 'Eksik parça var, kullanıma engel',
  E4: 'Tamamen kırık / hurda paramparça',
  E5: 'Kilitli ürünler (iCloud kilidi vb.)',
  E6: 'Farklı / sahte / boş ürün, kullanılamaz',
};

export const CONDITION_TAG_TR: Record<string, string> = {
  NORMAL: 'Sağlam Ürün (Sağlam Raf)',
  OUTLET: 'Outlet Ürün (Outlet Rafı)',
  DAMAGED_BOX: 'Kutu Hasarlı (Kutu Hasarlı Raf)',
};

export const SUPPLIER_CHANNEL_TR: Record<string, string> = {
  HEPSIBURADA: 'Hepsiburada',
  AMAZON: 'Amazon',
  TRENDYOL: 'Trendyol',
  IDEFIX: 'idefix',
  PTTAVM: 'PTTAVM',
  DIRECT_BRAND: 'Marka / Distribütör',
  OTHER: 'Diğer Tedarikçi',
};

export const SALES_CHANNEL_TR: Record<string, string> = {
  HEPSIBURADA: 'Hepsiburada',
  AMAZON: 'Amazon',
  TRENDYOL: 'Trendyol',
  IDEFIX: 'idefix',
  PTTAVM: 'PTTAVM',
  PHYSICAL_STORE: 'Fiziksel Mağaza',
  DIRECT_BRAND: 'Marka / Distribütör',
  OTHER: 'Diğer Kanal',
};

export const WAREHOUSE_CATEGORY_TR: Record<string, string> = {
  SELLABLE: 'Sağlam Ürün Deposu',
  OUTLET: 'Outlet Deposu',
  DAMAGED_BOX: 'Kutu Hasarlı Deposu',
  SERVICE: 'Servis Deposu',
  PHYSICAL_STORE: 'Fiziksel Mağaza Deposu',
  GENERAL: 'Genel Depo',
};

export const SERVICE_STATUS_TR: Record<string, string> = {
  OPEN: 'Açık (İç Servis)',
  AWAITING_PART: 'Parça Bekliyor',
  IN_PROGRESS: 'İşlemde',
  EXTERNAL_WAIT: 'Dış Serviste',
  RESOLVED: 'Onarıldı (QC Bekliyor)',
  SCRAP: 'Hurda',
};

export const LOCATION_TYPE_TR: Record<string, string> = {
  STAGING: 'İç Kabul Deposu',
  SELLABLE_SHELF: 'Satış Rafı',
  RETURN_QUARANTINE: 'İade Karantina',
  SERVICE: 'İç Servis',
  EXTERNAL_SERVICE: 'Dış Servis',
  IN_TRANSIT: 'Yolda (Transfer)',
  SCRAP: 'Hurda',
  STORE_BACKROOM: 'Mağaza Arka Depo',
  STORE_SHELF: 'Mağaza Vitrin / Satış Alanı',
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
  supplierChannel?: string | null;
  supplierName?: string | null;
  isAutoAbsorbed?: boolean;
  note?: string | null;
  sharedWith?: SharedBarcodeRef[];
}

export interface EquivalenceChannelMapping {
  id: string;
  groupId: string;
  channel: string;
  listingBarcode: string | null;
  listingSku: string | null;
  sourceVariantId: string | null;
  note: string | null;
}

export interface EquivalenceGroupRef {
  id: string;
  altCode: string;
  canonicalName: string;
  status: string;
  masterVariantId?: string | null;
  unifiedSalePrice?: number | string | null;
  allocationStrategy?: string;
  channelMappings?: EquivalenceChannelMapping[];
}

export interface StageBucketCounts {
  preAccepted: number;
  staging: number;
  qc: number;
  pendingPutaway: number;
  sellable: number;
  service: number;
  reserved: number;
  sold: number;
  returnQuarantine: number;
  scrap: number;
  total: number;
}

export interface EquivalenceUnitSummary {
  id: string;
  erpSerial: string;
  originalBarcodeCode: string | null;
  barcodeCode: string | null;
  status: string;
  qcGrade: string | null;
  warehouseName: string | null;
  warehouseCategory: string | null;
  locationCode: string | null;
  purchaseBatchId: string | null;
  purchaseBatchRef: string | null;
  goodsReceivedAt: string | null;
  qcCompletedAt: string | null;
  createdAt: string;
}

export interface EquivalenceMemberSummary {
  variantId: string;
  productId: string;
  productName: string;
  brandName: string;
  imageUrl: string | null;
  sku: string;
  sourceChannel: string | null;
  equivalencePriority: number;
  primaryBarcode: string | null;
  barcodes: { id: string; code: string; codeType: string; isPrimary: boolean; verified: boolean; supplierChannel?: string | null; isAutoAbsorbed?: boolean }[];
  stageCounts: StageBucketCounts;
  shelfBreakdown: {
    warehouseName: string;
    warehouseCategory: string;
    locationCode: string;
    count: number;
    grades: Record<string, number>;
  }[];
  units: EquivalenceUnitSummary[];
}

export interface EquivalenceGroupDetail {
  group: {
    id: string;
    altCode: string;
    canonicalName: string;
    masterVariantId: string | null;
    unifiedSalePrice: number | null;
    allocationStrategy: string;
    status: string;
    note: string | null;
    aliases: { id: string; oldCode: string; createdAt: string }[];
    createdAt: string;
    updatedAt: string;
  };
  channelMappings: EquivalenceChannelMapping[];
  totalsByStage: StageBucketCounts;
  sellableByWarehouseCategory: Record<string, number>;
  totalPhysical: number;
  totalSellable: number;
  isOutOfStock: boolean;
  members: EquivalenceMemberSummary[];
}

export interface StockSummary {
  physical: number; // Depoda fiziksel adet
  sellable: number; // Satılabilir rafta olan adet
  expected: number; // Alım partisinden beklenen adet
  total: number;    // Toplam
}

export interface Variant {
  id: string;
  sku: string;
  sku2?: string | null;
  supplierCode?: string | null;
  sourceChannel?: string | null;
  equivalenceGroupId?: string | null;
  equivalencePriority?: number;
  equivalenceGroup?: EquivalenceGroupRef | null;
  name: string;
  listPrice?: number | string | null;
  salePrice?: number | string | null;
  vatRate: number;
  status: string;
  attributes: Record<string, string>;
  barcodes: Barcode[];
  stock?: StockSummary;
}

export interface ReadinessCheckItem {
  id: string;
  label: string;
  passed: boolean;
  hint?: string;
}

export interface MarketplaceReadinessResult {
  score: number;
  isReady: boolean;
  checks: ReadinessCheckItem[];
  missingCount: number;
}

export interface CategoryNode {
  id: string;
  name: string;
  parentId?: string | null;
  parent?: CategoryNode | null;
}

export interface Brand {
  id: string;
  name: string;
  logoUrl?: string | null;
  originCountry?: string | null;
  warrantyMonths?: number | null;
  serviceInfo?: string | null;
  website?: string | null;
  description?: string | null;
  defaultAttributes?: Record<string, string> | null;
  isActive?: boolean;
  _count?: { products: number };
}

export interface Product {
  id: string;
  name: string;
  model: string | null;
  description: string | null;
  imageUrl?: string | null;
  images?: string[];
  sourceUrl?: string | null;
  tags: string[];
  status: string;
  archiveReason?: string | null;
  serialPolicy: string;
  hasGoodsReceivedUnits?: boolean;
  canDeleteBeforeGoodsReceipt?: boolean;
  needsEnrichment: boolean;
  intelReviewPending?: boolean;
  intelReviewedAt?: string | null;
  intelReviewedByName?: string | null;
  pixaReviewPending?: boolean;
  pixaReviewedAt?: string | null;
  pixaReviewedByName?: string | null;
  enrichmentStatus: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  brand: Brand;
  category: CategoryNode;
  categoryPath?: string[];
  variants: Variant[];
  stock?: StockSummary;
  readiness?: MarketplaceReadinessResult;
  equivalenceGroupSummary?: {
    id: string;
    altCode: string;
    canonicalName: string;
    memberCount: number;
    totalPhysical: number;
    totalSellable: number;
    isOutOfStock: boolean;
  } | null;
  equivalenceDetail?: EquivalenceGroupDetail | null;
  intakeSummary?: {
    extraCount: number;
    substituteCount: number;
    shortageCount: number;
    needsProductCard: boolean;
    extraUnits?: {
      id: string;
      erpSerial: string;
      barcodeCode: string | null;
      extraNote: string | null;
      status: string;
      purchaseBatchId: string | null;
      referenceNo: string | null;
      preAcceptedAt: string | null;
      goodsReceivedAt: string | null;
    }[];
    substituteUnits?: {
      id: string;
      erpSerial: string;
      barcodeCode: string | null;
      extraNote: string | null;
      status: string;
      purchaseBatchId: string | null;
      referenceNo: string | null;
      preAcceptedAt: string | null;
      goodsReceivedAt: string | null;
    }[];
    batchNotes?: {
      id: string;
      batchId: string;
      referenceNo: string;
      expectedQty: number;
      receivedQty: number;
      goodsReceivedQty: number;
      shortageQty: number;
      resolutionStatus: string;
      resolutionNote: string | null;
      replacesItemId: string | null;
      needsProductCard: boolean;
      substitutions: {
        id: string;
        offeredBarcode: string;
        offeredName: string;
        originalPrice: number | null;
        offeredPrice: number | null;
        priceDiff: number | null;
        qty: number;
        decision: 'OFFERED' | 'REJECTED' | 'ACCEPTED';
        note: string | null;
      }[];
    }[];
  };
}

export interface PersonRef {
  id: string;
  name: string;
}

export interface PurchaseBatch {
  id: string;
  referenceNo: string;
  supplierName: string | null;
  waybillNo: string | null;
  sourceFile: string | null;
  status: string;
  stage?: string;
  createdAt: string;
  assignedAt?: string | null;
  assignmentAcceptedAt?: string | null;
  cardWorkStartedAt?: string | null;
  cardWorkCompletedAt?: string | null;
  purchasedBy?: PersonRef | null;
  assignedTo?: PersonRef | null;
  trips?: {
    id: string;
    status: string;
    statusLabel: string;
    destinationName: string;
    assignedTo: PersonRef | null;
  }[];
  items: {
    id: string;
    barcodeCode: string;
    codeType: string;
    expectedQty: number;
    receivedQty: number;
    goodsReceivedQty?: number;
    variant: {
      id: string;
      sku: string;
      product: { id: string; name: string; status: string; needsEnrichment: boolean; categoryPath?: string[] };
    };
  }[];
}

/** Boşlukları temizler; 0 ile başlayan 14 haneli EAN/GTIN kodlarında baştaki 0'ı keserek 13 haneye dönüştürür. */
export function normalizeBarcode(raw: string): string {
  const cleaned = raw.replace(/[\s\r\n\t]/g, '');
  return /^0\d{13}$/.test(cleaned) ? cleaned.slice(1) : cleaned;
}

export function detectSupplierChannelClient(raw?: string | null): string {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return 'OTHER';
  if (/hepsi|\bhb\b|hbcv|hbv0/i.test(s)) return 'HEPSIBURADA';
  if (/amazon|amzn|\bb0[a-z0-9]{8}\b|\bx00[a-z0-9]{7}\b/i.test(s)) return 'AMAZON';
  if (/trendyol|\bty\b/i.test(s)) return 'TRENDYOL';
  if (/idefix/i.test(s)) return 'IDEFIX';
  if (/ptt/i.test(s)) return 'PTTAVM';
  if (/distrib|yetkili|resmi|marka/i.test(s)) return 'DIRECT_BRAND';
  return 'OTHER';
}
