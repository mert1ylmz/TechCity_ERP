import { FormEvent, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Me } from '../App';
import { CategoryPath } from '../components/CategoryPath';
import { LOCATION_TYPE_TR, QC_GRADES, SUPPLIER_CHANNEL_TR, UNIT_STATUS_TR, WAREHOUSE_CATEGORY_TR } from '../types';

function playBeep(ok: boolean) {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    if (ok) {
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
      osc.start();
      osc.stop(ctx.currentTime + 0.22);
    } else {
      osc.frequency.setValueAtTime(220, ctx.currentTime);
      osc.frequency.setValueAtTime(160, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    }
  } catch {
    // sessiz geç
  }
}

interface WarehouseLoc {
  id: string;
  code: string;
  type: string;
  _count?: { units: number };
}

interface Warehouse {
  id: string;
  code: string | null;
  name: string;
  category: string;
  locations: WarehouseLoc[];
}

interface PutawayUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  originalBarcodeCode?: string | null;
  altCode?: string | null;
  suggestedShelves?: { warehouseName: string; warehouseCategory: string; locationCode: string; count: number }[];
  qcGrade: string | null;
  qcNotes: string | null;
  suggestedWarehouseCategory: string;
  categoryPath?: string[];
  latestRelease?: { releaseNo: string; acceptedAt: string | null } | null;
  variant: {
    sku: string;
    product: { id: string; name: string };
    barcodes: { code: string }[];
  };
}

interface UnitRow {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  status: string;
  qcGrade: string | null;
  qcNotes?: string | null;
  location: { id: string; code: string; warehouse: { code: string | null; name: string } } | null;
  variant: {
    sku: string;
    product: { id: string; name: string };
    barcodes: { code: string }[];
  };
}

type SelectedScope =
  | { type: 'warehouse'; id: string; label: string }
  | { type: 'location'; id: string; label: string }
  | null;

const SUGGESTED_CAT_TR: Record<string, string> = {
  SELLABLE: 'Sağlam Ürün Deposu',
  OUTLET: 'Outlet / İkinci Kalite Deposu',
  DAMAGED_BOX: 'Kutu Hasarlı Deposu',
  SERVICE: 'Servis Rafı',
};

export function Warehouses({ me }: { me: Me }) {
  const qc = useQueryClient();
  const perms = new Set(me.permissions);
  const canManageWh = perms.has('warehouse.manage') || perms.has('user.manage');
  const canPutaway =
    canManageWh ||
    perms.has('goods_receipt.write') ||
    perms.has('warehouse.handover');

  const [whCode, setWhCode] = useState('');
  const [whName, setWhName] = useState('');
  const [whCategory, setWhCategory] = useState('SELLABLE');
  const [locTargetWh, setLocTargetWh] = useState('');
  const [locCode, setLocCode] = useState('');
  const [locType, setLocType] = useState('SELLABLE_SHELF');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Rafa Yerleştirme (Putaway)
  const [putawaySerial, setPutawaySerial] = useState('');
  const [selectedPutawayIds, setSelectedPutawayIds] = useState<string[]>([]);
  const [putawayLocationId, setPutawayLocationId] = useState('');
  const [putawayNote, setPutawayNote] = useState('');
  const [busy, setBusy] = useState(false);

  // ── 2 Adımlı Hızlı Barkod Okutma İstasyonu ──
  const [barcodeStep, setBarcodeStep] = useState<'STEP1_UNIT' | 'STEP2_SHELF'>('STEP1_UNIT');
  const [activeScannedUnit, setActiveScannedUnit] = useState<PutawayUnit | null>(null);
  const [unitBarcodeInput, setUnitBarcodeInput] = useState('');
  const [shelfBarcodeInput, setShelfBarcodeInput] = useState('');
  const unitInputRef = useRef<HTMLInputElement>(null);
  const shelfInputRef = useRef<HTMLInputElement>(null);

  const [scope, setScope] = useState<SelectedScope>(null);
  const [search, setSearch] = useState('');
  const [gradeFilter, setGradeFilter] = useState('');

  const [mainTab, setMainTab] = useState<'warehouses' | 'dispatch'>('warehouses');
  const [dispatchForm, setDispatchForm] = useState({
    code: '',
    salesChannel: 'HEPSIBURADA',
    warehouseCategory: 'SELLABLE',
    qcGrade: '',
    qty: '1',
    erpSerial: '',
    mode: 'SELL' as 'SELL' | 'RESERVE',
    orderRef: '',
    note: '',
  });
  const [dispatchBusy, setDispatchBusy] = useState(false);
  const [dispatchResult, setDispatchResult] = useState<{
    altCode: string | null;
    canonicalName: string | null;
    mode: 'SELL' | 'RESERVE';
    channelListing: {
      channelLabel: string;
      listingBarcode: string | null;
      listingSku: string | null;
      warning: string | null;
    };
    dispatchedUnits: {
      unitId: string;
      erpSerial: string;
      sourceProductName: string;
      sourceChannel: string | null;
      customerShippedBarcode: string;
      warehouseName: string | null;
      warehouseCategory: string | null;
      locationCode: string | null;
      qcGrade: string | null;
      newStatus: string;
    }[];
    remainingGroupSellable: number;
  } | null>(null);

  const handleDispatch = async (e: FormEvent) => {
    e.preventDefault();
    if (!dispatchForm.code.trim()) return;
    setDispatchBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<NonNullable<typeof dispatchResult>>('/catalog/identity/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          code: dispatchForm.code.trim(),
          salesChannel: dispatchForm.salesChannel,
          warehouseCategory: dispatchForm.warehouseCategory || undefined,
          qcGrade: dispatchForm.qcGrade || undefined,
          qty: dispatchForm.erpSerial.trim() ? 1 : Number(dispatchForm.qty) || 1,
          erpSerial: dispatchForm.erpSerial.trim() || undefined,
          mode: dispatchForm.mode,
          orderRef: dispatchForm.orderRef.trim() || undefined,
          note: dispatchForm.note.trim() || undefined,
        }),
      });
      setDispatchResult(res);
      playBeep(true);
      qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
      qc.invalidateQueries({ queryKey: ['warehouse-units'] });
      qc.invalidateQueries({ queryKey: ['equivalence-groups'] });
      qc.invalidateQueries({ queryKey: ['equivalence-detail'] });
      qc.invalidateQueries({ queryKey: ['products'] });
      setSuccess(
        `✓ ${res.dispatchedUnits.length} cihaz (${res.mode === 'SELL' ? 'Satış Çıkışı' : 'Rezervasyon'}) işlendi. Kalan satılabilir grup stoğu: ${res.remainingGroupSellable}`,
      );
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setDispatchBusy(false);
    }
  };

  const q = useQuery({
    queryKey: ['qc-warehouses'],
    queryFn: () => api<Warehouse[]>('/qc/warehouses'),
  });

  const putawayQ = useQuery({
    queryKey: ['qc-putaway'],
    queryFn: () => api<PutawayUnit[]>('/qc/putaway/queue'),
  });

  const unitsQ = useQuery({
    queryKey: ['warehouse-units', scope?.type, scope?.id, search, gradeFilter],
    enabled: Boolean(scope),
    queryFn: () => {
      const p = new URLSearchParams();
      if (scope?.type === 'warehouse') p.set('warehouseId', scope.id);
      if (scope?.type === 'location') p.set('locationId', scope.id);
      if (search) p.set('search', search);
      if (gradeFilter) p.set('qcGrade', gradeFilter);
      return api<{ items: UnitRow[]; total: number }>(`/receiving/units?${p.toString()}`);
    },
  });

  const allTargetLocations = (q.data ?? []).flatMap((w) =>
    w.locations
      .filter((l) => ['SELLABLE_SHELF', 'SERVICE', 'EXTERNAL_SERVICE', 'SCRAP'].includes(l.type))
      .map((l) => ({
        id: l.id,
        label: `${w.code ?? w.name} (${w.name}) → Raf: ${l.code} [${LOCATION_TYPE_TR[l.type] ?? l.type}]`,
      })),
  );

  const addPutawayBySerial = (e: FormEvent) => {
    e.preventDefault();
    const clean = putawaySerial.trim();
    if (!clean) return;
    setError('');
    const found = putawayQ.data?.find((u) => u.erpSerial.trim() === clean);
    if (!found) {
      setError(`Rafa yerleştirme bekleyen cihazlar arasında bu ERP seri bulunamadı: ${clean}`);
      return;
    }
    if (!selectedPutawayIds.includes(found.id)) {
      setSelectedPutawayIds((prev) => [found.id, ...prev]);
    }
    setPutawaySerial('');
  };

  const handleScanUnit = (e: FormEvent) => {
    e.preventDefault();
    const clean = unitBarcodeInput.trim().toUpperCase();
    if (!clean) return;
    setError('');
    setSuccess('');

    const found = putawayQ.data?.find(
      (u) =>
        u.erpSerial.trim().toUpperCase() === clean ||
        u.barcodeCode?.trim().toUpperCase() === clean ||
        u.variant.barcodes.some((b) => b.code.trim().toUpperCase() === clean),
    );

    if (!found) {
      playBeep(false);
      setError(`Rafa yerleştirme bekleyen cihazlar arasında bu etiket / ERP seri bulunamadı: "${clean}"`);
      return;
    }

    playBeep(true);
    setActiveScannedUnit(found);
    setBarcodeStep('STEP2_SHELF');
    setUnitBarcodeInput('');
    setTimeout(() => shelfInputRef.current?.focus(), 60);
  };

  const handleScanShelf = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeScannedUnit) return;
    const cleanShelf = shelfBarcodeInput.trim().toUpperCase();
    if (!cleanShelf) return;
    setError('');
    setSuccess('');

    const foundLoc = (q.data ?? [])
      .flatMap((w) =>
        w.locations.map((loc) => ({
          ...loc,
          warehouseName: w.name,
          warehouseCode: w.code,
        })),
      )
      .find(
        (l) =>
          l.code.trim().toUpperCase() === cleanShelf ||
          l.id.toUpperCase() === cleanShelf,
      );

    if (!foundLoc) {
      playBeep(false);
      setError(`Bu koda sahip hedef raf / lokasyon bulunamadı: "${cleanShelf}"`);
      return;
    }

    setBusy(true);
    try {
      const res = await api<{ count: number; warehouseName: string; locationCode: string }>('/qc/putaway', {
        method: 'POST',
        body: JSON.stringify({
          unitIds: [activeScannedUnit.id],
          targetLocationId: foundLoc.id,
          note: `Seri barkod okutma ile ${foundLoc.code} rafına yerleştirildi`,
        }),
      });

      playBeep(true);
      setSuccess(
        `✓ ${activeScannedUnit.erpSerial} (${activeScannedUnit.variant.product.name}) başarıyla "${res.warehouseName} / Raf: ${res.locationCode}" konumuna yerleştirildi.`,
      );
      setActiveScannedUnit(null);
      setShelfBarcodeInput('');
      setBarcodeStep('STEP1_UNIT');
      setTimeout(() => unitInputRef.current?.focus(), 60);

      qc.invalidateQueries({ queryKey: ['qc-putaway'] });
      qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
      qc.invalidateQueries({ queryKey: ['warehouse-units'] });
      qc.invalidateQueries({ queryKey: ['my-tasks'] });
      qc.invalidateQueries({ queryKey: ['units'] });
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const cancelActiveScan = () => {
    setActiveScannedUnit(null);
    setBarcodeStep('STEP1_UNIT');
    setShelfBarcodeInput('');
    setTimeout(() => unitInputRef.current?.focus(), 60);
  };

  const togglePutaway = (id: string) => {
    setSelectedPutawayIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const submitPutaway = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedPutawayIds.length === 0 || !putawayLocationId) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ count: number; warehouseName: string; locationCode: string }>('/qc/putaway', {
        method: 'POST',
        body: JSON.stringify({
          unitIds: selectedPutawayIds,
          targetLocationId: putawayLocationId,
          note: putawayNote || undefined,
        }),
      });
      setSelectedPutawayIds([]);
      setPutawayNote('');
      setSuccess(`${res.count} adet cihaz ${res.warehouseName} / ${res.locationCode} rafına yerleştirildi.`);
      qc.invalidateQueries({ queryKey: ['qc-putaway'] });
      qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
      qc.invalidateQueries({ queryKey: ['warehouse-units'] });
      qc.invalidateQueries({ queryKey: ['my-tasks'] });
      qc.invalidateQueries({ queryKey: ['units'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const createWh = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await api('/qc/warehouses', {
        method: 'POST',
        body: JSON.stringify({ code: whCode, name: whName, category: whCategory }),
      });
      setWhCode('');
      setWhName('');
      setSuccess('Yeni depo oluşturuldu.');
      qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const createLoc = async (e: FormEvent) => {
    e.preventDefault();
    if (!locTargetWh) return;
    setError('');
    setSuccess('');
    try {
      await api(`/qc/warehouses/${locTargetWh}/locations`, {
        method: 'POST',
        body: JSON.stringify({ code: locCode, type: locType }),
      });
      setLocCode('');
      setSuccess('Yeni raf / lokasyon kodu eklendi.');
      qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Depolar, Raflar &amp; Rafa Yerleştirme</h1>
          <p className="page-subtitle">
            KK çıkışı onaylanan cihazları kalite derecesine göre rafa yerleştirin; depo veya raf koduna tıklayarak içeriği inceleyin.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link to="/kalite-kontrol">
            <button>← Kalite Kontrol</button>
          </Link>
          <Link to="/cihazlar">
            <button>Tüm Cihazlar</button>
          </Link>
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {success && <div className="success">{success}</div>}

      <div className="tabs" style={{ marginBottom: 14 }}>
        <button
          type="button"
          className={`tab-btn ${mainTab === 'warehouses' ? 'active' : ''}`}
          onClick={() => setMainTab('warehouses')}
        >
          🏢 Depolar, Raflar &amp; Rafa Yerleştirme
        </button>
        <button
          type="button"
          className={`tab-btn ${mainTab === 'dispatch' ? 'active' : ''}`}
          onClick={() => setMainTab('dispatch')}
        >
          📦 Satış / Kanal Çıkışı (Alternatif Kod)
        </button>
      </div>

      {mainTab === 'dispatch' && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>📦 Alternatif Kod &amp; Çapraz Kanal Satış / Çıkış İstasyonu</h2>
          <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
            Örn: <code>TCH-ALT-001</code> ile <strong>Hepsiburada</strong> siparişi çıkarken depo/raf kategorisine göre (<code>Sağlam</code> / <code>Outlet</code> / <code>Kutu Hasarlı</code> — V/K soneki yok!) fiziksel cihaz tahsis edilir. Pazaryerine <strong>HB Listeleme Kodu</strong>, müşteriye ise giden fiziksel cihazın gerçek <strong>Orijinal EAN Barkodu</strong> ve <strong>ERP Seri No</strong> yazılır.
          </p>

          <form onSubmit={handleDispatch} className="row" style={{ alignItems: 'flex-end' }}>
            <div className="field">
              <label>Alternatif Kod / Barkod *</label>
              <input
                value={dispatchForm.code}
                onChange={(e) => setDispatchForm({ ...dispatchForm, code: e.target.value })}
                placeholder="TCH-ALT-001 veya EAN"
                required
              />
            </div>
            <div className="field">
              <label>Satış Kanalı *</label>
              <select
                value={dispatchForm.salesChannel}
                onChange={(e) => setDispatchForm({ ...dispatchForm, salesChannel: e.target.value })}
              >
                {Object.entries(SUPPLIER_CHANNEL_TR).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Depo / Raf Kategorisi (KK &amp; Raf Bazlı)</label>
              <select
                value={dispatchForm.warehouseCategory}
                onChange={(e) => setDispatchForm({ ...dispatchForm, warehouseCategory: e.target.value })}
              >
                <option value="">Tüm Satılabilir Raflar</option>
                <option value="SELLABLE">Sağlam Ürün Deposu (Normal)</option>
                <option value="OUTLET">Outlet Deposu</option>
                <option value="DAMAGED_BOX">Kutu Hasarlı Deposu</option>
              </select>
            </div>
            <div className="field">
              <label>Kalite Derecesi (Opsiyonel)</label>
              <select
                value={dispatchForm.qcGrade}
                onChange={(e) => setDispatchForm({ ...dispatchForm, qcGrade: e.target.value })}
              >
                <option value="">Fark etmez</option>
                {QC_GRADES.map((g) => (
                  <option key={g} value={g}>
                    Derece {g}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Spesifik ERP Seri (Okutulursa adet = 1)</label>
              <input
                value={dispatchForm.erpSerial}
                onChange={(e) => setDispatchForm({ ...dispatchForm, erpSerial: e.target.value })}
                placeholder="Opsiyonel: 1000000042"
              />
            </div>
            <div className="field" style={{ maxWidth: 90 }}>
              <label>Adet</label>
              <input
                type="number"
                min={1}
                disabled={Boolean(dispatchForm.erpSerial.trim())}
                value={dispatchForm.erpSerial.trim() ? '1' : dispatchForm.qty}
                onChange={(e) => setDispatchForm({ ...dispatchForm, qty: e.target.value })}
              />
            </div>
            <div className="field">
              <label>İşlem Tipi</label>
              <select
                value={dispatchForm.mode}
                onChange={(e) => setDispatchForm({ ...dispatchForm, mode: e.target.value as 'SELL' | 'RESERVE' })}
              >
                <option value="SELL">Satış Çıkışı Yap (SOLD)</option>
                <option value="RESERVE">Siparişe Rezerve Et (RESERVED)</option>
              </select>
            </div>
            <div className="field">
              <label>Sipariş No / Not</label>
              <input
                value={dispatchForm.orderRef}
                onChange={(e) => setDispatchForm({ ...dispatchForm, orderRef: e.target.value })}
                placeholder="Örn. HB-123456"
              />
            </div>
            <div>
              <button type="submit" className="primary" disabled={dispatchBusy}>
                {dispatchBusy ? 'İşleniyor…' : 'Çıkışı / Tahsisi Onayla'}
              </button>
            </div>
          </form>

          {dispatchResult && (
            <div
              style={{
                marginTop: 16,
                padding: 14,
                borderRadius: 8,
                background: '#f0fdf4',
                border: '1px solid #86efac',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
                <div>
                  <strong>✓ İşlem Başarılı</strong>
                  {dispatchResult.altCode && (
                    <span className="code-pill" style={{ marginLeft: 8 }}>{dispatchResult.altCode}</span>
                  )}{' '}
                  <span>{dispatchResult.canonicalName}</span>
                </div>
                <div className="badge neutral">
                  Kalan Satılabilir Grup Stoğu: {dispatchResult.remainingGroupSellable} (Grup Kalıcı Aktif)
                </div>
              </div>

              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  marginBottom: 10,
                  fontSize: 12.5,
                }}
              >
                <strong>Pazaryerine ({dispatchResult.channelListing.channelLabel}) Bildirilen Listeleme Kodu:</strong>{' '}
                EAN: <code>{dispatchResult.channelListing.listingBarcode ?? '—'}</code> · SKU:{' '}
                <code>{dispatchResult.channelListing.listingSku ?? '—'}</code>
                {dispatchResult.channelListing.warning && (
                  <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>{dispatchResult.channelListing.warning}</div>
                )}
              </div>

              <table>
                <thead>
                  <tr>
                    <th>ERP Seri No</th>
                    <th>Fiziksel Kaynak</th>
                    <th>Müşteriye Giden Sevkiyat EAN Barkodu</th>
                    <th>Çıktığı Depo / Raf</th>
                    <th>Derece</th>
                    <th>Yeni Durum</th>
                  </tr>
                </thead>
                <tbody>
                  {dispatchResult.dispatchedUnits.map((du) => (
                    <tr key={du.unitId}>
                      <td><span className="code-pill">{du.erpSerial}</span></td>
                      <td>
                        {du.sourceChannel ? SUPPLIER_CHANNEL_TR[du.sourceChannel] ?? du.sourceChannel : '—'}
                        <div className="muted" style={{ fontSize: 11.5 }}>{du.sourceProductName}</div>
                      </td>
                      <td>
                        <span className="code-pill" style={{ fontWeight: 700, background: '#dcfce7', color: '#166534' }}>
                          {du.customerShippedBarcode}
                        </span>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {du.warehouseName ? `${du.warehouseName} / ${du.locationCode}` : '—'}{' '}
                        {du.warehouseCategory && `(${WAREHOUSE_CATEGORY_TR[du.warehouseCategory] ?? du.warehouseCategory})`}
                      </td>
                      <td>{du.qcGrade ?? '—'}</td>
                      <td><span className="badge ACTIVE">{UNIT_STATUS_TR[du.newStatus] ?? du.newStatus}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {mainTab === 'warehouses' && (
      <>
      {/* Rafa Yerleştirme (Putaway) Kuyruğu */}
      {canPutaway && (
        <div className="card flush" style={{ borderLeft: '4px solid var(--accent)' }}>
          <div className="card-header">
            <h2>Rafa Yerleştirme Bekleyen Cihazlar ({putawayQ.data?.length ?? 0})</h2>
            <span className="badge neutral">{selectedPutawayIds.length} seçili</span>
          </div>
          <div style={{ padding: '14px 18px' }}>
            {/* ── 2 ADIMLI BARKOD OKUTMA İSTASYONU (CİHAZ ETİKETİ → RAF ETİKETİ) ── */}
            <div
              style={{
                backgroundColor: '#f8fafc',
                border: '2px solid #cbd5e1',
                borderRadius: 8,
                padding: '16px 20px',
                marginBottom: 20,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>⚡ Seri Barkod Okuyucu ile Rafa Yerleştirme İstasyonu</span>
                    <span className="badge neutral" style={{ fontSize: 11 }}>Sesli Onay Aktif 🔔</span>
                  </h3>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                    Adım 1: Cihazın KK güncel ERP seri / derece etiketini okutun → Adım 2: Yerleştirilecek Rafın etiketini okutun.
                  </div>
                </div>
                {activeScannedUnit && (
                  <button type="button" className="sm" onClick={cancelActiveScan}>
                    ✕ İşlemi İptal Et / Yeni Cihaz
                  </button>
                )}
              </div>

              {barcodeStep === 'STEP1_UNIT' ? (
                <form onSubmit={handleScanUnit} style={{ display: 'flex', gap: 8 }}>
                  <input
                    ref={unitInputRef}
                    autoFocus
                    placeholder="1. ADIM: Cihazın ERP seri / barkod etiketini okutun…"
                    value={unitBarcodeInput}
                    onChange={(e) => setUnitBarcodeInput(e.target.value)}
                    style={{ flex: 1, padding: '10px 14px', fontSize: 15, fontWeight: 600, borderColor: 'var(--accent)' }}
                  />
                  <button type="submit" className="primary" disabled={!unitBarcodeInput.trim()}>
                    Okut / Seç
                  </button>
                </form>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {activeScannedUnit && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        backgroundColor: '#eff6ff',
                        border: '1px solid #bfdbfe',
                        borderRadius: 6,
                        padding: '10px 14px',
                        flexWrap: 'wrap',
                        gap: 10,
                      }}
                    >
                      <div>
                        <span className="badge ACTIVE" style={{ marginRight: 8 }}>
                          Derece: {activeScannedUnit.qcGrade ?? 'A'}
                        </span>
                        {activeScannedUnit.altCode && (
                          <span className="code-pill" style={{ marginRight: 8, background: '#eef2ff', color: '#3730a3' }}>
                            🔗 {activeScannedUnit.altCode}
                          </span>
                        )}
                        <strong style={{ fontSize: 14 }}>{activeScannedUnit.variant.product.name}</strong>
                        <span className="muted" style={{ marginLeft: 8, fontSize: 13 }}>
                          (ERP Seri: <code>{activeScannedUnit.erpSerial}</code>)
                        </span>
                        {activeScannedUnit.suggestedShelves && activeScannedUnit.suggestedShelves.length > 0 && (
                          <div style={{ fontSize: 12, color: '#1e40af', marginTop: 4 }}>
                            💡 Raf Önerisi: Aynı gruptaki ürünler şu an{' '}
                            {activeScannedUnit.suggestedShelves
                              .map((s) => `${s.warehouseName} / ${s.locationCode} (${s.count} adet)`)
                              .join(', ')}{' '}
                            rafında bulunuyor.
                          </div>
                        )}
                      </div>
                      <div className="badge neutral">
                        Öneri: {SUGGESTED_CAT_TR[activeScannedUnit.suggestedWarehouseCategory] ?? activeScannedUnit.suggestedWarehouseCategory}
                      </div>
                    </div>
                  )}

                  <form onSubmit={handleScanShelf} style={{ display: 'flex', gap: 8 }}>
                    <input
                      ref={shelfInputRef}
                      autoFocus
                      placeholder="2. ADIM: Şimdi yerleştireceğiniz RAFA ait etiket barkodunu okutun (örn. RAF-A1)…"
                      value={shelfBarcodeInput}
                      onChange={(e) => setShelfBarcodeInput(e.target.value)}
                      style={{
                        flex: 1,
                        padding: '10px 14px',
                        fontSize: 15,
                        fontWeight: 600,
                        borderColor: '#22c55e',
                        backgroundColor: '#f0fdf4',
                      }}
                    />
                    <button type="submit" className="primary" style={{ backgroundColor: '#16a34a', borderColor: '#16a34a' }} disabled={busy || !shelfBarcodeInput.trim()}>
                      {busy ? 'Yerleştiriliyor…' : '✓ Rafa Yerleştir (Bip 🔔)'}
                    </button>
                  </form>
                </div>
              )}
            </div>

            <form onSubmit={addPutawayBySerial} className="toolbar" style={{ marginBottom: 12 }}>
              <input
                placeholder="ERP Seri No okutarak yerleştirme listesine ekle…"
                value={putawaySerial}
                onChange={(e) => setPutawaySerial(e.target.value)}
                style={{ flex: 1 }}
              />
              <button type="submit" disabled={!putawaySerial.trim()}>
                Seriyi Seç
              </button>
            </form>

            <form onSubmit={submitPutaway} className="row" style={{ alignItems: 'flex-end', marginBottom: 14 }}>
              <div className="field" style={{ flex: 2, marginBottom: 0 }}>
                <label>Hedef Depo &amp; Raf Kodu *</label>
                <select value={putawayLocationId} onChange={(e) => setPutawayLocationId(e.target.value)} required>
                  <option value="">Hedef raf seçiniz…</option>
                  {allTargetLocations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Yerleştirme Notu (Opsiyonel)</label>
                <input value={putawayNote} onChange={(e) => setPutawayNote(e.target.value)} placeholder="Raf notu…" />
              </div>
              <div>
                <button className="primary" disabled={busy || selectedPutawayIds.length === 0 || !putawayLocationId}>
                  Seçili Cihazları Rafa Yerleştir ({selectedPutawayIds.length})
                </button>
              </div>
            </form>

            <table>
              <thead>
                <tr>
                  <th style={{ width: 34 }}>
                    <input
                      type="checkbox"
                      checked={
                        (putawayQ.data?.length ?? 0) > 0 &&
                        selectedPutawayIds.length === (putawayQ.data?.length ?? 0)
                      }
                      onChange={(e) =>
                        setSelectedPutawayIds(e.target.checked ? (putawayQ.data ?? []).map((u) => u.id) : [])
                      }
                    />
                  </th>
                  <th>ERP Seri</th>
                  <th>Ürün &amp; Kategori</th>
                  <th>Derece</th>
                  <th>QC Yorumu</th>
                  <th>Önerilen Depo</th>
                  <th>Çıkış Fişi</th>
                </tr>
              </thead>
              <tbody>
                {putawayQ.data?.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedPutawayIds.includes(u.id)}
                        onChange={() => togglePutaway(u.id)}
                      />
                    </td>
                    <td><span className="code-pill">{u.erpSerial}</span></td>
                    <td>
                      <Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link>
                      {u.altCode && (
                        <span className="code-pill" style={{ marginLeft: 6, fontSize: 11, background: '#eef2ff', color: '#3730a3' }}>
                          🔗 {u.altCode}
                        </span>
                      )}
                      {u.categoryPath && u.categoryPath.length > 0 && (
                        <CategoryPath categoryPath={u.categoryPath} style={{ marginTop: 2 }} />
                      )}
                      {u.suggestedShelves && u.suggestedShelves.length > 0 && (
                        <div style={{ fontSize: 11, color: '#1e40af', marginTop: 2 }}>
                          💡 Aynı gruptakiler: {u.suggestedShelves.map((s) => `${s.locationCode} (${s.count})`).join(', ')}
                        </div>
                      )}
                    </td>
                    <td><span className="badge ACTIVE">{u.qcGrade ?? '—'}</span></td>
                    <td style={{ fontSize: 12.5 }}>{u.qcNotes || <span className="muted">—</span>}</td>
                    <td>
                      <span className="badge neutral">
                        {SUGGESTED_CAT_TR[u.suggestedWarehouseCategory] ?? u.suggestedWarehouseCategory}
                      </span>
                    </td>
                    <td>{u.latestRelease ? <span className="code-pill">{u.latestRelease.releaseNo}</span> : '—'}</td>
                  </tr>
                ))}
                {!putawayQ.isLoading && (putawayQ.data?.length ?? 0) === 0 && (
                  <tr>
                    <td colSpan={7} className="muted">Rafa yerleştirme bekleyen cihaz yok.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Seçili Depo veya Raf İçeriği */}
      {scope && (
        <div className="card flush" style={{ borderLeft: '4px solid var(--accent)' }}>
          <div className="card-header">
            <h2>
              {scope.type === 'warehouse' ? 'Depo İçeriği:' : 'Raf İçeriği:'} {scope.label}{' '}
              {unitsQ.data && <span className="badge neutral" style={{ marginLeft: 8 }}>{unitsQ.data.total} cihaz</span>}
            </h2>
            <button type="button" className="sm" onClick={() => setScope(null)}>
              Kapat
            </button>
          </div>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <input
                placeholder="ERP seri no, barkod, SKU veya ürün adı ara…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ width: 280 }}
              />
              <select value={gradeFilter} onChange={(e) => setGradeFilter(e.target.value)}>
                <option value="">Tüm dereceler</option>
                {QC_GRADES.map((g) => (
                  <option key={g} value={g}>
                    Derece {g}
                  </option>
                ))}
              </select>
              {(search || gradeFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setGradeFilter('');
                  }}
                >
                  Filtreleri Temizle
                </button>
              )}
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>ERP Seri No</th>
                <th>Ürün Adı</th>
                <th>Barkod</th>
                <th>Raf Kodu</th>
                <th>Derece</th>
                <th>QC Yorumu</th>
                <th>Durum</th>
              </tr>
            </thead>
            <tbody>
              {unitsQ.data?.items.map((u) => (
                <tr key={u.id}>
                  <td><span className="code-pill">{u.erpSerial.trim()}</span></td>
                  <td><Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link></td>
                  <td><span className="code-pill">{u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku}</span></td>
                  <td><span className="code-pill">{u.location?.code ?? '—'}</span></td>
                  <td>{u.qcGrade ? <strong>{u.qcGrade}</strong> : '—'}</td>
                  <td style={{ fontSize: 12.5 }}>{u.qcNotes || <span className="muted">—</span>}</td>
                  <td><span className={`badge ${u.status === 'SELLABLE' ? 'ACTIVE' : 'DRAFT'}`}>{UNIT_STATUS_TR[u.status] ?? u.status}</span></td>
                </tr>
              ))}
              {unitsQ.isLoading && (
                <tr>
                  <td colSpan={7} className="muted">Cihazlar yükleniyor…</td>
                </tr>
              )}
              {!unitsQ.isLoading && unitsQ.data?.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted">Bu konumda/filtrede kayıtlı cihaz bulunamadı.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {canManageWh && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
          <form className="card" style={{ marginBottom: 0 }} onSubmit={createWh}>
            <h2 style={{ marginTop: 0 }}>Yeni Depo Tanımla</h2>
            <div className="row">
              <div className="field">
                <label>Depo Kodu *</label>
                <input value={whCode} onChange={(e) => setWhCode(e.target.value)} placeholder="Örn. SAGLAM-2" required />
              </div>
              <div className="field">
                <label>Depo Adı *</label>
                <input value={whName} onChange={(e) => setWhName(e.target.value)} placeholder="Örn. Ek Sağlam Depo" required />
              </div>
            </div>
            <div className="field">
              <label>Depo Kategorisi</label>
              <select value={whCategory} onChange={(e) => setWhCategory(e.target.value)}>
                <option value="SELLABLE">Sağlam Ürün Deposu</option>
                <option value="OUTLET">Outlet / İkinci Kalite Deposu</option>
                <option value="DAMAGED_BOX">Kutu Hasarlı Deposu</option>
                <option value="GENERAL">Genel / Operasyon</option>
              </select>
            </div>
            <button className="primary">Depo Oluştur</button>
          </form>

          <form className="card" style={{ marginBottom: 0 }} onSubmit={createLoc}>
            <h2 style={{ marginTop: 0 }}>Depoya Raf / Göz Kodu Ekle</h2>
            <div className="field">
              <label>Hedef Depo *</label>
              <select value={locTargetWh} onChange={(e) => setLocTargetWh(e.target.value)} required>
                <option value="">Seçiniz…</option>
                {q.data?.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code ?? w.name} — {w.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="row">
              <div className="field">
                <label>Özgün Raf Kodu *</label>
                <input value={locCode} onChange={(e) => setLocCode(e.target.value)} placeholder="Örn. SGL-RAF-C01" required />
              </div>
              <div className="field">
                <label>Lokasyon Türü</label>
                <select value={locType} onChange={(e) => setLocType(e.target.value)}>
                  {Object.entries(LOCATION_TYPE_TR).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <button className="primary">Raf Kodu Ekle</button>
          </form>
        </div>
      )}

      {q.data?.map((w) => {
        const totalInWh = w.locations.reduce((s, l) => s + (l._count?.units ?? 0), 0);
        return (
          <div key={w.id} className="card flush">
            <div className="card-header">
              <h2
                style={{ cursor: 'pointer' }}
                onClick={() => setScope({ type: 'warehouse', id: w.id, label: `${w.code ?? w.name} — ${w.name}` })}
              >
                <span className="code-pill" style={{ marginRight: 8 }}>{w.code ?? 'DEPO'}</span>
                {w.name}
              </h2>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className="badge neutral">{w.locations.length} raf · {totalInWh} cihaz</span>
                <button
                  type="button"
                  className="sm primary"
                  onClick={() => setScope({ type: 'warehouse', id: w.id, label: `${w.code ?? w.name} — ${w.name}` })}
                >
                  Depodaki Ürünleri Gör
                </button>
              </div>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Raf / Lokasyon Kodu</th>
                  <th>Tür</th>
                  <th>Üzerindeki Fiziksel Cihaz</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {w.locations.map((l) => (
                  <tr
                    key={l.id}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setScope({ type: 'location', id: l.id, label: `${w.code ?? w.name} / ${l.code}` })}
                  >
                    <td><span className="code-pill">{l.code}</span></td>
                    <td>{LOCATION_TYPE_TR[l.type] ?? l.type}</td>
                    <td><strong>{l._count?.units ?? 0}</strong> adet</td>
                    <td>
                      <button
                        type="button"
                        className="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          setScope({ type: 'location', id: l.id, label: `${w.code ?? w.name} / ${l.code}` });
                        }}
                      >
                        Raftaki Ürünler
                      </button>
                    </td>
                  </tr>
                ))}
                {w.locations.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">Henüz raf kodu eklenmemiş.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        );
      })}
      </>
      )}
    </>
  );
}
