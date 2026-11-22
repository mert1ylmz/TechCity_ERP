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
  return status === 'SELLABLE_PENDING_PUTAWAY' || status === 'SELLABLE';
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
  return 'SERVICE';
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
