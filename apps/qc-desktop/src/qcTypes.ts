export interface PersonRef {
  id: string;
  name: string;
  fullName?: string;
}

export interface TransferRow {
  id: string;
  transferNo: string;
  status: string;
  handedOverAt?: string | null;
  acceptedAt?: string | null;
  handedOverBy?: PersonRef | null;
  handedOverTo?: PersonRef | null;
  items: Array<{
    id: string;
    unitId: string;
    erpSerial: string;
    barcodeCode: string;
    productName: string;
  }>;
}

export interface QueueUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  status: string;
  isPriorityQc?: boolean;
  qcGrade: string | null;
  qcNotes: string | null;
  qcStartedAt?: string | null;
  qcCompletedAt?: string | null;
  warrantyNumber?: string | null;
  warrantyRequired?: boolean;
  inspectorName?: string | null;
  categoryPath?: string[];
  qcStartedBy?: { id: string; name: string } | null;
  qcCompletedBy?: { id: string; name: string } | null;
  latestTransfer?: {
    id: string;
    transferNo: string;
    handedOverAt?: string | null;
    acceptedAt?: string | null;
    handedOverByName?: string | null;
    acceptedByName?: string | null;
  } | null;
  pendingRelease?: {
    id: string;
    releaseNo: string;
    releasedAt?: string | null;
    releasedByName?: string | null;
    receivedByName?: string | null;
  } | null;
  variant: {
    sku: string;
    product: { id: string; name: string; model?: string | null; categoryId?: string | null; brandId?: string | null };
    barcodes: Array<{ code: string }>;
  };
}

export interface ReleaseRow {
  id: string;
  releaseNo: string;
  status: string;
  releasedAt: string;
  acceptedAt?: string | null;
  note?: string | null;
  releasedBy?: { id: string; name: string } | null;
  receivedBy?: { id: string; name: string } | null;
  itemCount: number;
  items?: Array<{ id: string; unitId: string; erpSerial: string; productName: string; grade?: string | null }>;
}

export interface ReturnRow {
  id: string;
  transferNo: string;
  status: string;
  note?: string | null;
  createdAt: string;
  acceptedAt?: string | null;
  fromUserId?: string;
  toUserId?: string;
  fromName: string;
  toName: string;
  items: Array<{
    unitId: string;
    erpSerial: string;
    unitStatus?: string;
    productName: string;
    locationCode?: string | null;
  }>;
}

export interface CheckpointTemplate {
  id: string;
  title: string;
  productId?: string | null;
  categoryId: string | null;
  brandId: string | null;
  isActive: boolean;
}

export interface ReassignVariantHit {
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  model: string | null;
  imageUrl: string | null;
  primaryBarcode: string;
  barcodes: string[];
}

export interface StaffMember {
  id: string;
  fullName: string;
  roles: string[];
}

export type SampleLevel = 'INSUFFICIENT' | 'PRELIMINARY' | 'RELIABLE';
export type OthersComparisonStatus = 'SUFFICIENT' | 'INSUFFICIENT_STAFF' | 'INSUFFICIENT_PRODUCTS' | 'NO_DATA';

/** GET /qc/my-performance — yalnızca oturum sahibinin verisi + anonim kategori ortalamaları. */
export interface MyPerformance {
  period: { days: number; from: string | null; to: string };
  today: {
    shiftStart: string | null;
    shiftEnd: string | null;
    openUnitCount: number;
    overnightUnits: Array<{ erpSerial: string; productName: string; startedAt: string }>;
  };
  summary: {
    completedCount: number;
    averageActiveSeconds: number | null;
    medianActiveSeconds: number | null;
    sampleLevel: SampleLevel;
    todayCompletedCount: number;
    todayAverageActiveSeconds: number | null;
    quality: {
      available: boolean;
      reworkRate: number | null;
      firstPassRate: number | null;
      verifiedStaffErrorCount: number | null;
    };
  };
  categories: Array<{
    categoryId: string;
    categoryName: string;
    categoryPath: string[];
    myCompletedCount: number;
    myAverageActiveSeconds: number | null;
    myMedianActiveSeconds: number | null;
    mySampleLevel: SampleLevel;
    othersAverageActiveSeconds: number | null;
    othersMedianActiveSeconds: number | null;
    differencePercent: number | null;
    comparisonAvailable: boolean;
    comparisonStatus: OthersComparisonStatus;
    targetMinutes: number | null;
    withinTargetPct: number | null;
  }>;
  weeklyTrend: Array<{ weekStart: string; completedCount: number; avgActiveSeconds: number | null }>;
  rules: { minOtherStaff: number; minOtherProducts: number; minSample: number; reliableSample: number };
}

export type TabKey = 'inspect' | 'inventory' | 'customerReturns';

export interface CustomerReturnImage {
  id: string;
  url: string;
  createdAt: string;
}

/** Personelin muayene ettiği cihazlardan müşteri iadesi gelenler */
export interface CustomerReturnRow {
  id: string;
  returnId: string;
  productName: string;
  barcode: string | null;
  erpSerial: string | null;
  sku: string | null;
  unitStatus: string | null;
  qcGrade: string | null;
  claimId: string;
  orderNo: string | null;
  channel: string | null;
  reasonCode: string | null;
  reasonText: string | null;
  decisionNote: string | null;
  returnStatus: string;
  decision: string;
  receivedAt: string | null;
  createdAt: string;
  images: CustomerReturnImage[];
}

export interface QcMaterialRequestRow {
  id: string;
  productName: string;
  barcodeCode?: string | null;
  requestedQty: number;
  status: string;
  note?: string | null;
  responseNote?: string | null;
  createdAt: string;
  requestedBy?: { id: string; fullName: string } | null;
  warehouseUser?: { id: string; fullName: string } | null;
}

export interface QcConsumableItem {
  id: string;
  code: string;
  name: string;
  unit: string;
  quantity: number;
}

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
  PENDING_ACCEPTANCE: 'Teslim Onayı Bekliyor',
  ACCEPTED: 'Teslim Alındı',
  CANCELLED_TRANSFER: 'İptal Edildi',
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

export const QC_GRADES = [
  'A',
  'B',
  'C',
  'D',
  'D1',
  'D2',
  'D3',
  'D4',
  'D5',
  'E',
  'E1',
  'E2',
  'E3',
  'E4',
  'E5',
  'E6',
] as const;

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

export const GRADE_STYLE_MAP: Record<string, { bg: string; color: string; border: string }> = {
  A: { bg: '#ecfdf5', color: '#047857', border: '#10b981' },
  B: { bg: '#eff6ff', color: '#1d4ed8', border: '#3b82f6' },
  C: { bg: '#fefce8', color: '#a16207', border: '#eab308' },
  D: { bg: '#fff7ed', color: '#c2410c', border: '#f97316' },
  D1: { bg: '#fff7ed', color: '#c2410c', border: '#f97316' },
  D2: { bg: '#fff7ed', color: '#c2410c', border: '#f97316' },
  D3: { bg: '#fff7ed', color: '#c2410c', border: '#f97316' },
  D4: { bg: '#fff7ed', color: '#9a3412', border: '#ea580c' },
  D5: { bg: '#fff7ed', color: '#9a3412', border: '#ea580c' },
  E: { bg: '#fef2f2', color: '#b91c1c', border: '#ef4444' },
  E1: { bg: '#fef2f2', color: '#b91c1c', border: '#ef4444' },
  E2: { bg: '#fef2f2', color: '#b91c1c', border: '#ef4444' },
  E3: { bg: '#fef2f2', color: '#b91c1c', border: '#ef4444' },
  E4: { bg: '#fef2f2', color: '#991b1b', border: '#dc2626' },
  E5: { bg: '#fef2f2', color: '#991b1b', border: '#dc2626' },
  E6: { bg: '#fef2f2', color: '#991b1b', border: '#dc2626' },
};

export const QC_NOTE_MAX_CHARS = 30;

export const CLIENT_WARRANTY_PATTERNS: RegExp[] = [
  /robot\s*s[üu]p[üu]rge/i,
  /roborock|dreame|roomba|viomi|ecovacs|deebot|vacuum[\s-]*mop/i,
  /mutfak|blender|mikser|air[\s-]*fryer|frit[öo]z|tost\s*makine|[çc]ay\s*makine|kettle|su\s*[ıi]s[ıi]t[ıi]c[ıi]|do[ğg]ray[ıi]c[ıi]|rondo|ekmek\s*k[ıi]zartma|waffle|f[ıi]r[ıi]n|mikrodalga|ocak|davlumbaz/i,
  /kahve\s*makine|espresso|t[üu]rk\s*kahvesi|filtre\s*kahve|kaps[üu]l\s*kahve|barista|delonghi|nespresso|tchibo|arzum\s*okka|karaca\s*hat[ıi]r/i,
  /bilgisayar|laptop|notebook|ultrabook|macbook|masa[üu]st[üu]|all[\s-]*in[\s-]*one|mini\s*pc|monit[öo]r|ekran\s*kart[ıi]|anakart|i[şs]lemci|\bimac\b|mac\s*mini|mac\s*studio|chromebook|thinkpad|ideapad|zenbook|vivobook|legion|victus|omen|pavilion|inspiron|latitude|\bxps\b|predator|\bpc\b/i,
];

export interface WarrantyCheckUnit {
  warrantyRequired?: boolean;
  categoryPath?: string[];
  variant: {
    product: {
      name: string;
    };
  };
}

export function checkUnitWarrantyRequired(unit?: WarrantyCheckUnit | null): boolean {
  if (!unit) return false;
  if (unit.warrantyRequired !== undefined) return Boolean(unit.warrantyRequired);
  const hay = [unit.variant.product.name, ...(unit.categoryPath ?? [])].join(' ');
  return CLIENT_WARRANTY_PATTERNS.some((rx) => rx.test(hay));
}

export type PartIssueStatus = 'SCRATCH' | 'CRACKED' | 'DAMAGED' | 'MISSING';

export type BoxStatus = 'INTACT' | 'DAMAGED' | 'MISSING';

export type BoxDamageLevel = 'MINIMAL' | 'MODERATE' | 'HEAVY';

export type SchemaPartType = 'CHASSIS_ANGLE' | 'ACCESSORY_CONSUMABLE' | 'SPARE_PART';

export type CellCondition = 'INTACT' | 'SCRATCH' | 'CRACKED' | 'DAMAGED';

export type CellStatus = 'INTACT' | 'SCRATCH' | 'CRACKED' | 'DAMAGED' | 'MISSING';

export interface CellDecision {
  partId: string;
  status: CellStatus;
  scratchLevel?: 'LIGHT' | 'DEEP' | null;
  blocksFunction?: boolean | null;
  decidedAt: number;
}

export interface DerivedCellFindings {
  scratchLevel: 'LIGHT' | 'DEEP';
  damageBlocksFunction: boolean;
  missingBlocksFunction: boolean;
}

export interface QcDecisionTree {
  contentsComplete: boolean;
  missingPartNote: string;
  missingBlocksFunction: boolean;
  hasDamage: boolean;
  damagedPartNote: string;
  damageBlocksFunction: boolean;
  powersOn: boolean;
  functionsProperly: boolean;
}

export const DEFAULT_QC_TREE: QcDecisionTree = {
  contentsComplete: true,
  missingPartNote: '',
  missingBlocksFunction: false,
  hasDamage: false,
  damagedPartNote: '',
  damageBlocksFunction: false,
  powersOn: true,
  functionsProperly: true,
};

export const GRADE_RANK: Record<string, number> = {
  A: 1,
  B: 2,
  C: 3,
  D: 4,
  D2: 5,
  D3: 6,
  E: 7,
  E1: 8,
  E2: 9,
  E3: 10,
  E4: 11,
};

export function computeGradeFromSteps(
  nextTree: QcDecisionTree,
  nextBox: BoxStatus | null,
  nextStatuses: Record<string, PartIssueStatus>,
  nextScratch: 'LIGHT' | 'DEEP',
  nextBoxDamage?: BoxDamageLevel | null,
): { syncedTree: QcDecisionTree; grade: string } {
  const vals = Object.values(nextStatuses);
  const hasScratch = vals.includes('SCRATCH');
  const hasDamaged = vals.includes('DAMAGED') || vals.includes('CRACKED');
  const hasMissing = vals.includes('MISSING');
  const syncedTree: QcDecisionTree = {
    ...nextTree,
    contentsComplete: !hasMissing,
    hasDamage: hasDamaged || hasScratch,
  };

  const candidates: string[] = ['A'];
  if (nextBox === 'DAMAGED') {
    if (nextBoxDamage === 'HEAVY') candidates.push('C');
    else if (nextBoxDamage === 'MINIMAL') candidates.push('A');
    else candidates.push('B');
  } else if (nextBox === 'MISSING') {
    candidates.push('D');
  }
  if (hasScratch) candidates.push(nextScratch === 'DEEP' ? 'D' : 'C');
  if (hasDamaged) candidates.push(syncedTree.damageBlocksFunction ? 'E2' : 'D2');
  if (hasMissing) candidates.push(syncedTree.missingBlocksFunction ? 'E3' : 'D3');
  if (!syncedTree.functionsProperly) candidates.push('E');
  if (!syncedTree.powersOn) candidates.push('E1');

  const worstGrade = candidates.reduce(
    (worst, cur) => ((GRADE_RANK[cur] ?? 0) > (GRADE_RANK[worst] ?? 0) ? cur : worst),
    'A',
  );
  return { syncedTree, grade: worstGrade };
}

export function formatDuration(sec: number | null | undefined): string {
  if (!sec || sec <= 0) return '—';
  const total = Math.round(sec);
  if (total < 60) return `${total} sn`;
  if (total < 3600) {
    const m = Math.floor(total / 60);
    const s = total % 60;
    return s > 0 && m < 10 ? `${m} dk ${s} sn` : `${m} dk`;
  }
  const h = Math.floor(total / 3600);
  const m = Math.round((total % 3600) / 60);
  return m > 0 ? `${h} sa ${m} dk` : `${h} sa`;
}

export function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function fmtShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function initials(name?: string | null): string {
  if (!name) return 'KK';
  return (
    name
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join('') || 'KK'
  );
}
