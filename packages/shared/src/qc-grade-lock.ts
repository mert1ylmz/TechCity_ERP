/**
 * KK derece kilidi: muayene adımlarındaki bulgular kalite derecesini belirler.
 * Son adımda derece, bulguların gerektirdiğinden daha iyiye (veya aynı ailede başka alt dereceye)
 * çevrilemez; işlevi engelleyen E bulguları dereceyi tamamen kilitler. Dereceyi değiştirmek için
 * ilgili muayene adımına dönüp bulgunun kendisi değiştirilmelidir.
 *
 * Bu dosya web (apps/web/src/utils/qcGradeLock.ts) ve QC masaüstü (apps/qc-desktop/src/qcGradeLock.ts)
 * kopyalarıyla birebir aynı tutulmalıdır.
 */

export interface QcStepFindings {
  boxStatus?: 'INTACT' | 'DAMAGED' | 'MISSING' | null;
  boxDamage?: 'MINIMAL' | 'MODERATE' | 'HEAVY' | null;
  /** Parçalarda çizik var mı; varsa seviyesi */
  scratch?: 'NONE' | 'LIGHT' | 'DEEP';
  /** Kırık / çatlak parça var mı */
  damaged?: boolean;
  damageBlocksFunction?: boolean;
  /** Eksik parça var mı */
  missing?: boolean;
  missingBlocksFunction?: boolean;
  powersOn?: boolean;
  functionsProperly?: boolean;
  /** Tamamen kırık / hurda (E4) işaretlendi mi */
  e4Scrap?: boolean;
}

export type QcGradeLockMode = 'NONE' | 'MIN' | 'EXACT';

export interface QcGradeLock {
  /** Bulguların gerektirdiği derece */
  grade: string;
  mode: QcGradeLockMode;
  /** Dereceyi belirleyen bulgu(lar) */
  reasons: string[];
}

const FAMILY_ORDER = ['A', 'B', 'C', 'D', 'E'];
const family = (g: string) => FAMILY_ORDER.indexOf(g.charAt(0).toUpperCase());

/** Aynı ailede kötüden iyiye bakılmaksızın, bulguların öncelik sırası (yüksek = daha ağır). */
const FINDING_RANK: Record<string, number> = { A: 1, B: 2, C: 3, D: 4, D2: 5, D3: 6, E: 7, E1: 8, E2: 9, E3: 10, E4: 11 };

export function computeQcGradeLock(f: QcStepFindings): QcGradeLock {
  if (f.e4Scrap) return { grade: 'E4', mode: 'EXACT', reasons: ['Tamamen kırık / hurda (E4)'] };

  const found: Array<{ grade: string; reason: string }> = [];
  if (f.boxStatus === 'DAMAGED') {
    if (f.boxDamage === 'HEAVY') found.push({ grade: 'C', reason: 'Kutu ağır hasarlı (C)' });
    else if (f.boxDamage !== 'MINIMAL') found.push({ grade: 'B', reason: 'Kutu hasarlı (B)' });
  } else if (f.boxStatus === 'MISSING') {
    found.push({ grade: 'D', reason: 'Kutu yok (D)' });
  }
  if (f.scratch === 'DEEP') found.push({ grade: 'D', reason: 'Derin çizik (D)' });
  else if (f.scratch === 'LIGHT') found.push({ grade: 'C', reason: 'Hafif çizik (C)' });
  if (f.damaged) {
    found.push(
      f.damageBlocksFunction
        ? { grade: 'E2', reason: 'Kırık/çatlak parça kullanıma engel (E2)' }
        : { grade: 'D2', reason: 'Kırık/çatlak parça kullanıma engel değil (D2)' },
    );
  }
  if (f.missing) {
    found.push(
      f.missingBlocksFunction
        ? { grade: 'E3', reason: 'Eksik parça kullanıma engel (E3)' }
        : { grade: 'D3', reason: 'Eksik parça kullanıma engel değil (D3)' },
    );
  }
  if (f.functionsProperly === false) found.push({ grade: 'E', reason: 'Ürün işlevini yerine getirmiyor (E)' });
  if (f.powersOn === false) found.push({ grade: 'E1', reason: 'Ürün elektrik almıyor (E1)' });

  if (found.length === 0) return { grade: 'A', mode: 'NONE', reasons: [] };
  const worst = found.reduce((w, c) => ((FINDING_RANK[c.grade] ?? 0) > (FINDING_RANK[w.grade] ?? 0) ? c : w));
  const reasons = found.filter((x) => x.grade === worst.grade).map((x) => x.reason);
  // E alt dereceleri (E1–E4) işlevi engelleyen kesin bulgulardır → tam kilit.
  const mode: QcGradeLockMode = worst.grade.startsWith('E') && worst.grade.length > 1 ? 'EXACT' : 'MIN';
  return { grade: worst.grade, mode, reasons };
}

/** Seçilen derece, bulguların kilidiyle uyumlu mu? */
export function isGradeAllowedByLock(lock: QcGradeLock, chosen: string): boolean {
  if (!chosen) return false;
  if (lock.mode === 'NONE') return true;
  if (chosen === lock.grade) return true;
  if (lock.mode === 'EXACT') return false;
  const fc = family(chosen);
  const fl = family(lock.grade);
  if (fc < 0 || fl < 0) return false;
  if (fc > fl) return true;
  // Bulgu yalnızca aileyi belirliyorsa (ör. 'D', 'E') aynı ailenin alt dereceleri seçilebilir.
  return fc === fl && lock.grade.length === 1;
}

export function gradeLockMessage(lock: QcGradeLock): string {
  if (lock.mode === 'NONE') return '';
  const why = lock.reasons.join(', ');
  if (lock.mode === 'EXACT') {
    return `Kalite derecesi muayene bulgusuyla ${lock.grade} olarak kilitlendi (${why}). Değiştirmek için ilgili muayene adımına dönüp bulguyu değiştirin.`;
  }
  return `Muayene bulgusu (${why}) en az ${lock.grade} derecesini gerektiriyor; daha iyi bir derece seçilemez. Değiştirmek için ilgili muayene adımına dönüp bulguyu değiştirin.`;
}
