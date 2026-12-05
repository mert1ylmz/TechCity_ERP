export interface ListingSkuSource {
  externalSku?: string | null;
}

/**
 * Pazaryerine gönderilecek SKU (stockCode / merchantSku):
 * 1. Bu pazaryeri hesabındaki listelemede kayıtlı SKU varsa o kullanılır (pazaryeri ürünü bu kodla tanır).
 * 2. Yoksa EAN barkod kullanılır. ERP'nin kendi kodları (varyant SKU, eşdeğerlik ALT kodu) pazaryerine gönderilmez.
 */
export function resolveMarketplaceSku(
  listing: ListingSkuSource | null | undefined,
  barcode: string | null | undefined,
): string {
  return listing?.externalSku?.trim() || barcode?.trim() || '';
}

/** Listeleme barkodu: kayıtlı pazaryeri barkodu, yoksa doğrulanmış barkod, yoksa ilk barkod. */
export function pickListingBarcode(
  externalBarcode: string | null | undefined,
  barcodes: Array<{ code: string; verified: boolean }> | null | undefined,
): string {
  return (
    externalBarcode?.trim() ||
    barcodes?.find((b) => b.verified)?.code ||
    barcodes?.[0]?.code ||
    ''
  );
}

/** Ürün kartında kanal bazlı saklanan kodların (ProductBarcode.codeType) hangi pazaryerine ait olduğu. */
const CHANNEL_CODE_TYPES: Record<string, string[]> = {
  TRENDYOL: ['TRENDYOL_CODE'],
  HEPSIBURADA: ['HB_SKU'],
  N11: ['N11_CODE'],
  IDEFIX: ['IDEFIX_CODE'],
  AMAZON: ['AMAZON_ASIN', 'AMAZON_FNSKU'],
};

/** Ürün kartına girilmiş, bu pazaryerine ait kod (Hepsiburada SKU, ASIN …). Doğrulanmış olan önceliklidir. */
export function pickChannelCode(
  channel: string | null | undefined,
  barcodes: Array<{ code: string; codeType: string; verified?: boolean }> | null | undefined,
): string {
  const types = CHANNEL_CODE_TYPES[channel ?? ''] ?? [];
  const matches = (barcodes ?? []).filter((b) => types.includes(b.codeType) && b.code?.trim());
  return (matches.find((b) => b.verified) ?? matches[0])?.code.trim() ?? '';
}
