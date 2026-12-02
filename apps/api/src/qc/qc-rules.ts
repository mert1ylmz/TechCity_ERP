import { LocationType, QcGrade, UnitStatus } from '@prisma/client';

export function canHandoverToQc(status: UnitStatus): boolean {
  return (
    status === 'STAGING' ||
    status === 'RETURN_QUARANTINE' ||
    status === 'SELLABLE' ||
    status === 'SELLABLE_PENDING_PUTAWAY'
  );
}

export function canScanForQc(status: UnitStatus): boolean {
  return status === 'QC_PENDING' || status === 'QC_IN_PROGRESS';
}

export function canCompleteQc(status: UnitStatus): boolean {
  return status === 'QC_IN_PROGRESS';
}

export function canCorrectQc(status: UnitStatus): boolean {
  return status === 'QC_DONE_AWAITING_RELEASE';
}

export function canReleaseFromQc(status: UnitStatus): boolean {
  return status === 'QC_DONE_AWAITING_RELEASE';
}

export function canPutaway(status: UnitStatus): boolean {
  return status === 'SELLABLE_PENDING_PUTAWAY' || status === 'SELLABLE' || status === 'QC_PENDING';
}

export function statusForPutawayLocation(locType: LocationType): UnitStatus {
  if (locType === 'SELLABLE_SHELF') return 'SELLABLE';
  if (locType === 'SERVICE') return 'IN_SERVICE';
  if (locType === 'EXTERNAL_SERVICE') return 'EXTERNAL_SERVICE';
  if (locType === 'SCRAP') return 'SCRAP';
  if (locType === 'RETURN_QUARANTINE') return 'RETURN_QUARANTINE';
  return 'SELLABLE';
}

/** Kalite derecesine göre depo raf kategorisi önerisi (depo personeli son seçimi yapar). */
export function suggestWarehouseCategoryForGrade(grade: QcGrade | null | undefined): string {
  if (!grade) return 'SELLABLE';
  if (grade === 'A' || grade === 'B') return 'SELLABLE';
  if (grade === 'C' || grade.startsWith('D')) return 'OUTLET';
  if (grade === 'E4' || grade === 'E6') return 'SCRAP';
  return 'SERVICE';
}

/**
 * Rafın açıkça tanımlı targetGrade değerini veya raf kodundan (örn. A01 -> A, B01 -> B, SGL-RAF-A01 -> A)
 * beklenen kalite derecesini çıkarır.
 */
export function inferExpectedGradeForLocation(
  locationCode: string,
  targetGrade?: string | null,
): string | null {
  if (targetGrade && targetGrade.trim()) {
    return targetGrade.trim().toUpperCase();
  }
  const cleanCode = (locationCode || '').trim().toUpperCase();
  const match = cleanCode.match(/(?:^|[-_])([ABC]|D[1-5]?|E[1-6]?)[-_]?\d+$/);
  if (match) {
    return match[1];
  }
  return null;
}

export interface GradeCompatibilityResult {
  compatible: boolean;
  expectedGrade: string | null;
  actualGrade: string | null;
  reason?: string;
}

export function checkShelfGradeCompatibility(
  unitGrade: QcGrade | string | null | undefined,
  locationCode: string,
  targetGrade?: string | null,
  warehouseCategory?: string | null,
  locationType?: LocationType | string | null,
): GradeCompatibilityResult {
  const actual = unitGrade ? String(unitGrade).trim().toUpperCase() : null;
  const expected = inferExpectedGradeForLocation(locationCode, targetGrade);

  if (expected && !actual) {
    return {
      compatible: false,
      expectedGrade: expected,
      actualGrade: null,
      reason: `Hedef raf (${locationCode}) "${expected}" kalite derecesi için ayrılmış; kalite derecesi olmayan (KK bekleyen) ürün bu rafa alınamaz.`,
    };
  }

  if (expected && actual && actual !== expected) {
    return {
      compatible: false,
      expectedGrade: expected,
      actualGrade: actual,
      reason: `Hedef raf (${locationCode}) "${expected}" kalite derecesi için ayrılmış, ancak okutulan cihaz "${actual}" kalite derecesinde.`,
    };
  }

  if (actual) {
    const suggestedCat = suggestWarehouseCategoryForGrade(actual as QcGrade);
    const isServiceShelf =
      locationType === 'SERVICE' ||
      locationType === 'EXTERNAL_SERVICE' ||
      warehouseCategory === 'SERVICE';
    const isScrapShelf = locationType === 'SCRAP' || warehouseCategory === 'SCRAP';

    if (isServiceShelf && (actual === 'A' || actual === 'B')) {
      return {
        compatible: false,
        expectedGrade: expected,
        actualGrade: actual,
        reason: `"${actual}" kalite derecesindeki ürün servis rafına (${locationCode}) alınamaz.`,
      };
    }

    if (isScrapShelf && (actual === 'A' || actual === 'B')) {
      return {
        compatible: false,
        expectedGrade: expected,
        actualGrade: actual,
        reason: `"${actual}" kalite derecesindeki ürün hurda rafına (${locationCode}) alınamaz.`,
      };
    }

    if (warehouseCategory === 'SELLABLE' && suggestedCat !== 'SELLABLE') {
      return {
        compatible: false,
        expectedGrade: expected,
        actualGrade: actual,
        reason: `Okutulan cihaz "${actual}" kalite derecesinde (${suggestedCat === 'SERVICE' ? 'Servis' : 'Outlet'} önerilir), ancak seçili raf Sağlam (${warehouseCategory}) kategorisinde.`,
      };
    }

    if (warehouseCategory === 'OUTLET' && (actual === 'A' || suggestedCat === 'SERVICE')) {
      return {
        compatible: false,
        expectedGrade: expected,
        actualGrade: actual,
        reason: `Okutulan cihaz "${actual}" kalite derecesinde, ancak seçili raf OUTLET kategorisindeki depoda.`,
      };
    }
  }

  return {
    compatible: true,
    expectedGrade: expected,
    actualGrade: actual,
  };
}

export interface TransferItemSummaryInput {
  unitStatus: UnitStatus;
  hasAcceptedRelease: boolean;
  hasPendingRelease: boolean;
}

export interface TransferCounts {
  total: number;
  released: number;
  remaining: number;
  pendingRelease: number;
  qcPending: number;
  qcInProgress: number;
  awaitingRelease: number;
}

/**
 * Giriş fişindeki (Depo -> KK) cihazların güncel durumunu ve KALAN adedini hesaplar.
 * Fotoğraftaki "Adet - Teslim Adet = KALAN" hesabının birim/seri bazlı karşılığıdır.
 */
export function computeTransferCounts(items: TransferItemSummaryInput[]): TransferCounts {
  let released = 0;
  let pendingRelease = 0;
  let qcPending = 0;
  let qcInProgress = 0;
  let awaitingRelease = 0;

  for (const item of items) {
    if (item.hasAcceptedRelease) {
      released += 1;
    } else if (item.hasPendingRelease) {
      pendingRelease += 1;
    } else if (item.unitStatus === 'QC_PENDING') {
      qcPending += 1;
    } else if (item.unitStatus === 'QC_IN_PROGRESS') {
      qcInProgress += 1;
    } else if (item.unitStatus === 'QC_DONE_AWAITING_RELEASE') {
      awaitingRelease += 1;
    }
  }

  const total = items.length;
  return {
    total,
    released,
    remaining: Math.max(0, total - released),
    pendingRelease,
    qcPending,
    qcInProgress,
    awaitingRelease,
  };
}
