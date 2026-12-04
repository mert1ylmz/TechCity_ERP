import { FormEvent, Fragment, useDeferredValue, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { EanGroup, EanGroupUnit, EanStockResponse, EanStockTable } from './EanStockTable';
import { ScanBox, ScanFeedback } from './ScanBox';

function fmt(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
}

interface UnitBrief {
  id: string;
  erpSerial: string;
  qcGrade?: string | null;
  variant?: { sku: string; product: { name: string } } | null;
}

// ───────── Servis kaydı ─────────

interface VendorBrief {
  id: string;
  name: string;
  brand: string;
  contactName: string | null;
  phone: string | null;
  city: string | null;
}

interface StoreTicket {
  id: string;
  ticketNo: string | null;
  status: string;
  issueDescription: string;
  resolutionNotes: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  createdByName: string | null;
  brand: string | null;
  externalVendor: string | null;
  vendor: VendorBrief | null;
  suggestedVendor: VendorBrief | null;
  unit: UnitBrief & { status: string };
  dispatches: Array<{
    dispatchNo: string;
    status: 'PREPARED' | 'IN_TRANSIT' | 'DELIVERED' | 'COMPLETED' | 'CANCELLED';
    createdAt: string;
    internalHandoverAt: string | null;
    deliveredAt: string | null;
    deliveredToPerson: string | null;
    carrierName: string | null;
    vendor: { name: string } | null;
  }>;
}

const TICKET_STATUS_TR: Record<string, string> = {
  OPEN: 'Açık',
  AWAITING_PART: 'Parça Bekliyor',
  IN_PROGRESS: 'İşlemde',
  EXTERNAL_WAIT: 'Yetkili Servis Sürecinde',
  RESOLVED: 'Çözüldü',
  SCRAP: 'Hurda',
};

/** Servis kaydının süreçteki konumu (kayıt durumu + son servis sevk formu). */
function serviceStage(t: StoreTicket): { label: string; tone: 'ACTIVE' | 'DRAFT' | 'ARCHIVED' } {
  if (t.status === 'RESOLVED') return { label: 'Çözüldü, servis süreci kapandı', tone: 'ACTIVE' };
  if (t.status === 'SCRAP') return { label: 'Hurdaya ayrıldı', tone: 'ARCHIVED' };
  const d = t.dispatches.find((x) => x.status !== 'CANCELLED');
  if (d?.status === 'COMPLETED') return { label: 'Yetkili servisten döndü', tone: 'DRAFT' };
  if (d?.status === 'DELIVERED') return { label: 'Yetkili serviste', tone: 'DRAFT' };
  if (d?.status === 'IN_TRANSIT') return { label: 'Yetkili servise götürülüyor', tone: 'DRAFT' };
  if (d?.status === 'PREPARED') return { label: 'Servis sevk formu hazır, depoda bekliyor', tone: 'DRAFT' };
  if (t.status === 'AWAITING_PART') return { label: 'Parça bekleniyor', tone: 'DRAFT' };
  if (t.status === 'IN_PROGRESS') return { label: 'Teknik serviste işlemde', tone: 'DRAFT' };
  if (t.status === 'EXTERNAL_WAIT') return { label: 'Yetkili servise gönderilmeyi bekliyor', tone: 'DRAFT' };
  return { label: 'Kayıt açıldı, Teknik Servis değerlendirmesi bekleniyor', tone: 'DRAFT' };
}

function VendorCell({ t }: { t: StoreTicket }) {
  const v = t.vendor ?? t.suggestedVendor;
  if (!v) {
    return <span className="muted">{t.externalVendor ?? (t.brand ? `${t.brand} için tanımlı yetkili servis yok` : '—')}</span>;
  }
  return (
    <div>
      <div style={{ fontWeight: 500 }}>
        {v.name}
        {!t.vendor && <span className="muted" style={{ fontSize: 11.5 }}> (önerilen)</span>}
      </div>
      <div className="muted" style={{ fontSize: 12 }}>
        {[v.contactName, v.phone, v.city].filter(Boolean).join(' · ') || '—'}
      </div>
    </div>
  );
}

export function StoreServicePanel({ storeId, canCreate }: { storeId: string; canCreate: boolean }) {
  const qc = useQueryClient();
  const { toast } = useUiFeedback();
  const [serial, setSerial] = useState('');
  const [issue, setIssue] = useState('');
  const [err, setErr] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  const ticketsQ = useQuery({
    queryKey: ['store-service-tickets', storeId],
    queryFn: () => api<StoreTicket[]>(`/stores/${storeId}/service-tickets`),
    refetchInterval: 60_000,
  });

  const createMut = useMutation({
    mutationFn: () =>
      api<{ ticketNo: string; externalVendor: string | null }>(`/stores/${storeId}/service-tickets`, {
        method: 'POST',
        body: JSON.stringify({ erpSerial: serial.trim(), issueDescription: issue.trim() }),
      }),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['store-service-tickets', storeId] });
      qc.invalidateQueries({ queryKey: ['service-tickets'] });
      setSerial('');
      setIssue('');
      setErr('');
      toast(`Servis kaydı açıldı: ${t.ticketNo}${t.externalVendor ? ` · ${t.externalVendor}` : ''}`, 'success');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!serial.trim()) return setErr('Cihazın ERP seri numarasını okutun.');
    if (issue.trim().length < 3) return setErr('Servis nedenini (arıza / şikâyet) yazın.');
    setErr('');
    createMut.mutate();
  };

  return (
    <section id="store-panel-service" role="tabpanel" aria-labelledby="store-tab-service" className="card">
      <h2>Servis Kayıtları</h2>
      <p className="muted" style={{ margin: '4px 0 12px', fontSize: 13 }}>
        Mağaza stoğundaki cihaz için servis kaydı açın. Ürünün markasına ait yetkili servis otomatik eşleştirilir; kaydın Teknik Servis ve
        yetkili servis sürecindeki durumu buradan izlenir.
      </p>

      {canCreate && (
        <form onSubmit={submit} style={{ display: 'grid', gap: 10, maxWidth: 560, marginBottom: 18 }}>
          {err && <div className="error" role="alert">{err}</div>}
          <div className="field">
            <label htmlFor="svc-serial">Cihaz ERP Seri No</label>
            <input id="svc-serial" autoComplete="off" value={serial} onChange={(e) => setSerial(e.target.value)} placeholder="ERP seri etiketini okutun" />
          </div>
          <div className="field">
            <label htmlFor="svc-issue">Servis Nedeni (arıza / şikâyet)</label>
            <textarea id="svc-issue" rows={3} value={issue} onChange={(e) => setIssue(e.target.value)} />
          </div>
          <div>
            <button type="submit" className="primary" disabled={createMut.isPending}>
              {createMut.isPending ? 'Açılıyor…' : 'Servis Kaydı Aç'}
            </button>
          </div>
        </form>
      )}

      {ticketsQ.isLoading ? (
        <p className="muted">Yükleniyor…</p>
      ) : (ticketsQ.data?.length ?? 0) === 0 ? (
        <div className="store-empty">Bu mağazadan açılmış servis kaydı yok.</div>
      ) : (
        <div className="table-wrap">
          <table className="ean-stock-table">
            <thead>
              <tr>
                <th>Kayıt No / Açılış</th>
                <th>Ürün / Marka</th>
                <th>Açan</th>
                <th>Neden</th>
                <th>Yetkili Servis</th>
                <th>Süreç Durumu</th>
              </tr>
            </thead>
            <tbody>
              {ticketsQ.data!.map((t) => {
                const stage = serviceStage(t);
                const isOpen = openId === t.id;
                return (
                  <Fragment key={t.id}>
                    <tr className={`ean-row${isOpen ? ' open' : ''}`} onClick={() => setOpenId(isOpen ? null : t.id)} style={{ cursor: 'pointer' }}>
                      <td>
                        <button
                          type="button"
                          className="ean-toggle"
                          aria-expanded={isOpen}
                          aria-label={`${t.ticketNo ?? 'Kayıt'} süreç adımlarını ${isOpen ? 'gizle' : 'göster'}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenId(isOpen ? null : t.id);
                          }}
                        >
                          <span aria-hidden="true" className="ean-chevron">▸</span>
                          <span className="code-pill">{t.ticketNo ?? '—'}</span>
                        </button>
                        <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>{fmt(t.createdAt)}</div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 500 }}>{t.unit.variant?.product.name ?? '—'}</div>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {t.brand ?? 'Marka yok'} · Seri {t.unit.erpSerial}
                        </div>
                      </td>
                      <td>{t.createdByName ?? '—'}</td>
                      <td style={{ maxWidth: 240 }}>{t.issueDescription}</td>
                      <td><VendorCell t={t} /></td>
                      <td>
                        <span className={`badge ${stage.tone}`}>{TICKET_STATUS_TR[t.status] ?? t.status}</span>
                        <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>{stage.label}</div>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="ean-detail-row">
                        <td colSpan={6}>
                          <ServiceTimeline t={t} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ServiceTimeline({ t }: { t: StoreTicket }) {
  const d = t.dispatches.find((x) => x.status !== 'CANCELLED');
  const steps: Array<{ label: string; at: string | null; detail: string }> = [
    { label: 'Kayıt açıldı', at: t.createdAt, detail: `${t.createdByName ?? '—'} · ${t.issueDescription}` },
    { label: 'Servis sevk formu', at: d?.createdAt ?? null, detail: d ? `${d.dispatchNo} · ${d.vendor?.name ?? ''}` : 'Henüz oluşturulmadı' },
    { label: 'Depodan çıkış (şirket içi teslim)', at: d?.internalHandoverAt ?? null, detail: d?.carrierName ? `Götüren: ${d.carrierName}` : '' },
    { label: 'Yetkili servise teslim', at: d?.deliveredAt ?? null, detail: d?.deliveredToPerson ? `Teslim alan: ${d.deliveredToPerson}` : '' },
    {
      label: t.status === 'SCRAP' ? 'Hurdaya ayrıldı' : 'Sonuç',
      at: t.closedAt,
      detail: t.resolutionNotes ?? (t.closedAt ? TICKET_STATUS_TR[t.status] : 'Süreç devam ediyor'),
    },
  ];
  return (
    <ol className="service-timeline">
      {steps.map((s) => (
        <li key={s.label} className={s.at ? 'done' : ''}>
          <div style={{ fontWeight: 600 }}>{s.label}</div>
          <div className="muted" style={{ fontSize: 12 }}>
            {s.at ? fmt(s.at) : 'Bekliyor'}
            {s.detail ? ` · ${s.detail}` : ''}
          </div>
        </li>
      ))}
    </ol>
  );
}

// ───────── Ürün talebi (EAN veya ERP seri ile) ─────────

type Direction = 'HQ_TO_STORE' | 'STORE_TO_HQ';

interface RequestRow {
  code: string;
  quantity: string;
  kind?: 'EAN' | 'SERIAL';
  label?: string;
  available?: number;
}

interface StockRequest {
  id: string;
  requestNo: string;
  direction: Direction;
  status: 'OPEN' | 'IN_PROGRESS' | 'FULFILLED' | 'REJECTED' | 'CANCELLED';
  note: string | null;
  responseNote: string | null;
  createdAt: string;
  requestedById: string | null;
  requestedByName: string | null;
  respondedByName: string | null;
  transfer: { id: string; transferNo: string; status: string } | null;
  items: Array<{ id: string; ean: string | null; erpSerial: string | null; description: string; quantity: number }>;
}

const REQ_STATUS_TR: Record<StockRequest['status'], string> = {
  OPEN: 'Bekliyor',
  IN_PROGRESS: 'Hazırlanıyor / Sevkiyatta',
  FULFILLED: 'Teslim Alındı',
  REJECTED: 'Reddedildi',
  CANCELLED: 'İptal',
};

const originPermOf = (d: Direction) => (d === 'HQ_TO_STORE' ? 'store.manage' : 'store.transfer');

export function StoreRequestsPanel({
  store,
  me,
  canRequest,
  canDispatch,
  onOpenTransfer,
}: {
  store: { id: string; name: string };
  me: { id: string; permissions: string[] };
  canRequest: boolean;
  canDispatch: boolean;
  onOpenTransfer: (transferId: string) => void;
}) {
  const storeId = store.id;
  const qc = useQueryClient();
  const { toast, confirm, prompt } = useUiFeedback();
  const can = (p: string) => me.permissions.includes(p) || me.permissions.includes('user.manage');
  const [direction, setDirection] = useState<Direction>('HQ_TO_STORE');
  const [rows, setRows] = useState<RequestRow[]>([{ code: '', quantity: '1' }]);
  const [stockSearch, setStockSearch] = useState('');
  const deferredStockSearch = useDeferredValue(stockSearch.trim());
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');

  const stockQ = useQuery({
    queryKey: ['store-ean-stock', storeId, 'BOTH-ELIGIBLE', deferredStockSearch, ''],
    queryFn: () =>
      api<EanStockResponse>(`/stores/${storeId}/ean-stock?side=BOTH&storeEligible=1&search=${encodeURIComponent(deferredStockSearch)}`),
  });

  const listQ = useQuery({
    queryKey: ['store-stock-requests', storeId],
    queryFn: () => api<StockRequest[]>(`/stores/stock-requests?storeId=${storeId}`),
    refetchInterval: 60_000,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['store-stock-requests', storeId] });
    qc.invalidateQueries({ queryKey: ['store-flow-transfers'] });
  };

  const createMut = useMutation({
    mutationFn: () =>
      api(`/stores/${storeId}/stock-requests`, {
        method: 'POST',
        body: JSON.stringify({
          direction,
          note: note.trim() || undefined,
          items: rows.filter((r) => r.code.trim()).map((r) => ({ code: r.code.trim(), quantity: Number(r.quantity) })),
        }),
      }),
    onSuccess: () => {
      refresh();
      setRows([{ code: '', quantity: '1' }]);
      setNote('');
      setErr('');
      toast('Ürün talebi oluşturuldu.', 'success');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const startMut = useMutation({
    mutationFn: (req: StockRequest) => api<{ id: string }>(`/stores/stock-requests/${req.id}/start-transfer`, { method: 'POST' }),
    onSuccess: (t) => {
      refresh();
      toast('Sevkiyat oluşturuldu. Talep edilen ürünleri okutarak hazırlayın.', 'success');
      onOpenTransfer(t.id);
    },
    onError: (e: Error) => toast(e.message, 'error'),
  });

  const act = async (req: StockRequest, kind: 'reject' | 'cancel') => {
    try {
      if (kind === 'reject') {
        const reason = await prompt({ title: 'Talebi Reddet', message: 'Red gerekçesi:', required: true, minLength: 2, danger: true, confirmLabel: 'Reddet' });
        if (!reason) return;
        await api(`/stores/stock-requests/${req.id}/reject`, { method: 'POST', body: JSON.stringify({ responseNote: reason }) });
      } else {
        if (!(await confirm({ message: `${req.requestNo} talebi iptal edilsin mi?`, danger: true }))) return;
        await api(`/stores/stock-requests/${req.id}/cancel`, { method: 'POST' });
      }
      refresh();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const filled = rows.filter((r) => r.code.trim());
    if (filled.length === 0) return setErr('En az bir EAN barkodu veya ERP seri numarası girin.');
    if (filled.some((r) => !(Number(r.quantity) >= 1))) return setErr('Adetler en az 1 olmalıdır.');
    setErr('');
    createMut.mutate();
  };

  const setRow = (i: number, patch: Partial<RequestRow>) => setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  const switchDirection = (dir: Direction) => {
    if (dir === direction) return;
    if (rows.some((r) => r.code.trim())) toast(`Talep yönü "${dir === 'HQ_TO_STORE' ? `TechCity → ${store.name}` : `${store.name} → TechCity`}" olarak değişti.`, 'info');
    setDirection(dir);
  };

  /** EAN grubunu veya tek ERP seriyi talep formuna ekler; aynı kod tekrar eklenirse adet artar. */
  const addToRequest = (row: Required<Pick<RequestRow, 'code' | 'kind' | 'label' | 'available'>>, dir: Direction) => {
    switchDirection(dir);
    setRows((prev) => {
      const idx = prev.findIndex((r) => r.code === row.code);
      if (idx >= 0) {
        if (row.kind === 'SERIAL') return prev;
        return prev.map((r, i) => (i === idx ? { ...r, quantity: String(Math.min(Number(r.quantity) + 1, row.available)) } : r));
      }
      const next: RequestRow = { ...row, quantity: '1' };
      const blankIdx = prev.findIndex((r) => !r.code.trim());
      return blankIdx >= 0 ? prev.map((r, i) => (i === blankIdx ? next : r)) : [...prev, next];
    });
    setErr('');
  };

  const canRequestFrom = (dir: Direction) => canRequest && (dir === 'HQ_TO_STORE' || canDispatch);
  const groupAction = (dir: Direction) =>
    canRequestFrom(dir)
      ? (g: EanGroup) =>
          g.isSkuFallback ? (
            <span className="muted" style={{ fontSize: 11.5 }}>EAN yok · seriden ekleyin</span>
          ) : (
            <button type="button" className="sm" onClick={() => addToRequest({ code: g.ean, kind: 'EAN', label: g.productName, available: g.count }, dir)}>
              EAN ile Ekle
            </button>
          )
      : undefined;
  const unitAction = (dir: Direction) =>
    canRequestFrom(dir)
      ? (u: EanGroupUnit, g: EanGroup) => (
          <button type="button" className="sm" onClick={() => addToRequest({ code: u.erpSerial, kind: 'SERIAL', label: g.productName, available: 1 }, dir)}>
            Seriyi Ekle
          </button>
        )
      : undefined;

  const sideLabel = (d: Direction) => (d === 'HQ_TO_STORE' ? `TechCity Deposu → ${store.name}` : `${store.name} → TechCity Deposu`);

  return (
    <section id="store-panel-requests" role="tabpanel" aria-labelledby="store-tab-requests" className="card">
      <h2>Ürün Talepleri</h2>
      <p className="muted" style={{ margin: '4px 0 12px', fontSize: 13 }}>
        Talepler yalnızca ürünün EAN barkodu veya ERP seri numarası ile yapılır. Gönderecek taraf talebi &quot;Hazırlamaya Başla&quot; ile
        sevkiyata dönüştürür ve ürünleri okutarak hazırlar.
      </p>

      {canRequest && (
        <form onSubmit={submit} style={{ display: 'grid', gap: 10, maxWidth: 680, marginBottom: 18 }}>
          {err && <div className="error" role="alert">{err}</div>}
          {canDispatch && (
            <div className="field">
              <label htmlFor="req-dir">Yön</label>
              <select id="req-dir" value={direction} onChange={(e) => switchDirection(e.target.value as Direction)}>
                <option value="HQ_TO_STORE">{sideLabel('HQ_TO_STORE')} (mağaza talep eder)</option>
                <option value="STORE_TO_HQ">{sideLabel('STORE_TO_HQ')} (depo talep eder)</option>
              </select>
            </div>
          )}
          {rows.map((r, i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 90px auto', gap: 8, alignItems: 'start' }}>
              <div className="field">
                <label htmlFor={`req-code-${i}`}>{i === 0 ? 'EAN barkodu veya ERP seri no' : `Satır ${i + 1}`}</label>
                <input
                  id={`req-code-${i}`}
                  autoComplete="off"
                  placeholder="Okutun veya yazın"
                  value={r.code}
                  onChange={(e) => setRow(i, { code: e.target.value, kind: undefined, label: undefined, available: undefined })}
                />
                {r.label && (
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    {r.kind === 'SERIAL' ? 'ERP seri' : 'EAN'} · {r.label}
                    {r.kind === 'EAN' ? ` · kaynakta ${r.available} adet` : ''}
                  </span>
                )}
              </div>
              <div className="field">
                <label htmlFor={`req-qty-${i}`}>Adet</label>
                <input
                  id={`req-qty-${i}`}
                  type="number"
                  min={1}
                  max={r.available}
                  disabled={r.kind === 'SERIAL'}
                  value={r.kind === 'SERIAL' ? '1' : r.quantity}
                  onChange={(e) => setRow(i, { quantity: e.target.value })}
                />
              </div>
              <button
                type="button"
                className="sm"
                style={{ marginTop: 22 }}
                aria-label={`${i + 1}. satırı sil`}
                disabled={rows.length === 1}
                onClick={() => setRows((prev) => prev.filter((_, idx) => idx !== i))}
              >
                ✕
              </button>
            </div>
          ))}
          <div>
            <button type="button" className="sm" onClick={() => setRows((prev) => [...prev, { code: '', quantity: '1' }])}>
              + Satır Ekle
            </button>
          </div>
          <div className="field">
            <label htmlFor="req-note">Not (isteğe bağlı)</label>
            <input id="req-note" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div>
            <button type="submit" className="primary" disabled={createMut.isPending}>
              {createMut.isPending ? 'Gönderiliyor…' : 'Talep Oluştur'}
            </button>
          </div>
        </form>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '6px 0 10px' }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>Stok Durumu (EAN bazlı)</h3>
        <input
          type="search"
          aria-label="Stokta EAN, seri, SKU veya ürün ara"
          placeholder="EAN, seri, SKU veya ürün ara…"
          value={stockSearch}
          onChange={(e) => setStockSearch(e.target.value)}
          style={{ minWidth: 240 }}
        />
      </div>
      <p className="muted" style={{ margin: '0 0 10px', fontSize: 12.5 }}>
        Satıra tıklayınca o EAN altındaki ERP seri numaralı adetler açılır. EAN ile adet bazlı, seriden tek ürün olarak talebe ekleyebilirsiniz.
      </p>
      <div className="store-dual-grid" style={{ marginBottom: 20 }}>
        <div>
          <h4 style={{ margin: '0 0 6px', fontSize: 13.5 }}>{store.name} Stoğu</h4>
          <EanStockTable
            side={stockQ.data?.store}
            loading={stockQ.isLoading}
            emptyText="Mağazada eşleşen ürün yok."
            renderAction={groupAction('STORE_TO_HQ')}
            renderUnitAction={unitAction('STORE_TO_HQ')}
          />
        </div>
        <div>
          <h4 style={{ margin: '0 0 6px', fontSize: 13.5 }}>TechCity Deposu · mağazaya uygun dereceler</h4>
          <EanStockTable
            side={stockQ.data?.hq}
            loading={stockQ.isLoading}
            showWarehouse
            emptyText="TechCity deposunda eşleşen satılabilir ürün yok."
            renderAction={groupAction('HQ_TO_STORE')}
            renderUnitAction={unitAction('HQ_TO_STORE')}
          />
        </div>
      </div>

      <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Talepler</h3>
      {listQ.isLoading ? (
        <p className="muted">Yükleniyor…</p>
      ) : (listQ.data?.length ?? 0) === 0 ? (
        <div className="store-empty">Henüz ürün talebi yok.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Talep No</th>
                <th>Yön</th>
                <th>Ürünler</th>
                <th>Durum</th>
                <th>Talep Eden</th>
                <th style={{ textAlign: 'right' }}>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {listQ.data!.map((r) => {
                const canStart = can(originPermOf(r.direction));
                return (
                  <tr key={r.id}>
                    <td><span className="code-pill">{r.requestNo}</span></td>
                    <td>{sideLabel(r.direction)}</td>
                    <td>
                      {r.items.map((it) => (
                        <div key={it.id} style={{ marginBottom: 2 }}>
                          <span className="code-pill">{it.erpSerial ?? it.ean ?? '—'}</span> {it.quantity} × {it.description}
                        </div>
                      ))}
                      {r.note && <div className="muted" style={{ fontSize: 12 }}>Not: {r.note}</div>}
                      {r.responseNote && <div className="muted" style={{ fontSize: 12 }}>Yanıt: {r.responseNote}</div>}
                    </td>
                    <td>
                      <span className={`badge ${r.status === 'FULFILLED' ? 'ACTIVE' : r.status === 'OPEN' || r.status === 'IN_PROGRESS' ? 'DRAFT' : 'ARCHIVED'}`}>
                        {REQ_STATUS_TR[r.status]}
                      </span>
                      {r.transfer && <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>Sevkiyat {r.transfer.transferNo}</div>}
                    </td>
                    <td>
                      <div>{r.requestedByName ?? '—'}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{fmt(r.createdAt)}</div>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {r.status === 'OPEN' && canStart && (
                          <>
                            <button type="button" className="primary sm" disabled={startMut.isPending} onClick={() => startMut.mutate(r)}>
                              Hazırlamaya Başla
                            </button>
                            <button type="button" className="sm" onClick={() => act(r, 'reject')}>Reddet</button>
                          </>
                        )}
                        {r.status === 'OPEN' && (r.requestedById === me.id || canDispatch) && (
                          <button type="button" className="sm" onClick={() => act(r, 'cancel')}>İptal</button>
                        )}
                        {r.transfer && r.status !== 'OPEN' && (
                          <button type="button" className="sm" onClick={() => onOpenTransfer(r.transfer!.id)}>Sevkiyatı Aç</button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ───────── Stok sayımı ─────────

type CountPhase = 'TOMORROW' | 'TODAY' | 'ACTIVE' | 'OVERDUE' | 'UPCOMING';

export interface CountTask {
  id: string;
  countNo: string;
  title: string;
  store: { id: string; name: string };
  startsAt: string;
  endsAt: string;
  note: string | null;
  phase: CountPhase;
  scannedTotal: number;
  scannedByMe: number;
}

interface StoreCount {
  id: string;
  countNo: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: 'SCHEDULED' | 'CLOSED' | 'CANCELLED';
  phase: CountPhase | null;
  note: string | null;
  assignees: Array<{ id: string; fullName: string }>;
  scannedCount: number;
  expectedNow: number | null;
  missingCount: number | null;
  extraCount: number | null;
}

interface CountDetail extends StoreCount {
  closedAt: string | null;
  closedByName: string | null;
  expectedCount: number | null;
  entries: Array<{ id: string; isExpected: boolean; scannedAt: string; scannedByName: string | null; unit: UnitBrief }>;
  missing: UnitBrief[];
  byUser: Array<{ userId: string; fullName: string; counted: number; extra: number }>;
  scans: Array<{ id: string; at: string; code: string; result: 'COUNTED' | 'EXTRA' | 'DUPLICATE' | 'NOT_FOUND'; actorName: string | null }>;
}

const PHASE_TR: Record<CountPhase, string> = {
  TOMORROW: 'Yarın',
  TODAY: 'Bugün',
  ACTIVE: 'Devam ediyor',
  OVERDUE: 'Süresi geçti',
  UPCOMING: 'Planlı',
};

const COUNT_STATUS_TR = { SCHEDULED: 'Planlı', CLOSED: 'Kapandı', CANCELLED: 'İptal' } as const;

/** Atanan personele sayımdan 1 gün önce ve sayım gününde görünen görev bandı. */
export function CountTaskBanner({ canCount, onOpen }: { canCount: boolean; onOpen?: (task: CountTask) => void }) {
  const q = useQuery({
    queryKey: ['store-count-tasks'],
    queryFn: () => api<CountTask[]>('/stores/counts/mine'),
    enabled: canCount,
    refetchInterval: 5 * 60_000,
  });
  const tasks = q.data ?? [];
  if (!canCount || tasks.length === 0) return null;
  const urgent = tasks.some((t) => t.phase !== 'TOMORROW');
  return (
    <div
      role="region"
      aria-label="Stok sayım görevleri"
      style={{
        marginBottom: 16,
        padding: '12px 16px',
        borderRadius: 10,
        border: `1.5px solid ${urgent ? '#ef4444' : '#fbbf24'}`,
        background: urgent ? '#fef2f2' : '#fffbeb',
      }}
    >
      <strong style={{ fontSize: 13.5 }}>📋 Stok Sayımı Görevleriniz ({tasks.length})</strong>
      <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
        {tasks.map((t) => (
          <div key={t.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '8px 12px', borderRadius: 8, background: '#fff', border: '1px solid var(--border)' }}>
            <div>
              <div style={{ fontWeight: 600 }}>{t.title} · {t.store.name}</div>
              <div className="muted" style={{ fontSize: 12 }}>
                <strong>{PHASE_TR[t.phase]}</strong> · {fmt(t.startsAt)} – {fmt(t.endsAt)} · Okuttuğunuz: {t.scannedByMe} (toplam {t.scannedTotal})
              </div>
            </div>
            {onOpen && (
              <button type="button" className="primary sm" onClick={() => onOpen(t)}>
                {t.phase === 'TOMORROW' ? 'Detay' : 'Sayıma Git'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function toLocalInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function StoreCountPanel({
  storeId,
  canCount,
  canManage,
  focusCountId,
}: {
  storeId: string;
  canCount: boolean;
  canManage: boolean;
  focusCountId?: string | null;
}) {
  const qc = useQueryClient();
  const { toast, confirm } = useUiFeedback();
  const [title, setTitle] = useState('');
  const [startsAt, setStartsAt] = useState(() => {
    const d = new Date(Date.now() + 2 * 86_400_000);
    d.setHours(9, 0, 0, 0);
    return toLocalInput(d);
  });
  const [endsAt, setEndsAt] = useState(() => {
    const d = new Date(Date.now() + 2 * 86_400_000);
    d.setHours(18, 0, 0, 0);
    return toLocalInput(d);
  });
  const [assignees, setAssignees] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [detailId, setDetailId] = useState<string | null>(focusCountId ?? null);

  const listQ = useQuery({ queryKey: ['store-counts', storeId], queryFn: () => api<StoreCount[]>(`/stores/${storeId}/counts`) });
  const staffQ = useQuery({
    queryKey: ['store-count-staff'],
    queryFn: () => api<Array<{ id: string; fullName: string }>>('/stores/counts/staff'),
    enabled: canManage,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['store-counts', storeId] });
    qc.invalidateQueries({ queryKey: ['store-count-detail'] });
    qc.invalidateQueries({ queryKey: ['store-count-tasks'] });
  };

  const createMut = useMutation({
    mutationFn: () =>
      api(`/stores/${storeId}/counts`, {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          startsAt: new Date(startsAt).toISOString(),
          endsAt: new Date(endsAt).toISOString(),
          assigneeIds: assignees,
          note: note.trim() || undefined,
        }),
      }),
    onSuccess: () => {
      refresh();
      setTitle('');
      setNote('');
      setAssignees([]);
      setErr('');
      toast('Sayım planlandı. Personele sayımdan 1 gün önce ve sayım günü görev olarak düşecek.', 'success');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const closeOrCancel = async (c: StoreCount, kind: 'close' | 'cancel') => {
    const msg =
      kind === 'close'
        ? `${c.countNo} kapatılsın mı? Okutulmayan ürünler "eksik" olarak raporlanır (stok otomatik düzeltilmez).`
        : `${c.countNo} iptal edilsin mi?`;
    if (!(await confirm({ message: msg, danger: kind === 'cancel' }))) return;
    try {
      await api(`/stores/counts/${c.id}/${kind}`, { method: 'POST' });
      refresh();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 2) return setErr('Sayım başlığı girin.');
    if (assignees.length === 0) return setErr('En az bir personel seçin.');
    if (!(new Date(endsAt) > new Date(startsAt))) return setErr('Bitiş zamanı başlangıçtan sonra olmalı.');
    setErr('');
    createMut.mutate();
  };

  if (detailId) {
    return <CountSessionView countId={detailId} canCount={canCount} canManage={canManage} onBack={() => setDetailId(null)} />;
  }

  return (
    <section id="store-panel-counts" role="tabpanel" aria-labelledby="store-tab-counts" className="card">
      <h2>Stok Sayımı</h2>
      <p className="muted" style={{ margin: '4px 0 12px', fontSize: 13 }}>
        Yönetici bir zaman aralığı belirleyip personel atar. Atanan personele sayımdan bir gün önce ve sayım günü görev düşer; sayım süresince seri okutarak sayarlar.
      </p>

      {canManage && (
        <form onSubmit={submit} style={{ display: 'grid', gap: 10, maxWidth: 620, marginBottom: 18 }}>
          {err && <div className="error" role="alert">{err}</div>}
          <div className="field">
            <label htmlFor="cnt-title">Sayım Başlığı</label>
            <input id="cnt-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Örn: Aralık ay sonu sayımı" />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="field">
              <label htmlFor="cnt-start">Başlangıç</label>
              <input id="cnt-start" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cnt-end">Bitiş</label>
              <input id="cnt-end" type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
            </div>
          </div>
          <fieldset style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px' }}>
            <legend style={{ fontSize: 13 }}>Sayımı Yapacak Personel</legend>
            {(staffQ.data?.length ?? 0) === 0 && <span className="muted" style={{ fontSize: 12 }}>Sayım yetkisine (store.count) sahip aktif personel bulunamadı.</span>}
            {staffQ.data?.map((u) => (
              <label key={u.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' }}>
                <input
                  type="checkbox"
                  checked={assignees.includes(u.id)}
                  onChange={(e) => setAssignees((prev) => (e.target.checked ? [...prev, u.id] : prev.filter((x) => x !== u.id)))}
                />
                {u.fullName}
              </label>
            ))}
          </fieldset>
          <div className="field">
            <label htmlFor="cnt-note">Not (isteğe bağlı)</label>
            <input id="cnt-note" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div>
            <button type="submit" className="primary" disabled={createMut.isPending}>
              {createMut.isPending ? 'Planlanıyor…' : 'Sayımı Planla'}
            </button>
          </div>
        </form>
      )}

      {listQ.isLoading ? (
        <p className="muted">Yükleniyor…</p>
      ) : (listQ.data?.length ?? 0) === 0 ? (
        <div className="store-empty">Henüz planlanmış sayım yok.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Sayım</th>
                <th>Zaman Aralığı</th>
                <th>Personel</th>
                <th style={{ textAlign: 'right' }}>Sayılan / Beklenen</th>
                <th>Durum</th>
                <th style={{ textAlign: 'right' }}>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {listQ.data!.map((c) => (
                <tr key={c.id}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{c.title}</div>
                    <span className="code-pill">{c.countNo}</span>
                  </td>
                  <td>{fmt(c.startsAt)} – {fmt(c.endsAt)}</td>
                  <td>{c.assignees.map((a) => a.fullName).join(', ')}</td>
                  <td className="store-num" style={{ textAlign: 'right' }}>
                    {c.scannedCount} / {c.expectedNow ?? '—'}
                    {c.status === 'CLOSED' && (
                      <div className="muted" style={{ fontSize: 12 }}>Eksik {c.missingCount ?? 0} · Fazla {c.extraCount ?? 0}</div>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${c.status === 'CLOSED' ? 'ACTIVE' : c.status === 'CANCELLED' ? 'ARCHIVED' : 'DRAFT'}`}>
                      {c.phase ? PHASE_TR[c.phase] : COUNT_STATUS_TR[c.status]}
                    </span>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      {(canCount || canManage) && (
                        <button type="button" className="sm" onClick={() => setDetailId(c.id)}>
                          {c.status === 'SCHEDULED' && canCount ? 'Sayıma Başla' : 'Rapor'}
                        </button>
                      )}
                      {canManage && c.status === 'SCHEDULED' && (
                        <>
                          <button type="button" className="primary sm" onClick={() => closeOrCancel(c, 'close')}>Kapat</button>
                          <button type="button" className="sm" onClick={() => closeOrCancel(c, 'cancel')}>İptal</button>
                        </>
                      )}
                    </div>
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

const SCAN_RESULT_TR: Record<string, { label: string; tone: string }> = {
  COUNTED: { label: 'Sayıldı', tone: 'ACTIVE' },
  EXTRA: { label: 'Fazla (mağaza stoğunda değil)', tone: 'DRAFT' },
  DUPLICATE: { label: 'Tekrar okutma', tone: 'ARCHIVED' },
  NOT_FOUND: { label: 'Bulunamadı', tone: 'ARCHIVED' },
};

function downloadCsv(filename: string, rows: Array<Array<string | number | null>>) {
  const esc = (v: string | number | null) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = '﻿' + rows.map((r) => r.map(esc).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Sistem üzerinden sayım: ürünler ERP seri etiketiyle okutulur, her okutma kayda geçer. */
function CountSessionView({ countId, canCount, canManage, onBack }: { countId: string; canCount: boolean; canManage: boolean; onBack: () => void }) {
  const qc = useQueryClient();
  const { toast, confirm } = useUiFeedback();
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null);
  const [tab, setTab] = useState<'missing' | 'counted' | 'log'>('missing');

  const q = useQuery({
    queryKey: ['store-count-detail', countId],
    queryFn: () => api<CountDetail>(`/stores/counts/${countId}`),
    refetchInterval: 15_000,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['store-count-detail', countId] });
    qc.invalidateQueries({ queryKey: ['store-counts'] });
    qc.invalidateQueries({ queryKey: ['store-count-tasks'] });
  };

  const scanMut = useMutation({
    mutationFn: (erpSerial: string) =>
      api<{ duplicate: boolean; isExpected: boolean; erpSerial: string; productName: string | null }>(`/stores/counts/${countId}/scan`, {
        method: 'POST',
        body: JSON.stringify({ erpSerial }),
      }),
    onSuccess: (r) => {
      setFeedback(
        r.duplicate
          ? { tone: 'warn', text: `${r.erpSerial} zaten sayıldı.` }
          : r.isExpected
            ? { tone: 'ok', text: `✓ ${r.erpSerial} · ${r.productName ?? ''}` }
            : { tone: 'warn', text: `⚠ ${r.erpSerial} bu mağaza stoğunda görünmüyor, fazla olarak kaydedildi.` },
      );
      refresh();
    },
    onError: (e: Error) => {
      setFeedback({ tone: 'error', text: e.message });
      refresh();
    },
  });

  const d = q.data;
  if (q.isLoading || !d) {
    return (
      <section className="card">
        <button type="button" className="sm" onClick={onBack}>← Sayımlar</button>
        <p className="muted">Yükleniyor…</p>
      </section>
    );
  }

  const now = Date.now();
  const open = d.status === 'SCHEDULED';
  const inWindow = open && now >= new Date(d.startsAt).getTime() && now <= new Date(d.endsAt).getTime();
  const counted = d.entries.filter((e) => e.isExpected).length;
  const extra = d.entries.length - counted;
  const expected = open ? counted + d.missing.length : (d.expectedCount ?? counted + d.missing.length);
  const pct = expected > 0 ? Math.round((counted / expected) * 100) : 0;

  const closeOrCancel = async (kind: 'close' | 'cancel') => {
    const msg =
      kind === 'close'
        ? `Sayım kapatılsın mı? ${d.missing.length} okutulmamış ürün "eksik" olarak raporlanır (stok otomatik düzeltilmez).`
        : 'Sayım iptal edilsin mi?';
    if (!(await confirm({ message: msg, danger: kind === 'cancel' }))) return;
    try {
      await api(`/stores/counts/${d.id}/${kind}`, { method: 'POST' });
      refresh();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const exportCsv = () =>
    downloadCsv(`${d.countNo}.csv`, [
      ['Sayım', d.countNo, d.title],
      ['Aralık', fmt(d.startsAt), fmt(d.endsAt)],
      ['Beklenen', expected, 'Sayılan', counted, 'Eksik', d.missing.length, 'Fazla', extra],
      [],
      ['Durum', 'ERP Seri', 'Ürün', 'Okutan', 'Zaman'],
      ...d.entries.map((e) => [e.isExpected ? 'SAYILDI' : 'FAZLA', e.unit.erpSerial, e.unit.variant?.product.name ?? '', e.scannedByName ?? '', fmt(e.scannedAt)]),
      ...d.missing.map((u) => ['EKSIK', u.erpSerial, u.variant?.product.name ?? '', '', '']),
      [],
      ['Okutma Kaydı'],
      ['Zaman', 'Okutan', 'Okutulan Kod', 'Sonuç'],
      ...d.scans.map((s) => [fmt(s.at), s.actorName ?? '', s.code, SCAN_RESULT_TR[s.result]?.label ?? s.result]),
    ]);

  return (
    <section id="store-panel-counts" role="tabpanel" aria-labelledby="store-tab-counts" className="card">
      <button type="button" className="sm" onClick={onBack}>← Sayımlar</button>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '10px 0' }}>
        <div>
          <h2 style={{ margin: 0 }}>
            {d.title} <span className="code-pill">{d.countNo}</span>
          </h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
            {fmt(d.startsAt)} – {fmt(d.endsAt)} · Personel: {d.assignees.map((a) => a.fullName).join(', ')}
            {d.closedAt ? ` · Kapatan: ${d.closedByName ?? '—'} (${fmt(d.closedAt)})` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <span className={`badge ${d.status === 'CLOSED' ? 'ACTIVE' : d.status === 'CANCELLED' ? 'ARCHIVED' : 'DRAFT'}`}>
            {d.phase ? PHASE_TR[d.phase] : COUNT_STATUS_TR[d.status]}
          </span>
          <button type="button" className="sm" onClick={exportCsv}>CSV İndir</button>
          {canManage && open && (
            <>
              <button type="button" className="primary sm" onClick={() => closeOrCancel('close')}>Sayımı Kapat</button>
              <button type="button" className="sm" onClick={() => closeOrCancel('cancel')}>İptal</button>
            </>
          )}
        </div>
      </div>

      <div className="store-kpi-grid" style={{ marginBottom: 14 }}>
        <div className="store-kpi-card">
          <div className="store-kpi-label">Sayılan / Beklenen</div>
          <div className="store-kpi-value">{counted} / {expected}</div>
          <div className="count-progress" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
        </div>
        <div className="store-kpi-card">
          <div className="store-kpi-label">{open ? 'Henüz Okutulmamış' : 'Eksik'}</div>
          <div className="store-kpi-value">{d.missing.length}</div>
        </div>
        <div className="store-kpi-card">
          <div className="store-kpi-label">Fazla (mağaza stoğunda değil)</div>
          <div className="store-kpi-value">{extra}</div>
        </div>
        <div className="store-kpi-card">
          <div className="store-kpi-label">Okutma Kaydı</div>
          <div className="store-kpi-value">{d.scans.length}</div>
          <div className="store-kpi-sub">{d.byUser.map((u) => `${u.fullName}: ${u.counted + u.extra}`).join(' · ') || '—'}</div>
        </div>
      </div>

      {open && canCount && (
        <div className="flow-action">
          <ScanBox
            id="count-scan"
            label="Raftaki her ürünün ERP seri etiketini okutun"
            placeholder={inWindow ? 'ERP seri etiketini okutun ve Enter’a basın' : 'Sayım zaman aralığı dışında okutma yapılamaz'}
            disabled={!inWindow}
            pending={scanMut.isPending}
            feedback={feedback}
            onScan={(code) => scanMut.mutate(code)}
          />
        </div>
      )}

      <div className="store-tabs" role="tablist" aria-label="Sayım listeleri" style={{ marginBottom: 10 }}>
        {(
          [
            ['missing', `${open ? 'Okutulmamış' : 'Eksik'} (${d.missing.length})`],
            ['counted', `Sayılan (${d.entries.length})`],
            ['log', `Okutma Kaydı (${d.scans.length})`],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className="store-tab" onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      <div className="table-wrap" style={{ maxHeight: 420, overflow: 'auto' }}>
        <table>
          {tab === 'missing' && (
            <>
              <thead><tr><th>ERP Seri</th><th>Ürün</th><th>Kalite</th></tr></thead>
              <tbody>
                {d.missing.map((u) => (
                  <tr key={u.id}><td><span className="code-pill">{u.erpSerial}</span></td><td>{u.variant?.product.name ?? '—'}</td><td>{u.qcGrade ?? '—'}</td></tr>
                ))}
                {d.missing.length === 0 && <tr><td colSpan={3} className="muted">Eksik ürün yok.</td></tr>}
              </tbody>
            </>
          )}
          {tab === 'counted' && (
            <>
              <thead><tr><th>ERP Seri</th><th>Ürün</th><th>Durum</th><th>Okutan</th><th>Zaman</th></tr></thead>
              <tbody>
                {d.entries.map((e) => (
                  <tr key={e.id}>
                    <td><span className="code-pill">{e.unit.erpSerial}</span></td>
                    <td>{e.unit.variant?.product.name ?? '—'}</td>
                    <td>{e.isExpected ? <span className="badge ACTIVE">Sayıldı</span> : <span className="badge DRAFT">Fazla</span>}</td>
                    <td>{e.scannedByName ?? '—'}</td>
                    <td className="store-num">{fmt(e.scannedAt)}</td>
                  </tr>
                ))}
                {d.entries.length === 0 && <tr><td colSpan={5} className="muted">Henüz okutma yok.</td></tr>}
              </tbody>
            </>
          )}
          {tab === 'log' && (
            <>
              <thead><tr><th>Zaman</th><th>Okutan</th><th>Okutulan Kod</th><th>Sonuç</th></tr></thead>
              <tbody>
                {d.scans.map((s) => (
                  <tr key={s.id}>
                    <td className="store-num">{fmt(s.at)}</td>
                    <td>{s.actorName ?? '—'}</td>
                    <td><span className="code-pill">{s.code}</span></td>
                    <td><span className={`badge ${SCAN_RESULT_TR[s.result]?.tone ?? ''}`}>{SCAN_RESULT_TR[s.result]?.label ?? s.result}</span></td>
                  </tr>
                ))}
                {d.scans.length === 0 && <tr><td colSpan={4} className="muted">Henüz okutma yok.</td></tr>}
              </tbody>
            </>
          )}
        </table>
      </div>
    </section>
  );
}
