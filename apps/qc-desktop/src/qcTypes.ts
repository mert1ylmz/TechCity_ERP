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

export const QC_NOTE_MAX_WORDS = 30;

export function countQcWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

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

export type PartIssueStatus = 'SCRATCH' | 'DAMAGED' | 'MISSING';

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
  nextBox: 'INTACT' | 'DAMAGED' | null,
  nextStatuses: Record<string, PartIssueStatus>,
  nextScratch: 'LIGHT' | 'DEEP',
): { syncedTree: QcDecisionTree; grade: string } {
  const vals = Object.values(nextStatuses);
  const hasScratch = vals.includes('SCRATCH');
  const hasDamaged = vals.includes('DAMAGED');
  const hasMissing = vals.includes('MISSING');
  const syncedTree: QcDecisionTree = {
    ...nextTree,
    contentsComplete: !hasMissing,
    hasDamage: hasDamaged || hasScratch,
  };

  const candidates: string[] = ['A'];
  if (nextBox === 'DAMAGED') candidates.push('B');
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
