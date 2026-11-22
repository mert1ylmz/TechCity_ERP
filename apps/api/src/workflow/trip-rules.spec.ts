import { canActOnTrip, checkTransition, TRIP_TRANSITIONS, TripAction } from './trip-rules';

describe('sefer durum makinesi', () => {
  it('doğru sırada ilerler: görev → kabul → yola çıkış → tedarikçi → ön kabul → yükleme → teslim → onay → bitiş', () => {
    const chain: TripAction[] = [
      'ACCEPT',
      'DEPART',
      'ARRIVE_SUPPLIER',
      'START_PRE_ACCEPT',
      'FINISH_PRE_ACCEPT',
      'LOAD_AND_LEAVE',
      'ARRIVE_WAREHOUSE',
      'RECEIVER_ACCEPT',
      'FINISH_GOODS_RECEIPT',
    ];
    let status: any = 'ASSIGNED';
    for (const a of chain) {
      expect(checkTransition(a, status)).toBeNull();
      status = TRIP_TRANSITIONS[a].to;
    }
    expect(status).toBe('COMPLETED');
  });

  it('adım atlamaya izin vermez', () => {
    expect(checkTransition('LOAD_AND_LEAVE', 'ASSIGNED')).toMatch(/yapılamaz/);
    expect(checkTransition('RECEIVER_ACCEPT', 'IN_TRANSIT')).toMatch(/yapılamaz/);
  });

  it('ürün okutulmuş (ön kabul başlamış) sefer iptal edilemez', () => {
    expect(checkTransition('CANCEL', 'PRE_ACCEPTING')).not.toBeNull();
    expect(checkTransition('CANCEL', 'EN_ROUTE')).toBeNull();
  });

  it('her adımı yalnızca sorumlu kişi yapabilir', () => {
    const trip = { assignedToId: 'u1', handedOverToId: 'u2' };
    const perms = ['preaccept.write'];
    expect(canActOnTrip('ASSIGNEE', trip, { userId: 'u1', permissions: perms })).toBe(true);
    expect(canActOnTrip('ASSIGNEE', trip, { userId: 'u2', permissions: perms })).toBe(false);
    expect(canActOnTrip('RECEIVER', trip, { userId: 'u2', permissions: perms })).toBe(true);
    expect(canActOnTrip('RECEIVER', trip, { userId: 'u1', permissions: perms })).toBe(false);
    expect(canActOnTrip('RECEIVER', { ...trip, handedOverToId: null }, { userId: 'u2', permissions: perms })).toBe(false);
    expect(canActOnTrip('MANAGER', trip, { userId: 'u3', permissions: ['batch.assign'] })).toBe(true);
    expect(canActOnTrip('MANAGER', trip, { userId: 'u3', permissions: perms })).toBe(false);
  });

  it('çoklu görevli (assigneeIds / receiverIds) izinlerini destekler', () => {
    const trip = {
      assignedToId: 'u1',
      assigneeIds: ['u1', 'u4'],
      handedOverToId: 'u2',
      receiverIds: ['u2', 'u5'],
    };
    const perms = ['receiving.read'];
    expect(canActOnTrip('ASSIGNEE', trip, { userId: 'u4', permissions: perms })).toBe(true);
    expect(canActOnTrip('ASSIGNEE', trip, { userId: 'u9', permissions: perms })).toBe(false);
    expect(canActOnTrip('RECEIVER', trip, { userId: 'u5', permissions: perms })).toBe(true);
    expect(canActOnTrip('RECEIVER', trip, { userId: 'u9', permissions: perms })).toBe(false);
  });
});
