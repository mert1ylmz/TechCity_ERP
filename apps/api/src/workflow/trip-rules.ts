import { TripStatus } from '@prisma/client';

export type TripAction =
  | 'ACCEPT'
  | 'DEPART'
  | 'ARRIVE_SUPPLIER'
  | 'START_PRE_ACCEPT'
  | 'FINISH_PRE_ACCEPT'
  | 'LOAD_AND_LEAVE'
  | 'ARRIVE_WAREHOUSE'
  | 'RECEIVER_ACCEPT'
  | 'FINISH_GOODS_RECEIPT'
  | 'CANCEL';

/** İşlemi kimin yapabileceği: seferin görevlisi, teslim alan depo elemanı veya yönetici (batch.assign). */
export type TripActor = 'ASSIGNEE' | 'RECEIVER' | 'MANAGER';

export interface TripTransition {
  from: TripStatus[];
  to: TripStatus;
  actor: TripActor;
  /** Sunucu saatiyle damgalanacak PreAcceptTrip alanı */
  stampField?:
    | 'acceptedAt'
    | 'departedAt'
    | 'arrivedAtSupplierAt'
    | 'preAcceptStartedAt'
    | 'preAcceptCompletedAt'
    | 'loadedAt'
    | 'arrivedAtWarehouseAt'
    | 'receiverAcceptedAt'
    | 'goodsReceiveCompletedAt';
  label: string;
}

export const TRIP_TRANSITIONS: Record<TripAction, TripTransition> = {
  ACCEPT: { from: ['ASSIGNED'], to: 'ACCEPTED', actor: 'ASSIGNEE', stampField: 'acceptedAt', label: 'Görevi kabul etti' },
  DEPART: { from: ['ACCEPTED'], to: 'EN_ROUTE', actor: 'ASSIGNEE', stampField: 'departedAt', label: 'Yola çıktı' },
  ARRIVE_SUPPLIER: {
    from: ['EN_ROUTE'],
    to: 'AT_SUPPLIER',
    actor: 'ASSIGNEE',
    stampField: 'arrivedAtSupplierAt',
    label: 'Tedarikçi deposuna vardı',
  },
  START_PRE_ACCEPT: {
    from: ['AT_SUPPLIER'],
    to: 'PRE_ACCEPTING',
    actor: 'ASSIGNEE',
    stampField: 'preAcceptStartedAt',
    label: 'Dış kabulü başlattı',
  },
  FINISH_PRE_ACCEPT: {
    from: ['PRE_ACCEPTING'],
    to: 'PRE_ACCEPT_DONE',
    actor: 'ASSIGNEE',
    stampField: 'preAcceptCompletedAt',
    label: 'Dış kabulü bitirdi',
  },
  LOAD_AND_LEAVE: {
    from: ['PRE_ACCEPT_DONE'],
    to: 'IN_TRANSIT',
    actor: 'ASSIGNEE',
    stampField: 'loadedAt',
    label: 'Ürünleri araca yükledi, yola çıktı',
  },
  ARRIVE_WAREHOUSE: {
    from: ['IN_TRANSIT'],
    to: 'HANDED_OVER',
    actor: 'ASSIGNEE',
    stampField: 'arrivedAtWarehouseAt',
    label: 'Tech City deposuna ulaştı, ürünleri teslim etti',
  },
  RECEIVER_ACCEPT: {
    from: ['HANDED_OVER'],
    to: 'RECEIVING',
    actor: 'RECEIVER',
    stampField: 'receiverAcceptedAt',
    label: 'Teslimatı aldığını onayladı',
  },
  FINISH_GOODS_RECEIPT: {
    from: ['RECEIVING'],
    to: 'COMPLETED',
    actor: 'RECEIVER',
    stampField: 'goodsReceiveCompletedAt',
    label: 'İç kabulü tamamladı',
  },
  CANCEL: {
    from: ['ASSIGNED', 'ACCEPTED', 'EN_ROUTE', 'AT_SUPPLIER'],
    to: 'CANCELLED',
    actor: 'MANAGER',
    label: 'Seferi iptal etti',
  },
};

export const TRIP_STATUS_TR: Record<TripStatus, string> = {
  ASSIGNED: 'Görevlendirildi',
  ACCEPTED: 'Görev kabul edildi',
  EN_ROUTE: 'Tedarikçiye gidiyor',
  AT_SUPPLIER: 'Tedarikçi deposunda',
  PRE_ACCEPTING: 'Dış kabul sürüyor',
  PRE_ACCEPT_DONE: 'Dış kabul bitti',
  IN_TRANSIT: 'Yolda (araçta)',
  HANDED_OVER: 'Depoya teslim edildi (onay bekliyor)',
  RECEIVING: 'İç kabul sürüyor',
  COMPLETED: 'Tamamlandı',
  CANCELLED: 'İptal',
};

export interface TripActorContext {
  userId: string;
  permissions: string[];
}

export interface TripPartyIds {
  assignedToId: string;
  assigneeIds?: string[];
  handedOverToId: string | null;
  receiverIds?: string[];
}

/** Bir kullanıcının, verilen aktör rolündeki işlemi yapıp yapamayacağını belirler. */
export function canActOnTrip(actor: TripActor, trip: TripPartyIds, user: TripActorContext): boolean {
  const isAdmin = user.permissions.includes('user.manage');
  if (actor === 'MANAGER') return isAdmin || user.permissions.includes('batch.assign');
  if (actor === 'ASSIGNEE') {
    const assignees = trip.assigneeIds?.length ? trip.assigneeIds : [trip.assignedToId];
    return assignees.includes(user.userId) || isAdmin;
  }
  const receivers = trip.receiverIds?.length
    ? trip.receiverIds
    : trip.handedOverToId
      ? [trip.handedOverToId]
      : [];
  return receivers.includes(user.userId) || isAdmin;
}

/** Geçiş geçerli mi? Geçersizse Türkçe hata metni döner. */
export function checkTransition(action: TripAction, status: TripStatus): string | null {
  const t = TRIP_TRANSITIONS[action];
  if (!t.from.includes(status)) {
    return `Bu işlem şu anki sefer durumunda (${TRIP_STATUS_TR[status]}) yapılamaz`;
  }
  return null;
}
