import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { ScanBox, ScanFeedback } from './ScanBox';

type Direction = 'HQ_TO_STORE' | 'STORE_TO_HQ';
type TransferStatus =
  | 'DRAFT'
  | 'PREPARING'
  | 'READY'
  | 'HANDOVER_PENDING'
  | 'CARRIER_ACCEPTED'
  | 'DISPATCHED'
  | 'ARRIVED'
  | 'PARTIALLY_RECEIVED'
  | 'RECEIVED'
  | 'CANCELLED';

export const TRANSFER_STATUS_TR: Record<TransferStatus, string> = {
  DRAFT: 'Taslak',
  PREPARING: 'Hazırlanıyor',
  READY: 'Sevkiyata Hazır',
  HANDOVER_PENDING: 'Personel Teslim Alıyor',
  CARRIER_ACCEPTED: 'Personel Teslim Aldı',
  DISPATCHED: 'Yolda',
  ARRIVED: 'Vardı',
  PARTIALLY_RECEIVED: 'Kısmi Teslim Alındı',
  RECEIVED: 'Teslim Alındı',
  CANCELLED: 'İptal',
};

const STEPS: Array<{ status: TransferStatus; label: string }> = [
  { status: 'PREPARING', label: 'Ürünler okutuluyor' },
  { status: 'READY', label: 'Sevkiyata hazır' },
  { status: 'HANDOVER_PENDING', label: 'Personele teslim edildi' },
  { status: 'CARRIER_ACCEPTED', label: 'Personel teslim aldı' },
  { status: 'DISPATCHED', label: 'Yola çıktı' },
  { status: 'ARRIVED', label: 'Vardı' },
  { status: 'RECEIVED', label: 'Okutularak teslim alındı' },
];

const EVENT_TR: Record<string, string> = {
  CREATED: 'Sevkiyat oluşturuldu',
  PREPARE_SCAN: 'Hazırlıkta okutuldu',
  PREPARE_UNSCAN: 'Hazırlıktan çıkarıldı',
  READY: 'Sevkiyata hazır işaretlendi',
  HANDED_TO_CARRIER: 'Personele teslim edildi',
  CARRIER_SCAN: 'Personel okuttu',
  CARRIER_ACCEPTED: 'Personel teslim aldım dedi',
  DEPARTED: 'Yola çıkıldı',
  ARRIVED: 'Varıldı',
  RECEIVE_SCAN: 'Varışta okutuldu',
  PARTIALLY_RECEIVED: 'Kısmi teslim alındı',
  RECEIVED: 'Teslim aldım (tamamı)',
  CANCELLED: 'İptal edildi',
};

function fmt(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
}

const statusBadge = (s: TransferStatus) =>
  s === 'RECEIVED' ? 'ACTIVE' : s === 'CANCELLED' ? 'ARCHIVED' : s === 'PARTIALLY_RECEIVED' ? 'DRAFT' : 'DRAFT';

const originPerm = (d: Direction) => (d === 'HQ_TO_STORE' ? 'store.manage' : 'store.transfer');
const destPerm = (d: Direction) => (d === 'HQ_TO_STORE' ? 'store.transfer' : 'store.manage');

interface TransferRow {
  id: string;
  transferNo: string;
  direction: Direction;
  status: TransferStatus;
  createdAt: string;
  carrierName: string | null;
  request: { requestNo: string } | null;
  counts: { items: number; carrierScanned: number; receiveScanned: number; received: number };
}

interface TransferDetail {
  id: string;
  transferNo: string;
  direction: Direction;
  status: TransferStatus;
  note: string | null;
  store: { id: string; name: string };
  carrierId: string | null;
  createdAt: string;
  createdByName: string | null;
  preparedAt: string | null;
  preparedByName: string | null;
  handedOverAt: string | null;
  handedOverByName: string | null;
  carrierName: string | null;
  carrierAcceptedAt: string | null;
  dispatchedAt: string | null;
  arrivedAt: string | null;
  receivedAt: string | null;
  receivedByName: string | null;
  request: {
    id: string;
    requestNo: string;
    items: Array<{ id: string; ean: string | null; erpSerial: string | null; description: string; quantity: number; prepared: number }>;
  } | null;
  items: Array<{
    id: string;
    erpSerial: string;
    productName: string;
    ean: string;
    qcGrade: string | null;
    preparedAt: string | null;
    preparedByName: string | null;
    carrierScannedAt: string | null;
    carrierScannedByName: string | null;
    receiveScannedAt: string | null;
    receiveScannedByName: string | null;
    receivedAt: string | null;
  }>;
  events: Array<{ id: string; at: string; eventType: string; actorName: string | null; note: string | null; erpSerial: string | null }>;
}

export interface CarrierTask {
  id: string;
  transferNo: string;
  direction: Direction;
  status: TransferStatus;
  store: { id: string; name: string };
  itemCount: number;
  handedOverAt: string | null;
}

interface Loc {
  id: string;
  code: string;
  type?: string;
  warehouse?: { name: string };
}

export function CarrierTaskBanner({ canCarry, onOpen }: { canCarry: boolean; onOpen?: (t: CarrierTask) => void }) {
  const q = useQuery({
    queryKey: ['store-carrier-tasks'],
    queryFn: () => api<CarrierTask[]>('/stores/transfers/mine'),
    enabled: canCarry,
    refetchInterval: 60_000,
  });
  const tasks = q.data ?? [];
  if (!canCarry || tasks.length === 0) return null;
  return (
    <div className="task-banner" role="region" aria-label="Taşıma görevleri">
      <strong>🚚 Taşıma Görevleriniz ({tasks.length})</strong>
      <div className="task-banner-list">
        {tasks.map((t) => (
          <div key={t.id} className="task-banner-item">
            <div>
              <div style={{ fontWeight: 600 }}>
                {t.transferNo} · {t.direction === 'HQ_TO_STORE' ? `TechCity Deposu → ${t.store.name}` : `${t.store.name} → TechCity Deposu`}
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                <strong>{TRANSFER_STATUS_TR[t.status]}</strong> · {t.itemCount} ürün · Teslim: {fmt(t.handedOverAt)}
              </div>
            </div>
            {onOpen && (
              <button type="button" className="primary sm" onClick={() => onOpen(t)}>
                {t.status === 'HANDOVER_PENDING' ? 'Okut & Teslim Al' : t.status === 'CARRIER_ACCEPTED' ? 'Yola Çık' : 'Vardım'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function StoreTransfersPanel({
  store,
  me,
  focusTransferId,
  onFocusTransfer,
}: {
  store: { id: string; name: string; warehouse: { locations: Loc[] } };
  me: { id: string; permissions: string[] };
  focusTransferId: string | null;
  onFocusTransfer: (id: string | null) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useUiFeedback();
  const perms = useMemo(() => new Set(me.permissions), [me.permissions]);
  const can = (p: string) => perms.has(p) || perms.has('user.manage');
  const [showAll, setShowAll] = useState(false);

  const listQ = useQuery({
    queryKey: ['store-flow-transfers', store.id],
    queryFn: () => api<TransferRow[]>(`/stores/${store.id}/flow-transfers`),
    refetchInterval: 30_000,
  });

  const createMut = useMutation({
    mutationFn: (direction: Direction) =>
      api<{ id: string }>(`/stores/${store.id}/flow-transfers`, { method: 'POST', body: JSON.stringify({ direction }) }),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['store-flow-transfers', store.id] });
      onFocusTransfer(t.id);
    },
    onError: (e: Error) => toast(e.message, 'error'),
  });

  if (focusTransferId) {
    return (
      <TransferDetailView
        transferId={focusTransferId}
        store={store}
        me={me}
        can={can}
        onBack={() => onFocusTransfer(null)}
      />
    );
  }

  const rows = (listQ.data ?? []).filter((r) => showAll || !['RECEIVED', 'CANCELLED'].includes(r.status));

  return (
    <section id="store-panel-transfers" role="tabpanel" aria-labelledby="store-tab-transfers" className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <h2>Sevkiyatlar</h2>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: 13, maxWidth: 720 }}>
            Ürünler çıkışta okutulup sevkiyata hazırlanır, götürecek personele teslim edilir; personel okutarak teslim alır, yola çıkar ve
            varır; varış noktasında ürünler tekrar okutularak teslim alınır. Her adım kim / ne zaman olarak kaydedilir.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {can(originPerm('HQ_TO_STORE')) && (
            <button type="button" className="primary" disabled={createMut.isPending} onClick={() => createMut.mutate('HQ_TO_STORE')}>
              + TechCity → {store.name}
            </button>
          )}
          {can(originPerm('STORE_TO_HQ')) && (
            <button type="button" disabled={createMut.isPending} onClick={() => createMut.mutate('STORE_TO_HQ')}>
              + {store.name} → TechCity
            </button>
          )}
        </div>
      </div>

      <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', margin: '12px 0', fontSize: 13 }}>
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
        Tamamlanan ve iptal edilenleri de göster
      </label>

      {listQ.isLoading ? (
        <p className="muted">Yükleniyor…</p>
      ) : rows.length === 0 ? (
        <div className="store-empty">Aktif sevkiyat yok.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Sevkiyat</th>
                <th>Yön</th>
                <th>Durum</th>
                <th style={{ textAlign: 'right' }}>Ürün</th>
                <th>Götüren</th>
                <th>Oluşturma</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="code-pill">{r.transferNo}</span>
                    {r.request && <div className="muted" style={{ fontSize: 12 }}>Talep {r.request.requestNo}</div>}
                  </td>
                  <td>{r.direction === 'HQ_TO_STORE' ? `TechCity → ${store.name}` : `${store.name} → TechCity`}</td>
                  <td><span className={`badge ${statusBadge(r.status)}`}>{TRANSFER_STATUS_TR[r.status]}</span></td>
                  <td className="store-num" style={{ textAlign: 'right' }}>
                    {r.counts.items}
                    {r.counts.received > 0 && r.counts.received < r.counts.items && (
                      <div className="muted" style={{ fontSize: 12 }}>{r.counts.received} teslim alındı</div>
                    )}
                  </td>
                  <td>{r.carrierName ?? '—'}</td>
                  <td>{fmt(r.createdAt)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button type="button" className="sm primary" onClick={() => onFocusTransfer(r.id)}>Aç</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function TransferDetailView({
  transferId,
  store,
  me,
  can,
  onBack,
}: {
  transferId: string;
  store: { id: string; name: string; warehouse: { locations: Loc[] } };
  me: { id: string; permissions: string[] };
  can: (p: string) => boolean;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const { toast, prompt, confirm } = useUiFeedback();
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null);
  const [carrierId, setCarrierId] = useState('');
  const [targetLocationId, setTargetLocationId] = useState('');
  const [receiveNote, setReceiveNote] = useState('');

  const detailQ = useQuery({
    queryKey: ['store-flow-transfer', transferId],
    queryFn: () => api<TransferDetail>(`/stores/transfers/${transferId}/detail`),
    refetchInterval: 15_000,
  });
  const t = detailQ.data;
  const canOrigin = t ? can(originPerm(t.direction)) : false;
  const canDest = t ? can(destPerm(t.direction)) : false;
  const isCarrier = t ? t.carrierId === me.id || me.permissions.includes('user.manage') : false;

  const carriersQ = useQuery({
    queryKey: ['store-carriers'],
    queryFn: () => api<Array<{ id: string; fullName: string }>>('/stores/transfers/carriers'),
    enabled: t?.status === 'READY' && canOrigin,
  });
  const receiving = Boolean(t && canDest && ['DISPATCHED', 'ARRIVED', 'PARTIALLY_RECEIVED'].includes(t.status));
  const hqLocQ = useQuery({
    queryKey: ['store-hq-locations'],
    queryFn: () => api<Loc[]>('/stores/hq-locations'),
    enabled: receiving && t?.direction === 'STORE_TO_HQ',
  });
  const targetLocations: Loc[] = t?.direction === 'HQ_TO_STORE' ? store.warehouse.locations : (hqLocQ.data ?? []);
  const effectiveTarget = targetLocationId || targetLocations[0]?.id || '';

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['store-flow-transfer', transferId] });
    qc.invalidateQueries({ queryKey: ['store-flow-transfers'] });
    qc.invalidateQueries({ queryKey: ['store-carrier-tasks'] });
  };
  const refreshStock = () => {
    qc.invalidateQueries({ queryKey: ['physical-stores'] });
    qc.invalidateQueries({ queryKey: ['store-inventory'] });
    qc.invalidateQueries({ queryKey: ['store-ean-stock'] });
    qc.invalidateQueries({ queryKey: ['store-stock-requests'] });
  };

  const scanMut = useMutation({
    mutationFn: ({ stage, code }: { stage: 'PREPARE' | 'CARRIER' | 'RECEIVE'; code: string }) =>
      api<{ duplicate: boolean; erpSerial: string; productName: string }>(`/stores/transfers/${transferId}/scan`, {
        method: 'POST',
        body: JSON.stringify({ stage, code }),
      }),
    onSuccess: (r) => {
      setFeedback(r.duplicate ? { tone: 'warn', text: `${r.erpSerial} zaten okutuldu.` } : { tone: 'ok', text: `✓ ${r.erpSerial} · ${r.productName}` });
      refresh();
    },
    onError: (e: Error) => setFeedback({ tone: 'error', text: e.message }),
  });

  const step = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) =>
      api(`/stores/transfers/${transferId}/${path}`, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
    onSuccess: (_r, v) => {
      setFeedback(null);
      refresh();
      if (['carrier-accept', 'complete-receive', 'cancel-flow'].includes(v.path)) refreshStock();
    },
    onError: (e: Error) => toast(e.message, 'error'),
  });

  if (detailQ.isLoading || !t) {
    return (
      <section className="card">
        <button type="button" className="sm" onClick={onBack}>← Sevkiyatlar</button>
        <p className="muted">Yükleniyor…</p>
      </section>
    );
  }

  const fromName = t.direction === 'HQ_TO_STORE' ? 'TechCity Deposu' : store.name;
  const toName = t.direction === 'HQ_TO_STORE' ? store.name : 'TechCity Deposu';
  const stepIndex =
    t.status === 'PARTIALLY_RECEIVED' ? 5 : t.status === 'CANCELLED' ? -1 : STEPS.findIndex((s) => s.status === t.status);
  const requested = t.request?.items.reduce((s, l) => s + l.quantity, 0) ?? null;
  const carrierScanned = t.items.filter((i) => i.carrierScannedAt).length;
  const receiveScanned = t.items.filter((i) => i.receiveScannedAt && !i.receivedAt).length;
  const cancellable = canOrigin && ['PREPARING', 'READY', 'HANDOVER_PENDING', 'CARRIER_ACCEPTED'].includes(t.status);

  const markReady = async () => {
    let note: string | undefined;
    if (requested !== null && t.items.length < requested) {
      const v = await prompt({
        title: 'Eksik hazırlık',
        message: `Talep edilen ${requested} adetten ${t.items.length} adet okutuldu. Eksiklik açıklaması:`,
        required: true,
        minLength: 3,
        confirmLabel: 'Sevkiyata Hazır',
      });
      if (!v) return;
      note = v;
    }
    step.mutate({ path: 'ready', body: { note } });
  };

  const cancel = async () => {
    const reason = await prompt({ title: 'Sevkiyatı iptal et', message: 'İptal nedeni:', required: true, minLength: 3, danger: true, confirmLabel: 'İptal Et' });
    if (reason) step.mutate({ path: 'cancel-flow', body: { reason } });
  };

  const completeReceive = async () => {
    const missing = t.items.filter((i) => !i.receiveScannedAt && !i.receivedAt).length;
    if (missing > 0 && !receiveNote.trim()) {
      toast(`${missing} ürün okutulmadı. Eksik teslim için açıklama yazın.`, 'error');
      return;
    }
    if (!(await confirm({ message: `${receiveScanned} ürünü teslim aldığınızı onaylıyor musunuz?`, confirmLabel: 'Teslim Aldım' }))) return;
    step.mutate({ path: 'complete-receive', body: { targetLocationId: effectiveTarget, note: receiveNote.trim() || undefined } });
  };

  const ledger: Array<[string, string | null, string | null]> = [
    ['Oluşturan', t.createdByName, t.createdAt],
    ['Hazırlayan (sevkiyata hazır)', t.preparedByName, t.preparedAt],
    [`${fromName} tarafında teslim eden`, t.handedOverByName, t.handedOverAt],
    ['Götüren personel (teslim aldı)', t.carrierName, t.carrierAcceptedAt],
    ['Yola çıkış', t.carrierName, t.dispatchedAt],
    ['Varış', t.carrierName, t.arrivedAt],
    [`${toName} tarafında teslim alan`, t.receivedByName, t.receivedAt],
  ];

  return (
    <section id="store-panel-transfers" role="tabpanel" aria-labelledby="store-tab-transfers" className="card">
      <button type="button" className="sm" onClick={onBack}>← Sevkiyatlar</button>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '10px 0' }}>
        <div>
          <h2 style={{ margin: 0 }}>
            <span className="code-pill">{t.transferNo}</span> {fromName} → {toName}
          </h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
            {t.request ? `Talep ${t.request.requestNo} · ` : ''}
            {t.items.length} ürün{requested !== null ? ` / ${requested} talep` : ''}
            {t.note ? ` · ${t.note}` : ''}
          </div>
        </div>
        <span className={`badge ${statusBadge(t.status)}`}>{TRANSFER_STATUS_TR[t.status]}</span>
      </div>

      {t.status !== 'CANCELLED' && (
        <ol className="flow-steps" aria-label="Sevkiyat adımları">
          {STEPS.map((s, i) => (
            <li key={s.status} className={i < stepIndex || t.status === 'RECEIVED' ? 'done' : i === stepIndex ? 'current' : ''} aria-current={i === stepIndex ? 'step' : undefined}>
              {s.label}
            </li>
          ))}
        </ol>
      )}

      {/* Aksiyon alanı */}
      {!['RECEIVED', 'CANCELLED'].includes(t.status) && (
        <div className="flow-action">
          {t.status === 'PREPARING' &&
            (canOrigin ? (
              <>
                <ScanBox
                  id="flow-scan-prepare"
                  label={`1. ${fromName}: sevk edilecek ürünlerin ERP seri etiketlerini okutun`}
                  pending={scanMut.isPending}
                  feedback={feedback}
                  onScan={(code) => scanMut.mutate({ stage: 'PREPARE', code })}
                />
                <div className="flow-buttons">
                  <button type="button" className="primary" disabled={t.items.length === 0 || step.isPending} onClick={markReady}>
                    Sevkiyata Hazır ({t.items.length})
                  </button>
                </div>
              </>
            ) : (
              <p className="muted">{fromName} tarafında ürünler okutularak hazırlanıyor.</p>
            ))}

          {t.status === 'READY' &&
            (canOrigin ? (
              <div className="flow-buttons" style={{ alignItems: 'flex-end' }}>
                <div className="field" style={{ minWidth: 260 }}>
                  <label htmlFor="flow-carrier">2. Ürünleri götürecek personel</label>
                  <select id="flow-carrier" value={carrierId} onChange={(e) => setCarrierId(e.target.value)}>
                    <option value="">Personel seçin…</option>
                    {carriersQ.data?.map((u) => (
                      <option key={u.id} value={u.id}>{u.fullName}</option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  className="primary"
                  disabled={!carrierId || step.isPending}
                  onClick={() => step.mutate({ path: 'handover', body: { carrierId } })}
                >
                  Personele Teslim Et
                </button>
                {carriersQ.data?.length === 0 && (
                  <span className="muted" style={{ fontSize: 12 }}>Taşıma yetkisi (store.carry) olan aktif personel yok.</span>
                )}
              </div>
            ) : (
              <p className="muted">Sevkiyata hazır; götürecek personele teslim edilmesi bekleniyor.</p>
            ))}

          {t.status === 'HANDOVER_PENDING' &&
            (isCarrier ? (
              <>
                <ScanBox
                  id="flow-scan-carrier"
                  label={`3. ${t.carrierName ?? 'Personel'}: teslim aldığınız ürünleri okutun (${carrierScanned}/${t.items.length})`}
                  pending={scanMut.isPending}
                  feedback={feedback}
                  onScan={(code) => scanMut.mutate({ stage: 'CARRIER', code })}
                />
                <div className="flow-buttons">
                  <button
                    type="button"
                    className="primary"
                    disabled={carrierScanned < t.items.length || step.isPending}
                    onClick={() => step.mutate({ path: 'carrier-accept' })}
                  >
                    Teslim Aldım
                  </button>
                </div>
              </>
            ) : (
              <p className="muted">
                {t.carrierName} ürünleri okutarak teslim alıyor ({carrierScanned}/{t.items.length}).
              </p>
            ))}

          {t.status === 'CARRIER_ACCEPTED' &&
            (isCarrier ? (
              <div className="flow-buttons">
                <button type="button" className="primary" disabled={step.isPending} onClick={() => step.mutate({ path: 'depart' })}>
                  🚚 Yola Çıktım
                </button>
              </div>
            ) : (
              <p className="muted">{t.carrierName} ürünleri teslim aldı, yola çıkması bekleniyor.</p>
            ))}

          {t.status === 'DISPATCHED' && isCarrier && t.carrierId && (
            <div className="flow-buttons">
              <button type="button" className="primary" disabled={step.isPending} onClick={() => step.mutate({ path: 'arrive' })}>
                📍 {toName} Noktasına Vardım
              </button>
            </div>
          )}

          {t.status === 'DISPATCHED' && !isCarrier && !receiving && <p className="muted">{t.carrierName ?? 'Sevkiyat'} ile yolda.</p>}
          {['ARRIVED', 'PARTIALLY_RECEIVED'].includes(t.status) && !receiving && (
            <p className="muted">{toName} noktasına ulaştı; ürünlerin okutularak teslim alınması bekleniyor.</p>
          )}

          {receiving && (
            <>
              <ScanBox
                id="flow-scan-receive"
                label={`${t.status === 'DISPATCHED' ? '' : '4. '}${toName}: gelen ürünlerin ERP seri etiketlerini okutun (${t.items.filter((i) => i.receiveScannedAt || i.receivedAt).length}/${t.items.length})`}
                pending={scanMut.isPending}
                feedback={feedback}
                onScan={(code) => scanMut.mutate({ stage: 'RECEIVE', code })}
              />
              <div className="flow-buttons" style={{ alignItems: 'flex-end' }}>
                <div className="field" style={{ minWidth: 200 }}>
                  <label htmlFor="flow-target">Hedef raf</label>
                  <select id="flow-target" value={effectiveTarget} onChange={(e) => setTargetLocationId(e.target.value)}>
                    {targetLocations.map((l) => (
                      <option key={l.id} value={l.id}>{l.warehouse ? `${l.warehouse.name} · ${l.code}` : l.code}</option>
                    ))}
                  </select>
                </div>
                <div className="field" style={{ flex: '1 1 220px' }}>
                  <label htmlFor="flow-recv-note">Not (eksik varsa zorunlu)</label>
                  <input id="flow-recv-note" value={receiveNote} onChange={(e) => setReceiveNote(e.target.value)} />
                </div>
                <button type="button" className="primary" disabled={receiveScanned === 0 || !effectiveTarget || step.isPending} onClick={completeReceive}>
                  Teslim Aldım ({receiveScanned})
                </button>
              </div>
            </>
          )}

          {cancellable && (
            <div style={{ marginTop: 10 }}>
              <button type="button" className="sm" onClick={cancel}>Sevkiyatı İptal Et</button>
            </div>
          )}
        </div>
      )}

      {t.request && (
        <>
          <h3 className="flow-h3">Talep Edilen Ürünler · {t.request.requestNo}</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>EAN / ERP Seri</th>
                  <th>Ürün</th>
                  <th style={{ textAlign: 'right' }}>Okutulan / Talep</th>
                </tr>
              </thead>
              <tbody>
                {t.request.items.map((l) => (
                  <tr key={l.id}>
                    <td><span className="code-pill">{l.erpSerial ?? l.ean}</span></td>
                    <td>{l.description}</td>
                    <td className="store-num" style={{ textAlign: 'right', fontWeight: 600, color: l.prepared >= l.quantity ? 'var(--ok)' : undefined }}>
                      {l.prepared} / {l.quantity}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h3 className="flow-h3">Teslim Al / Ver Kayıtları</h3>
      <div className="table-wrap">
        <table>
          <tbody>
            {ledger.map(([label, who, at]) => (
              <tr key={label}>
                <th style={{ width: 260 }}>{label}</th>
                <td>{at ? (who ?? '—') : '—'}</td>
                <td className="store-num">{fmt(at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="flow-h3">Ürünler ({t.items.length})</h3>
      {t.items.length === 0 ? (
        <div className="store-empty">Henüz ürün okutulmadı.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>ERP Seri</th>
                <th>Ürün / EAN</th>
                <th>Hazırlık</th>
                <th>Personel</th>
                <th>Varış</th>
                {t.status === 'PREPARING' && canOrigin && <th />}
              </tr>
            </thead>
            <tbody>
              {t.items.map((i) => (
                <tr key={i.id}>
                  <td><span className="code-pill">{i.erpSerial}</span></td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{i.productName}</div>
                    <div className="muted" style={{ fontSize: 12 }}>EAN {i.ean} · Kalite {i.qcGrade ?? '—'}</div>
                  </td>
                  <ScanCell at={i.preparedAt} by={i.preparedByName} />
                  <ScanCell at={i.carrierScannedAt} by={i.carrierScannedByName} />
                  <ScanCell at={i.receivedAt ?? i.receiveScannedAt} by={i.receiveScannedByName} pendingLabel={i.receiveScannedAt && !i.receivedAt ? 'okutuldu' : undefined} />
                  {t.status === 'PREPARING' && canOrigin && (
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="sm"
                        aria-label={`${i.erpSerial} sevkiyattan çıkar`}
                        onClick={() => step.mutate({ path: `items/${i.id}/unscan` })}
                      >
                        Çıkar
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="flow-h3">Olay Kaydı</h3>
      <div className="table-wrap" style={{ maxHeight: 320, overflow: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th>Zaman</th>
              <th>Kişi</th>
              <th>Olay</th>
              <th>ERP Seri / Not</th>
            </tr>
          </thead>
          <tbody>
            {[...t.events].reverse().map((e) => (
              <tr key={e.id}>
                <td className="store-num">{fmt(e.at)}</td>
                <td>{e.actorName ?? '—'}</td>
                <td>{EVENT_TR[e.eventType] ?? e.eventType}</td>
                <td>
                  {e.erpSerial && <span className="code-pill">{e.erpSerial}</span>} {e.note}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ScanCell({ at, by, pendingLabel }: { at: string | null; by: string | null; pendingLabel?: string }) {
  if (!at) return <td className="muted">—</td>;
  return (
    <td>
      <span style={{ color: 'var(--ok)', fontWeight: 600 }}>✓</span> {by ?? ''}
      <div className="muted" style={{ fontSize: 11.5 }}>{fmt(at)}{pendingLabel ? ` · ${pendingLabel}` : ''}</div>
    </td>
  );
}
