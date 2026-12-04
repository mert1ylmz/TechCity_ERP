import { computeQcGradeLock, gradeLockMessage, isGradeAllowedByLock } from '@techcity/shared';

describe('KK derece kilidi', () => {
  it('kullanıma engel eksik parça → E3, derece tamamen kilitli', () => {
    const lock = computeQcGradeLock({ missing: true, missingBlocksFunction: true });
    expect(lock).toMatchObject({ grade: 'E3', mode: 'EXACT' });
    expect(isGradeAllowedByLock(lock, 'E3')).toBe(true);
    for (const g of ['A', 'D3', 'E', 'E1', 'E4', 'E5']) expect(isGradeAllowedByLock(lock, g)).toBe(false);
    expect(gradeLockMessage(lock)).toContain('Eksik parça kullanıma engel (E3)');
  });

  it('bulgu geri alınınca (parça engel değil) kilit D3 alt sınırına iner', () => {
    const lock = computeQcGradeLock({ missing: true, missingBlocksFunction: false });
    expect(lock).toMatchObject({ grade: 'D3', mode: 'MIN' });
    expect(isGradeAllowedByLock(lock, 'D3')).toBe(true);
    expect(isGradeAllowedByLock(lock, 'D1')).toBe(false); // aynı ailede bulguyu gizleyen alt derece
    expect(isGradeAllowedByLock(lock, 'C')).toBe(false); // daha iyi derece
    expect(isGradeAllowedByLock(lock, 'E5')).toBe(true); // daha ağır aile (ör. kilitli cihaz)
  });

  it('diğer E bulguları da kilitler: elektrik yok E1, kırık engel E2, hurda E4', () => {
    expect(computeQcGradeLock({ powersOn: false })).toMatchObject({ grade: 'E1', mode: 'EXACT' });
    expect(computeQcGradeLock({ damaged: true, damageBlocksFunction: true })).toMatchObject({ grade: 'E2', mode: 'EXACT' });
    expect(computeQcGradeLock({ e4Scrap: true, powersOn: false })).toMatchObject({ grade: 'E4', mode: 'EXACT' });
  });

  it('birden fazla bulguda en ağırı geçerli olur', () => {
    const lock = computeQcGradeLock({ powersOn: false, missing: true, missingBlocksFunction: true, scratch: 'LIGHT' });
    expect(lock.grade).toBe('E3');
  });

  it('işlev görmüyor (E) bulgusu yalnızca aileyi kilitler: E alt dereceleri seçilebilir, D seçilemez', () => {
    const lock = computeQcGradeLock({ functionsProperly: false });
    expect(lock).toMatchObject({ grade: 'E', mode: 'MIN' });
    expect(isGradeAllowedByLock(lock, 'E5')).toBe(true);
    expect(isGradeAllowedByLock(lock, 'D2')).toBe(false);
  });

  it('kutu / çizik bulguları alt sınır koyar; derin çizik D ailesinin alt derecelerine izin verir', () => {
    expect(isGradeAllowedByLock(computeQcGradeLock({ boxStatus: 'DAMAGED', boxDamage: 'MODERATE' }), 'A')).toBe(false);
    expect(isGradeAllowedByLock(computeQcGradeLock({ boxStatus: 'DAMAGED', boxDamage: 'MINIMAL' }), 'A')).toBe(true);
    const deep = computeQcGradeLock({ scratch: 'DEEP' });
    expect(isGradeAllowedByLock(deep, 'D1')).toBe(true);
    expect(isGradeAllowedByLock(deep, 'C')).toBe(false);
  });

  it('bulgu yoksa derece serbest', () => {
    const lock = computeQcGradeLock({ boxStatus: 'INTACT', scratch: 'NONE', powersOn: true, functionsProperly: true });
    expect(lock.mode).toBe('NONE');
    expect(isGradeAllowedByLock(lock, 'D4')).toBe(true);
  });
});
