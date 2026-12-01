import {
  canCompleteQc,
  canCorrectQc,
  canHandoverToQc,
  canPutaway,
  canReleaseFromQc,
  canScanForQc,
  checkShelfGradeCompatibility,
  computeTransferCounts,
  inferExpectedGradeForLocation,
  statusForPutawayLocation,
  suggestWarehouseCategoryForGrade,
} from './qc-rules';

describe('qc-rules', () => {
  it('durum geçiş kurallarını doğru uygular', () => {
    expect(canHandoverToQc('STAGING')).toBe(true);
    expect(canHandoverToQc('RETURN_QUARANTINE')).toBe(true);
    expect(canHandoverToQc('SELLABLE')).toBe(true);
    expect(canHandoverToQc('SELLABLE_PENDING_PUTAWAY')).toBe(true);
    expect(canHandoverToQc('QC_PENDING')).toBe(false);

    expect(canScanForQc('QC_PENDING')).toBe(true);
    expect(canScanForQc('QC_IN_PROGRESS')).toBe(true);
    expect(canScanForQc('STAGING')).toBe(false);

    expect(canCompleteQc('QC_IN_PROGRESS')).toBe(true);
    expect(canCompleteQc('QC_PENDING')).toBe(false);

    expect(canCorrectQc('QC_DONE_AWAITING_RELEASE')).toBe(true);
    expect(canReleaseFromQc('QC_DONE_AWAITING_RELEASE')).toBe(true);
    expect(canReleaseFromQc('QC_IN_PROGRESS')).toBe(false);

    expect(canPutaway('SELLABLE_PENDING_PUTAWAY')).toBe(true);
    expect(canPutaway('SELLABLE')).toBe(true);
    expect(canPutaway('QC_DONE_AWAITING_RELEASE')).toBe(false);
  });

  it('raf türüne göre hedef cihaz durumunu belirler', () => {
    expect(statusForPutawayLocation('SELLABLE_SHELF')).toBe('SELLABLE');
    expect(statusForPutawayLocation('SERVICE')).toBe('IN_SERVICE');
    expect(statusForPutawayLocation('EXTERNAL_SERVICE')).toBe('EXTERNAL_SERVICE');
    expect(statusForPutawayLocation('SCRAP')).toBe('SCRAP');
  });

  it('kısmi çıkışlarda Teslim Adet ve KALAN sayısını doğru hesaplar', () => {
    const counts = computeTransferCounts([
      { unitStatus: 'SELLABLE_PENDING_PUTAWAY', hasAcceptedRelease: true, hasPendingRelease: false },
      { unitStatus: 'SELLABLE', hasAcceptedRelease: true, hasPendingRelease: false },
      { unitStatus: 'QC_DONE_AWAITING_RELEASE', hasAcceptedRelease: false, hasPendingRelease: true },
      { unitStatus: 'QC_IN_PROGRESS', hasAcceptedRelease: false, hasPendingRelease: false },
      { unitStatus: 'QC_PENDING', hasAcceptedRelease: false, hasPendingRelease: false },
    ]);

    expect(counts).toEqual({
      total: 5,
      released: 2,
      remaining: 3,
      pendingRelease: 1,
      qcPending: 1,
      qcInProgress: 1,
      awaitingRelease: 0,
    });
  });

  it('kalite derecesine göre depo kategorisi önerir', () => {
    expect(suggestWarehouseCategoryForGrade('A')).toBe('SELLABLE');
    expect(suggestWarehouseCategoryForGrade('B')).toBe('SELLABLE');
    expect(suggestWarehouseCategoryForGrade('C')).toBe('OUTLET');
    expect(suggestWarehouseCategoryForGrade('D2')).toBe('OUTLET');
    expect(suggestWarehouseCategoryForGrade('E1')).toBe('SERVICE');
  });

  it('raf kodundan veya tanımlı targetGrade üzerinden beklenen kalite derecesini çıkarır ve uyumsuzluğu tespit eder', () => {
    expect(inferExpectedGradeForLocation('A01')).toBe('A');
    expect(inferExpectedGradeForLocation('B01')).toBe('B');
    expect(inferExpectedGradeForLocation('SGL-RAF-A01')).toBe('A');
    expect(inferExpectedGradeForLocation('OUT-RAF-C02')).toBe('C');
    expect(inferExpectedGradeForLocation('GENEL-01', 'B')).toBe('B');

    const okMatch = checkShelfGradeCompatibility('A', 'A01', null, 'SELLABLE');
    expect(okMatch.compatible).toBe(true);

    const mismatch = checkShelfGradeCompatibility('B', 'A01', null, 'SELLABLE');
    expect(mismatch.compatible).toBe(false);
    expect(mismatch.expectedGrade).toBe('A');
    expect(mismatch.actualGrade).toBe('B');

    // A/B kalite ürünleri servis veya hurda rafına alınamaz
    expect(checkShelfGradeCompatibility('A', 'SRV-01', null, 'SERVICE', 'SERVICE').compatible).toBe(false);
    expect(checkShelfGradeCompatibility('A', 'SRV-01', null, 'OUTLET', 'SERVICE').compatible).toBe(false);
    expect(checkShelfGradeCompatibility('A', 'EXT-01', null, 'SELLABLE', 'EXTERNAL_SERVICE').compatible).toBe(false);
    expect(checkShelfGradeCompatibility('B', 'HURDA-01', null, 'SCRAP', 'SCRAP').compatible).toBe(false);

    // E kalite (servis) ürünü Sağlam/Outlet rafına alınamaz, Servis rafına alınabilir
    expect(checkShelfGradeCompatibility('E1', 'A01', null, 'SELLABLE', 'SELLABLE_SHELF').compatible).toBe(false);
    expect(checkShelfGradeCompatibility('E1', 'OUT-01', null, 'OUTLET', 'SELLABLE_SHELF').compatible).toBe(false);
    expect(checkShelfGradeCompatibility('E1', 'SRV-01', null, 'SERVICE', 'SERVICE').compatible).toBe(true);
  });

  it('kalite derecesi olmayan (QC_PENDING) ürünleri genel raflara kabul eder, dereceli raflara almaz', () => {
    expect(checkShelfGradeCompatibility(null, 'KK-BEKLEYEN-01', null, 'STAGING', 'STAGING').compatible).toBe(true);
    expect(checkShelfGradeCompatibility(null, 'A01', null, 'SELLABLE', 'SELLABLE_SHELF').compatible).toBe(false);
    expect(checkShelfGradeCompatibility(null, 'GENEL-01', 'B', 'SELLABLE', 'SELLABLE_SHELF').compatible).toBe(false);
    expect(inferExpectedGradeForLocation('D4-01')).toBe('D4');
    expect(inferExpectedGradeForLocation('E6-02')).toBe('E6');
    expect(suggestWarehouseCategoryForGrade('E4')).toBe('SCRAP');
    expect(suggestWarehouseCategoryForGrade('E1')).toBe('SERVICE');
  });
});
