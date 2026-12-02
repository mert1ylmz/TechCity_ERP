import { FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { LabelPrintModal, PrintableLabel } from '../components/LabelPrintModal';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { playScanBeep as playBeep } from '../utils/scanSound';
import { PersonRef, UNIT_RECEIPT_KIND_TR, UNIT_STATUS_TR } from '../types';

interface GoodsTripSummary {
  id: string;
  status: string;
  statusLabel: string;
  destinationName: string;
  referenceNo: string;
  supplierName: string | null;
  assignedTo: PersonRef | null;
  assignees?: PersonRef[];
  handedOverTo: PersonRef | null;
  receivers?: PersonRef[];
  arrivedAtWarehouseAt: string | null;
  counts: { total: number; received: number; waiting: number };
}

interface TripDetail {
  id: string;
  batchId: string;
  status: string;
  statusLabel: string;
  deliveryMode?: string;
  destinationName: string;
  arrivedAtWarehouseAt: string | null;
  handedOverAt: string | null;
  receiverAcceptedAt: string | null;
  goodsReceiveStartedAt: string | null;
  goodsReceiveCompletedAt: string | null;
  completionNote: string | null;
  assignedTo: PersonRef | null;
  assignees?: PersonRef[];
  handedOverTo: PersonRef | null;
  receivers?: PersonRef[];
  counts: { preAccepted: number; goodsReceived: number; waitingGoodsReceipt: number; unserializedCount?: number };
  batch: { id: string; referenceNo: string; supplierName: string | null; supplierChannel?: string };
  inboundPackages?: {
    id: string;
    packageId: string;
    packageBarcode: string;
    waybillNo?: string | null;
    isWaybillMissing: boolean;
    status: string;
    expectedQty?: number | null;
    scannedQty: number;
    openedAt: string;
  }[];
  packageIssues?: {
    id: string;
    inboundPackageId?: string | null;
    lpn: string;
    issueType: 'DAMAGED' | 'MISSING_ITEM' | 'EMPTY_BOX' | 'WRONG_ITEM';
    description: string;
    createdAt: string;
  }[];
  units: {
    id: string;
    erpSerial: string;
    barcodeCode: string | null;
    altCode?: string;
    receiptKind?: string;
    extraNote?: string | null;
    isBarcodeCorrected?: boolean;
    barcodeCorrectionNote?: string | null;
    lpn?: string | null;
    inboundPackageId?: string | null;
    isUnbilledExtra?: boolean;
    status: string;
    preAcceptedAt: string | null;
    goodsReceivedAt: string | null;
    goodsReceivedByName?: string | null;
    productId?: string;
    productName: string;
    sku: string;
  }[];
}

interface ScanResult {
  generatedSerial?: boolean;
  unit: {
    id: string;
    erpSerial: string;
    productName: string;
    barcodeCode: string | null;
    altCode?: string;
    receiptKind?: string;
    extraNote?: string | null;
    goodsReceivedAt: string;
  };
  progress: { total: number; received: number; waiting: number };
}

function fmt(iso?: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function GoodsReceipt({ isActiveTab = true }: { isActiveTab?: boolean } = {}) {
  const { tripId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { confirm, prompt } = useUiFeedback();

  const [serialInput, setSerialInput] = useState('');
  const [tripSearch, setTripSearch] = useState('');
  const [completionNote, setCompletionNote] = useState('');
  const [scanLog, setScanLog] = useState<{ erpSerial: string; productName: string; receiptKind?: string; at: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [selectedReceiverIds, setSelectedReceiverIds] = useState<string[]>([]);
  const [pkgBarcodeInput, setPkgBarcodeInput] = useState('');
  const [pkgWaybillInput, setPkgWaybillInput] = useState('');
  const [pkgWaybillMissing, setPkgWaybillMissing] = useState(false);
  const [activePackageId, setActivePackageId] = useState('');
  const [lpnInput, setLpnInput] = useState('');
  const [eanInput, setEanInput] = useState('');
  const [withoutLpn, setWithoutLpn] = useState(false);
  const [closePkgModal, setClosePkgModal] = useState<{
    pkgId: string;
    packageId: string;
    scannedQty: number;
    mode: 'WAYBILL' | 'NO_WAYBILL';
    waybillNo: string;
    linesText: string;
  } | null>(null);
  const [boxMissingAlert, setBoxMissingAlert] = useState<{
    packageId: string;
    waybillNo?: string | null;
    items: Array<{
      label: string;
      sku?: string;
      expectedQty: number;
      scannedQty: number;
      missingQty: number;
      expectedUnitCost?: number | null;
      missingTotalCost?: number | null;
    }>;
  } | null>(null);
  const [issueModal, setIssueModal] = useState<{
    lpn: string;
    issueType: 'DAMAGED' | 'MISSING_ITEM' | 'EMPTY_BOX' | 'WRONG_ITEM';
    description: string;
  } | null>(null);
  const lpnInputRef = useRef<HTMLInputElement>(null);
  const eanInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastScanGuardRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const meQ = useQuery({
    queryKey: ['me'],
    queryFn: () => api<{ permissions: string[] }>('/auth/me'),
  });
  const canManageWarehouse = Boolean(
    meQ.data?.permissions.includes('warehouse.manage') || meQ.data?.permissions.includes('user.manage'),
  );

  const receiversQ = useQuery({
    queryKey: ['staff-goods-receipt-receivers'],
    queryFn: () => api<{ id: string; fullName: string; roles: string[] }[]>('/workflow/staff?permission=goods_receipt.receivers'),
    enabled: canManageWarehouse,
  });

  const listQ = useQuery({
    queryKey: ['goods-receipt-trips'],
    queryFn: () => api<GoodsTripSummary[]>('/workflow/trips/goods-receipt'),
    refetchInterval: 3000,
  });

  const activeId = tripId ?? '';
  const tripQ = useQuery({
    queryKey: ['trip', activeId],
    queryFn: () => api<TripDetail>(`/workflow/trips/${activeId}`),
    enabled: Boolean(activeId),
    refetchInterval: (query) => {
      const st = query.state.data?.status;
      if (!activeId || st === 'COMPLETED' || st === 'CANCELLED') return false;
      return 2000;
    },
  });

  useEffect(() => {
    if (!tripId && listQ.data && listQ.data.length > 0) {
      const preferred =
        listQ.data.find((t) => t.status === 'HANDED_OVER' || t.status === 'RECEIVING') ?? listQ.data[0];
      nav(`/mal-kabul/${preferred.id}`, { replace: true });
    }
  }, [tripId, listQ.data, nav]);

  useEffect(() => {
    setError('');
    setSuccess('');
    setScanLog([]);
    setCompletionNote('');
  }, [activeId]);

  useEffect(() => {
    const ids = tripQ.data?.receivers?.map((r) => r.id) ?? (tripQ.data?.handedOverTo ? [tripQ.data.handedOverTo.id] : []);
    setSelectedReceiverIds(ids);
    const openPkg = tripQ.data?.inboundPackages?.find((p) => p.status === 'OPEN');
    if (openPkg && !activePackageId) {
      setActivePackageId(openPkg.id);
    }
  }, [tripQ.data?.id, tripQ.data?.receivers, tripQ.data?.handedOverTo, tripQ.data?.inboundPackages]);

  useEffect(() => {
    if (!activeId) return;
    const es = new EventSource(`/api/workflow/trips/${activeId}/events`);
    es.onmessage = () => {
      qc.invalidateQueries({ queryKey: ['trip', activeId] });
      qc.invalidateQueries({ queryKey: ['goods-receipt-trips'] });
    };
    return () => {
      es.close();
    };
  }, [activeId, qc]);

  const trip = tripQ.data;
  const canScan = trip?.status === 'HANDED_OVER' || trip?.status === 'RECEIVING';
  const isSystemAdmin = Boolean(meQ.data?.permissions.includes('user.manage'));
  const isAmazon = trip?.batch.supplierChannel === 'AMAZON';
  const activePkg = trip?.inboundPackages?.find((p) => p.id === activePackageId && p.status === 'OPEN') ?? null;
  const activePkgUnits = activePkg ? trip?.units.filter((u) => u.inboundPackageId === activePkg.id) ?? [] : [];

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ['goods-receipt-trips'] });
    qc.invalidateQueries({ queryKey: ['trip', activeId] });
    qc.invalidateQueries({ queryKey: ['workflow-batches'] });
    qc.invalidateQueries({ queryKey: ['my-tasks'] });
    qc.invalidateQueries({ queryKey: ['units'] });
    qc.invalidateQueries({ queryKey: ['products'] });
  };

  const acceptDelivery = async () => {
    if (!trip) return;
    let exceptionNote: string | undefined;
    if (waitingUnits.length > 0) {
      if (!isSystemAdmin) {
        setError('Tüm ürünler tam okutulmadan Teslimatı Aldım onayı verilemez.');
        return;
      }
      const note = await prompt({
        title: 'İstisnai Teslim Alma Onayı',
        message: `Henüz okutulmamış ${waitingUnits.length} ürün var. İstisnai Sistem Yöneticisi onayı için açıklama girin:`,
        placeholder: 'İstisna gerekçesini yazın…',
        required: true,
        confirmLabel: 'Teslimatı Onayla',
      });
      if (note === null || !note.trim()) return;
      exceptionNote = note.trim();
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/workflow/trips/${trip.id}/transition`, {
        method: 'POST',
        body: JSON.stringify({ action: 'RECEIVER_ACCEPT', ...(exceptionNote ? { note: exceptionNote } : {}) }),
      });
      setSuccess('Teslimat onaylandı.');
      refreshAll();
      setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 100);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const isDirectWarehouse = trip?.deliveryMode === 'DIRECT_WAREHOUSE';

  const prepareDirectSerials = async () => {
    if (!trip) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{
        createdCount: number;
        createdUnits: {
          id: string;
          erpSerial: string;
          barcodeCode: string | null;
          altCode?: string;
          productName: string;
          variantSku: string;
        }[];
      }>(`/workflow/trips/${trip.id}/direct-prepare-serials`, { method: 'POST' });
      if (res.createdUnits?.length > 0) {
        setPrintLabels(
          res.createdUnits.map((u) => ({
            unitId: u.id,
            erpSerial: u.erpSerial,
            barcodeCode: u.barcodeCode ?? u.variantSku ?? u.erpSerial,
            productName: u.productName,
            altCode: u.altCode || undefined,
          })),
        );
        setSuccess(
          `${res.createdCount} adet ürün için 10 haneli ERP seri numarası hazırlandı! Etiketleri yazdırıp ürünlere yapıştırabilirsiniz.`,
        );
      } else {
        setSuccess('Tüm beklenen ürünlerin ERP seri numaraları zaten hazırlanmış.');
      }
      refreshAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const scanErpSerial = async (serial: string) => {
    if (!trip || !serial.trim()) return;
    const norm = serial.trim().toLowerCase();
    const now = Date.now();
    if (lastScanGuardRef.current.code === norm && now - lastScanGuardRef.current.at < 1800) {
      return;
    }
    lastScanGuardRef.current = { code: norm, at: now };
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<ScanResult>(`/workflow/trips/${trip.id}/goods-receipt/scan`, {
        method: 'POST',
        body: JSON.stringify({ erpSerial: serial.trim() }),
      });
      playBeep(true);
      setScanLog((prev) => [
        {
          erpSerial: res.unit.erpSerial,
          productName: res.unit.productName,
          receiptKind: res.unit.receiptKind,
          at: new Date().toLocaleTimeString('tr-TR'),
        },
        ...prev,
      ].slice(0, 30));
      if (res.generatedSerial) {
        setPrintLabels([
          {
            unitId: res.unit.id,
            erpSerial: res.unit.erpSerial,
            barcodeCode: res.unit.barcodeCode ?? res.unit.erpSerial,
            productName: res.unit.productName,
            altCode: res.unit.altCode || undefined,
          },
        ]);
      }
      const kindTag =
        res.unit.receiptKind === 'EXTRA'
          ? ' [MANUEL OLARAK EKLENDİ]'
          : res.unit.receiptKind === 'SUBSTITUTE'
            ? ' [İKAME / MUADİL]'
            : '';
      setSuccess(
        `${res.unit.erpSerial} (${res.unit.productName}${kindTag})${res.generatedSerial ? ' yeni ERP seri üretildi ve' : ''} İç Kabul Deposuna alındı. (${res.progress.received} / ${res.progress.total})`,
      );
      refreshAll();
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  const handleSubmitScan = (e: FormEvent) => {
    e.preventDefault();
    const s = serialInput.trim();
    if (!s) return;
    setSerialInput('');
    scanErpSerial(s);
  };

  const scanAllErpSerials = async () => {
    if (!trip || waitingUnits.length === 0) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ scannedCount: number; progress: { total: number; received: number; waiting: number } }>(
        `/workflow/trips/${trip.id}/goods-receipt/scan-all`,
        { method: 'POST' },
      );
      playBeep(true);
      setSuccess(
        `${res.scannedCount} ürünün tamamı toplu olarak İç Kabul Deposuna alındı. (${res.progress.received} / ${res.progress.total})`,
      );
      refreshAll();
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const commitPartialBatch = async () => {
    if (!trip || receivedUnits.length === 0) return;
    const ok = await confirm({
      title: 'Kısmi Kabul Onayı',
      message: `Şu ana kadar okutulan ${receivedUnits.length} adet ürünü bir batch (kısmi kabul) olarak onaylayıp depoya yerleştirmeye açmak istiyor musunuz?\n\nKalan ${waitingUnits.length} ürünü okutmaya devam edebilirsiniz.`,
      confirmLabel: 'Batch Olarak Onayla',
    });
    if (!ok) {
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ committedCount: number; remainingCount: number }>(
        `/workflow/trips/${trip.id}/goods-receipt/commit-batch`,
        { method: 'POST' },
      );
      playBeep(true);
      setSuccess(
        `✓ ${res.committedCount} adet ürün batch olarak kabul edildi ve depoya yerleştirmeye açıldı. (Kalan: ${res.remainingCount})`,
      );
      refreshAll();
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // USB Barkod Okuyucu global dinleyicisi
  const scanBufferRef = useRef({ text: '', lastTime: 0 });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isActiveTab || !canScan || busy) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const now = Date.now();
      if (now - scanBufferRef.current.lastTime > 120) scanBufferRef.current.text = '';
      scanBufferRef.current.lastTime = now;
      if (e.key === 'Enter') {
        const code = scanBufferRef.current.text.trim();
        scanBufferRef.current.text = '';
        if (code.length >= 3) {
          e.preventDefault();
          scanErpSerial(code);
        }
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        scanBufferRef.current.text += e.key;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const finishGoodsReceipt = async () => {
    if (!trip) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/workflow/trips/${trip.id}/transition`, {
        method: 'POST',
        body: JSON.stringify({ action: 'FINISH_GOODS_RECEIPT', note: completionNote || undefined }),
      });
      setSuccess('İç kabul tamamlandı. Ürünler İç Kabul Deposunda kalite kontrol sırasını bekliyor.');
      refreshAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const waitingUnits = trip?.units.filter((u) => u.status === 'PRE_ACCEPTED') ?? [];
  const receivedUnits = trip?.units.filter((u) => u.status !== 'PRE_ACCEPTED') ?? [];

  return (
    <>
      <div className="page-header">
        <div>
          <h1>İç Kabul (Tech City Deposu)</h1>
          <p className="page-subtitle">
            Dış kabulden gelen ürünlerin teslim alınıp 10 haneli ERP seri numaraları okutularak İç Kabul Deposuna alınması
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link to="/gorevlerim">
            <button>Görevlerim</button>
          </Link>
          <Link to="/cihazlar">
            <button>Cihazlar (Seri)</button>
          </Link>
        </div>
      </div>

      <div className="card">
        <div className="toolbar" style={{ marginBottom: 0, gap: 12, flexWrap: 'wrap' }}>
          <div className="field" style={{ marginBottom: 0, minWidth: 240, maxWidth: 300 }}>
            <label>Sefer / Parti No ile Filtrele</label>
            <input
              value={tripSearch}
              onChange={(e) => setTripSearch(e.target.value)}
              placeholder="Parti no, tedarikçi veya yer ara…"
            />
          </div>
          <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 320 }}>
            <label>Teslimat / Sefer Seçin</label>
            <select value={activeId} onChange={(e) => e.target.value && nav(`/mal-kabul/${e.target.value}`)}>
              <option value="">Sefer seçin…</option>
              {listQ.data
                ?.filter((t) => {
                  const q = tripSearch.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    t.referenceNo.toLowerCase().includes(q) ||
                    t.destinationName.toLowerCase().includes(q) ||
                    (t.supplierName ?? '').toLowerCase().includes(q)
                  );
                })
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.referenceNo} · {t.destinationName} ({t.counts.received}/{t.counts.total}) — {t.statusLabel}
                  </option>
                ))}
            </select>
          </div>
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {success && <div className="success">{success}</div>}

      {listQ.isLoading && (
        <div className="skeleton-card">
          <div className="skeleton-line" style={{ width: '35%', marginBottom: 10 }} />
          <div className="skeleton-line" style={{ width: '60%', height: 16 }} />
        </div>
      )}

      {!trip && !listQ.isLoading && (
        <div className="empty-state-card">
          <div className="empty-state-icon">📦</div>
          <div className="empty-state-title">İç kabul bekleyen veya seçili sefer bulunmuyor</div>
          <div className="empty-state-desc">
            Dış kabul ekibi ürünleri depoya teslim ettiğinde veya yukarıdaki listeden bir teslimat seçtiğinizde ERP seri okutma ekranı burada açılır.
          </div>
          <Link to="/on-kabul">
            <button type="button">Dış Kabul Seferlerini Gör →</button>
          </Link>
        </div>
      )}

      {trip && (
        <>
          <div className="card flush" style={{ borderLeft: '4px solid var(--accent)' }}>
            <div className="card-header">
              <div>
                <h2>
                  {trip.batch.referenceNo} · {trip.destinationName}{' '}
                  {isDirectWarehouse && (
                    <span className="badge ACTIVE" style={{ marginLeft: 8 }}>
                      📥 Doğrudan İç Kabul
                    </span>
                  )}
                  <span className={`badge ${trip.status === 'COMPLETED' ? 'ACTIVE' : 'DRAFT'}`} style={{ marginLeft: 8 }}>
                    {trip.statusLabel}
                  </span>
                </h2>
                <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                  Getiren:{' '}
                  <strong>
                    {trip.assignees?.length
                      ? trip.assignees.map((a) => a.name).join(', ')
                      : trip.assignedTo?.name ?? '—'}
                  </strong>{' '}
                  · Teslim Alan:{' '}
                  <strong>
                    {trip.receivers?.length
                      ? trip.receivers.map((r) => r.name).join(', ')
                      : trip.handedOverTo?.name ?? '—'}
                  </strong>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {isDirectWarehouse && !isAmazon && (trip.counts.unserializedCount ?? 0) > 0 && (
                  <button className="primary" disabled={busy} onClick={prepareDirectSerials}>
                    🏷️ ERP Serilerini Hazırla &amp; Etiket Bas ({trip.counts.unserializedCount} adet)
                  </button>
                )}
                {trip.units.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setPrintLabels(
                        trip.units.map((u) => ({
                          unitId: u.id,
                          erpSerial: u.erpSerial,
                          barcodeCode: u.barcodeCode ?? u.sku ?? u.erpSerial,
                          productName: u.productName,
                          altCode: u.altCode || undefined,
                        })),
                      )
                    }
                  >
                    🖨️ Tüm Etiketleri Yazdır ({trip.units.length})
                  </button>
                )}
                {trip.status === 'HANDED_OVER' && canManageWarehouse && (
                  <button
                    className="primary"
                    disabled={busy || (waitingUnits.length > 0 && !isSystemAdmin)}
                    title={
                      waitingUnits.length > 0 && !isSystemAdmin
                        ? 'Tüm ürünler okutulmadan teslimat onaylanamaz'
                        : undefined
                    }
                    onClick={acceptDelivery}
                  >
                    {waitingUnits.length > 0 && isSystemAdmin
                      ? 'Teslimatı Aldım (Yönetici İstisna Onayı)'
                      : 'Teslimatı Aldım (Onayla)'}
                  </button>
                )}
              </div>
            </div>

            <div style={{ padding: '14px 20px' }}>
              <div className="meta-grid">
                <div className="meta-item">
                  <label>Depoya Geliş / Teslim</label>
                  <div className="meta-value" style={{ fontSize: 13 }}>{fmt(trip.arrivedAtWarehouseAt)}</div>
                </div>
                <div className="meta-item">
                  <label>Depo Elemanı Onayı</label>
                  <div className="meta-value" style={{ fontSize: 13 }}>{fmt(trip.receiverAcceptedAt)}</div>
                </div>
                <div className="meta-item">
                  <label>İç Kabul İlerleme</label>
                  <div className="meta-value">
                    <strong>{trip.counts.goodsReceived}</strong> / {trip.counts.preAccepted} cihaz
                  </div>
                </div>
                <div className="meta-item">
                  <label>Okutulmayı Bekleyen</label>
                  <div className="meta-value" style={{ color: trip.counts.waitingGoodsReceipt > 0 ? 'var(--warn)' : 'var(--ok)' }}>
                    {trip.counts.waitingGoodsReceipt} cihaz
                  </div>
                </div>
              </div>
              {!isAmazon && canManageWarehouse && (receiversQ.data?.length ?? 0) > 0 && (
                <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>
                    İç Kabul Görevlileri (Birden fazla kişi aynı anda kontrol edebilir — Satın Alma atanamaz):
                  </div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    {receiversQ.data?.map((u) => {
                      const checked = selectedReceiverIds.includes(u.id);
                      return (
                        <label
                          key={u.id}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            fontSize: 12.5,
                            padding: '4px 8px',
                            borderRadius: 6,
                            border: '1px solid var(--border)',
                            background: checked ? '#eff6ff' : 'var(--surface)',
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedReceiverIds((prev) =>
                                e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id),
                              );
                            }}
                          />
                          <span>{u.fullName}</span>
                          {u.roles.length > 0 && (
                            <span className="muted" style={{ fontSize: 11 }}>({u.roles.join(', ')})</span>
                          )}
                        </label>
                      );
                    })}
                    <button
                      type="button"
                      className="sm primary"
                      disabled={busy || selectedReceiverIds.length === 0}
                      onClick={async () => {
                        setBusy(true);
                        setError('');
                        setSuccess('');
                        try {
                          await api(`/workflow/trips/${trip.id}/receivers`, {
                            method: 'POST',
                            body: JSON.stringify({ receiverIds: selectedReceiverIds }),
                          });
                          setSuccess('İç kabul görevlileri güncellendi.');
                          qc.invalidateQueries({ queryKey: ['trip', activeId] });
                          qc.invalidateQueries({ queryKey: ['goods-receipt-trips'] });
                        } catch (err) {
                          setError((err as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Görevlileri Kaydet
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {canScan && receivedUnits.length > 0 && (
            <div
              className="card"
              style={{
                marginBottom: 14,
                padding: '12px 16px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
                background: 'rgba(2, 132, 199, 0.08)',
                border: '1.5px solid #0284c7',
              }}
            >
              <div>
                <strong style={{ fontSize: 13.5 }}>📦 Kısmi Kabul (Batch Sistemi)</strong>
                <div className="muted" style={{ fontSize: 12 }}>
                  Şu ana kadar okutulan <strong>{receivedUnits.length}</strong> adet ürünü batch olarak kabul edip depoya yerleştirmeye açabilirsiniz.
                </div>
              </div>
              <button
                type="button"
                className="primary"
                style={{ background: '#0284c7', borderColor: '#0284c7', fontWeight: 700 }}
                disabled={busy}
                onClick={commitPartialBatch}
              >
                📦 Okutulanları Batch Yap ({receivedUnits.length})
              </button>
            </div>
          )}

          {canScan && isAmazon && (
            <div className="card" style={{ borderColor: '#60a5fa', background: '#f8fafc' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
                <h2 style={{ margin: 0, fontSize: 16 }}>
                  📦 Amazon Tek-Adım İç Kabul
                </h2>
                <Link to={`/alim-partileri/${trip.batch.id}`} className="muted" style={{ fontSize: 12.5 }}>
                  ← Alım Partisine Dön
                </Link>
              </div>

              {/* 3 Adımlı Sade Durum Çubuğu */}
              {(() => {
                const curStep = !activePkg ? 1 : 2;
                const stepsUi = [
                  { n: 1, title: '1. Koli Aç (Package ID)' },
                  { n: 2, title: '2. LPN + EAN Okut' },
                  { n: 3, title: '3. Koliyi Bitir & İrsaliye' },
                ];
                return (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, minmax(120px, 1fr))',
                      gap: 8,
                      marginBottom: 14,
                    }}
                  >
                    {stepsUi.map((s) => {
                      const active = curStep === s.n;
                      const done = curStep > s.n;
                      return (
                        <div
                          key={s.n}
                          style={{
                            padding: '8px 10px',
                            borderRadius: 8,
                            fontSize: 12.5,
                            fontWeight: active ? 700 : 500,
                            textAlign: 'center',
                            border: active ? '2px solid #2563eb' : done ? '1px solid #86efac' : '1px solid var(--border)',
                            background: active ? '#dbeafe' : done ? '#f0fdf4' : '#fff',
                            color: active ? '#1e3a8a' : done ? '#166534' : '#64748b',
                          }}
                        >
                          {done ? '✓ ' : ''}{s.title}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {/* Kolide Olmayıp İrsaliyede Olan Ürün Uyarısı */}
              {boxMissingAlert && boxMissingAlert.items.length > 0 && (
                <div
                  style={{
                    background: '#fef2f2',
                    border: '2px solid #dc2626',
                    borderRadius: 8,
                    padding: '12px 14px',
                    marginBottom: 14,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <strong style={{ color: '#991b1b', fontSize: 13.5 }}>
                      🚨 Kolide olması gereken bu ürün yok fakat irsaliyede var ({boxMissingAlert.packageId}
                      {boxMissingAlert.waybillNo ? ` · İrsaliye: ${boxMissingAlert.waybillNo}` : ''})
                    </strong>
                    <button type="button" className="sm" onClick={() => setBoxMissingAlert(null)}>
                      Gizle
                    </button>
                  </div>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: '#7f1d1d' }}>
                    {boxMissingAlert.items.map((item, idx) => (
                      <li key={idx}>
                        <strong>{item.label}</strong>
                        {item.sku ? ` (${item.sku})` : ''}: İrsaliye {item.expectedQty} adet / Kolide okutulan {item.scannedQty} adet →{' '}
                        <strong>{item.missingQty} adet kolide eksik</strong>
                        {item.expectedUnitCost != null && (
                          <>
                            {' '}· Belge 2 Birim Maliyet: <strong>{item.expectedUnitCost.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</strong>
                            {item.missingTotalCost != null && (
                              <> (Eksik Tutar: <strong>{item.missingTotalCost.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</strong>)</>
                            )}
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* AŞAMA 1: Yalnızca Aktif Koli Yokken Koli Aç */}
              {!activePkg ? (
                <div>
                  <div
                    style={{
                      background: '#fff',
                      border: '1.5px solid #93c5fd',
                      borderRadius: 8,
                      padding: 14,
                      marginBottom: 14,
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>
                      Adım 1: Paletten aldığınız kolinin Package ID barkodunu okutun
                    </div>
                    <div className="muted" style={{ fontSize: 12.5, marginBottom: 10 }}>
                      İrsaliyeyi koli bittiğinde soracağız; şimdi sadece koliyi açın.
                    </div>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const cleanPkg = pkgBarcodeInput.trim().replace(/\*/g, '-');
                        if (!cleanPkg) return;
                        setBusy(true);
                        setError('');
                        setSuccess('');
                        try {
                          const pkg = await api<{ id: string; packageId: string; packageBarcode: string }>(
                            `/workflow/trips/${trip.id}/packages/open`,
                            {
                              method: 'POST',
                              body: JSON.stringify({ packageBarcode: cleanPkg }),
                            },
                          );
                          setActivePackageId(pkg.id);
                          setPkgBarcodeInput('');
                          setSuccess(`Koli açıldı: ${pkg.packageId} — Şimdi içindeki ürünleri okutabilirsiniz.`);
                          refreshAll();
                          setTimeout(() => lpnInputRef.current?.focus(), 60);
                        } catch (err) {
                          setError((err as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                      style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
                    >
                      <input
                        className="mono"
                        autoFocus
                        placeholder="Örn: 22-QXNT5659_001 (İrsaliye / koli üzerindeki 22-... barkodu)"
                        value={pkgBarcodeInput}
                        onChange={(e) => setPkgBarcodeInput(e.target.value)}
                        style={{ flex: '1 1 260px', fontSize: 15, padding: '10px 12px' }}
                      />
                      <button type="submit" className="primary" disabled={busy || !pkgBarcodeInput.trim()}>
                        📦 Koliyi Aç ve Okutmaya Başla
                      </button>
                    </form>
                  </div>

                  {(trip.inboundPackages?.length ?? 0) > 0 && (
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>
                        Bu Teslimattaki Koliler ({trip.inboundPackages?.length ?? 0})
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {trip.inboundPackages?.map((p) => (
                          <div
                            key={p.id}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 8,
                              padding: '7px 10px',
                              borderRadius: 8,
                              fontSize: 12.5,
                              border: p.status === 'DISCREPANCY' ? '1.5px solid #dc2626' : '1px solid var(--border)',
                              background: p.status === 'DISCREPANCY' ? '#fef2f2' : '#fff',
                            }}
                          >
                            <strong>📦 {p.packageId}</strong>
                            <span className="muted">({p.scannedQty} ürün)</span>
                            {p.waybillNo && <span className="badge COMPLETED" style={{ fontSize: 10.5 }}>{p.waybillNo}</span>}
                            {p.isWaybillMissing && <span className="badge DRAFT" style={{ fontSize: 10.5 }}>İrsaliyesiz</span>}
                            {p.status === 'DISCREPANCY' && (
                              <span className="badge" style={{ fontSize: 10.5, background: '#fee2e2', color: '#991b1b' }}>
                                Eksik Ürün Var
                              </span>
                            )}
                            {p.status === 'OPEN' && (
                              <button
                                type="button"
                                className="sm primary"
                                onClick={() => {
                                  setActivePackageId(p.id);
                                  setTimeout(() => lpnInputRef.current?.focus(), 60);
                                }}
                              >
                                Devam Et
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {(trip.inboundPackages?.length ?? 0) > 0 &&
                    trip.inboundPackages?.every((p) => p.status !== 'OPEN') && (
                      <div
                        style={{
                          marginTop: 14,
                          paddingTop: 12,
                          borderTop: '1px solid var(--border)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 10,
                        }}
                      >
                        <span className="muted" style={{ fontSize: 12.5 }}>
                          Tüm açılan koliler tamamlandı. Bu teslimat oturumunu kapatabilirsiniz.
                        </span>
                        <button
                          type="button"
                          className="primary"
                          style={{ background: '#0284c7', borderColor: '#0284c7', fontWeight: 700 }}
                          disabled={busy || receivedUnits.length === 0}
                          onClick={commitPartialBatch}
                        >
                          📦 Okutulanları Batch Yap ({receivedUnits.length})
                        </button>
                        <button
                          type="button"
                          className="primary"
                          style={{ background: '#16a34a', borderColor: '#16a34a', fontWeight: 700 }}
                          disabled={busy}
                          onClick={finishGoodsReceipt}
                        >
                          ✓ İç Kabulü Bitir
                        </button>
                      </div>
                    )}
                </div>
              ) : (
                /* AŞAMA 2: Açık Koli İçindeki Ürünleri Okut */
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                      padding: '12px 14px',
                      borderRadius: 8,
                      background: '#dbeafe',
                      border: '1.5px solid #3b82f6',
                      marginBottom: 12,
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 15, color: '#1e3a8a' }}>
                        📦 Aktif Koli: {activePkg.packageId} · {activePkg.scannedQty} ürün okutuldu
                      </div>
                      <div style={{ fontSize: 12, color: '#1e40af' }}>
                        Her ürün için önce LPN barkodunu okutun (etiketi sökün), sonra EAN barkodunu okutun.
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="sm"
                        onClick={() => setActivePackageId('')}
                      >
                        ← Başka Koli
                      </button>
                      <button
                        type="button"
                        className="primary"
                        style={{ background: '#0f766e', borderColor: '#0f766e', fontWeight: 700 }}
                        disabled={busy}
                        onClick={() =>
                          setClosePkgModal({
                            pkgId: activePkg.id,
                            packageId: activePkg.packageId,
                            scannedQty: activePkg.scannedQty,
                            mode: activePkg.isWaybillMissing ? 'NO_WAYBILL' : 'WAYBILL',
                            waybillNo: activePkg.waybillNo ?? '',
                            linesText: '',
                          })
                        }
                      >
                        ✓ Bu Koliyi Bitirdim
                      </button>
                    </div>
                  </div>

                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const cleanLpn = lpnInput.trim().replace(/\*/g, '-');
                      const cleanEan = eanInput.trim().replace(/\*/g, '-');
                      if ((!withoutLpn && !cleanLpn) || !cleanEan) return;
                      setBusy(true);
                      setError('');
                      setSuccess('');
                      try {
                        const res = await api<ScanResult & { unit: { lpn?: string | null } }>(
                          `/workflow/trips/${trip.id}/amazon-lpn-scan`,
                          {
                            method: 'POST',
                            body: JSON.stringify({
                              inboundPackageId: activePkg.id,
                              lpn: withoutLpn ? undefined : cleanLpn,
                              withoutLpn,
                              barcode: cleanEan,
                            }),
                          },
                        );
                        playBeep(true);
                        setLpnInput('');
                        setEanInput('');
                        setSuccess(
                          `✓ ERP Seri: ${res.unit.erpSerial} ↔ LPN: ${res.unit.lpn ?? 'YOK'} — ${res.unit.productName}`,
                        );
                        refreshAll();
                        setPrintLabels([
                          {
                            unitId: res.unit.id,
                            erpSerial: res.unit.erpSerial,
                            barcodeCode: res.unit.barcodeCode ?? cleanEan,
                            productName: res.unit.productName,
                            altCode: res.unit.altCode ?? undefined,
                          },
                        ]);
                        setTimeout(() => lpnInputRef.current?.focus(), 60);
                      } catch (err) {
                        playBeep(false);
                        setError((err as Error).message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                    style={{
                      background: '#fff',
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      padding: 14,
                      marginBottom: 12,
                    }}
                  >
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
                      <input
                        ref={lpnInputRef}
                        className="mono"
                        autoFocus
                        disabled={withoutLpn}
                        placeholder="1) LPN okutun (veya Test LPN Üret)…"
                        value={lpnInput}
                        onChange={(e) => setLpnInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && lpnInput.trim()) {
                            e.preventDefault();
                            eanInputRef.current?.focus();
                          }
                        }}
                        style={{ flex: '1 1 200px', fontSize: 14.5, padding: '9px 11px' }}
                      />
                      <button
                        type="button"
                        className="sm"
                        disabled={busy || withoutLpn}
                        onClick={() => {
                          const rnd = `LPN-TEST-${Math.floor(100000 + Math.random() * 900000)}`;
                          setLpnInput(rnd);
                          setTimeout(() => eanInputRef.current?.focus(), 30);
                        }}
                      >
                        🧪 Test LPN Üret
                      </button>
                      <input
                        ref={eanInputRef}
                        className="mono"
                        placeholder="2) LPN'i söküp EAN okutun…"
                        value={eanInput}
                        onChange={(e) => setEanInput(e.target.value)}
                        style={{ flex: '1 1 220px', fontSize: 14.5, padding: '9px 11px' }}
                      />
                      <button
                        type="submit"
                        className="primary"
                        disabled={busy || (!withoutLpn && !lpnInput.trim()) || !eanInput.trim()}
                      >
                        ✓ Ürünü Okut &amp; Kaydet
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="sm danger"
                        disabled={busy || !lpnInput.trim()}
                        onClick={() =>
                          setIssueModal({
                            lpn: lpnInput.trim().replace(/\*/g, '-'),
                            issueType: 'DAMAGED',
                            description: '',
                          })
                        }
                      >
                        ⚠️ Sorunlu LPN Bildir
                      </button>
                      {isSystemAdmin && (
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                          <input
                            type="checkbox"
                            checked={withoutLpn}
                            onChange={(e) => setWithoutLpn(e.target.checked)}
                          />
                          LPN&apos;siz (Yönetici)
                        </label>
                      )}
                    </div>
                  </form>

                  {/* Aktif Kolide Okutulan Ürünler */}
                  <div className="card flush" style={{ marginBottom: 0 }}>
                    <div className="card-header">
                      <strong style={{ fontSize: 13.5 }}>
                        Bu Kolide Okutulan Ürünler ({activePkgUnits.length})
                      </strong>
                    </div>
                    {activePkgUnits.length === 0 ? (
                      <div className="muted" style={{ padding: '12px 16px', fontSize: 12.5 }}>
                        Bu koliden henüz ürün okutulmadı. Yukarıdan LPN ve EAN okutarak ekleyin.
                      </div>
                    ) : (
                      <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                        <table>
                          <thead>
                            <tr>
                              <th>ERP Seri</th>
                              <th>LPN</th>
                              <th>Ürün</th>
                              <th>EAN</th>
                            </tr>
                          </thead>
                          <tbody>
                            {activePkgUnits.map((u) => (
                              <tr key={u.id}>
                                <td><span className="code-pill">{u.erpSerial}</span></td>
                                <td className="mono" style={{ fontSize: 12 }}>{u.lpn ?? '—'}</td>
                                <td style={{ fontSize: 12.5 }}>{u.productName}</td>
                                <td className="mono" style={{ fontSize: 12 }}>{u.barcodeCode ?? u.sku}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {(trip.packageIssues?.length ?? 0) > 0 && (
                <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <strong style={{ fontSize: 12.5, color: '#991b1b' }}>
                      ⚠️ LPN Sorun Kayıtları ({trip.packageIssues?.length ?? 0})
                    </strong>
                    <button
                      type="button"
                      className="sm"
                      onClick={() => {
                        const rows = [
                          ['LPN', 'Sorun Türü', 'Açıklama', 'Tarih'],
                          ...(trip.packageIssues ?? []).map((iss) => [
                            iss.lpn,
                            iss.issueType,
                            iss.description.replace(/"/g, '""'),
                            fmt(iss.createdAt),
                          ]),
                        ];
                        const csv = rows.map((r) => r.map((c) => `"${c}"`).join(',')).join('\n');
                        const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `amazon-lpn-sorunlari-${trip.batch.referenceNo}.csv`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                    >
                      📥 Amazon LPN Raporu (CSV)
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                    {trip.packageIssues?.map((iss) => (
                      <div key={iss.id} style={{ padding: '4px 8px', borderRadius: 6, background: '#fef2f2', color: '#7f1d1d' }}>
                        <span className="code-pill">{iss.lpn}</span> · <strong>{iss.issueType}</strong> — {iss.description}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {canScan && !isAmazon && (
            <div className="responsive-split-grid">
              <form className="card" style={{ marginBottom: 0 }} onSubmit={handleSubmitScan}>
                <h2 style={{ marginTop: 0 }}>
                  {isDirectWarehouse ? 'ERP Seri No veya Ürün Barkodu Okut' : 'ERP Seri Numarası Okut'}
                </h2>
                <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
                  {isDirectWarehouse ? (
                    <>
                      Tedarikçi doğrudan teslim etti: Hazırlanan <strong>10 haneli ERP seri numarasını</strong> veya henüz seri basılmadıysa ürünün <strong>EAN/SKU barkodunu</strong> okutun.
                    </>
                  ) : (
                    <>
                      Dış kabulde yapıştırılan <strong>10 haneli ERP seri barkodunu</strong> (S) okutun. Okutulan ürün{' '}
                      <strong>İç Kabul Deposu</strong>&apos;na alınır.
                    </>
                  )}
                </p>
                <div className="toolbar" style={{ marginBottom: 14 }}>
                  <input
                    ref={inputRef}
                    autoFocus
                    placeholder={
                      isDirectWarehouse
                        ? '10 haneli ERP seri veya ürün EAN/SKU okutun…'
                        : '10 haneli ERP seri numarasını okutun…'
                    }
                    value={serialInput}
                    onChange={(e) => setSerialInput(e.target.value)}
                    style={{ flex: 1, fontSize: 16, padding: '10px 12px', fontFamily: 'monospace' }}
                  />
                  <button className="primary" disabled={busy || !serialInput.trim()}>
                    Kabul Et
                  </button>
                  {waitingUnits.length > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={scanAllErpSerials}
                      style={{ whiteSpace: 'nowrap' }}
                    >
                      Tüm Ürünlerin Serisini Okut ({waitingUnits.length})
                    </button>
                  )}
                </div>

                <div style={{ paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                  {waitingUnits.length > 0 && (
                    <div className="field">
                      <label>Eksik ürün varsa açıklama zorunludur ({waitingUnits.length} ürün henüz okutulmadı)</label>
                      <input
                        value={completionNote}
                        onChange={(e) => setCompletionNote(e.target.value)}
                        placeholder="Örn. 1 adet araçta unutuldu / eksik geldi…"
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    className={waitingUnits.length === 0 ? 'primary' : ''}
                    disabled={busy || (waitingUnits.length > 0 && !completionNote.trim())}
                    onClick={finishGoodsReceipt}
                  >
                    {waitingUnits.length === 0 ? 'İç Kabulü Tamamla ✓' : 'Eksik Açıklamasıyla İç Kabulü Tamamla'}
                  </button>
                </div>
              </form>

              <div className="card flush" style={{ marginBottom: 0 }}>
                <div className="card-header">
                  <h2>Son Okutulan ERP Seriler ({scanLog.length})</h2>
                </div>
                {scanLog.length === 0 ? (
                  <div className="muted" style={{ padding: '16px 20px', fontSize: 13 }}>
                    Henüz ERP seri okutulmadı. Okutucuyla seri barkodunu okutun veya listeden simüle edin.
                  </div>
                ) : (
                  <div style={{ maxHeight: 260, overflowY: 'auto' }}>
                    <table>
                      <thead>
                        <tr>
                          <th>Saat</th>
                          <th>ERP Seri No</th>
                          <th>Tür</th>
                          <th>Ürün</th>
                        </tr>
                      </thead>
                      <tbody>
                        {scanLog.slice(0, 8).map((s, idx) => (
                          <tr key={`${s.erpSerial}-${idx}`}>
                            <td className="muted" style={{ fontSize: 12 }}>{s.at}</td>
                            <td><span className="code-pill">{s.erpSerial}</span></td>
                            <td>
                              <span
                                className="badge DRAFT"
                                style={
                                  s.receiptKind === 'EXTRA'
                                    ? { background: '#fef3c7', color: '#92400e' }
                                    : s.receiptKind === 'SUBSTITUTE'
                                      ? { background: '#dbeafe', color: '#1e40af' }
                                      : undefined
                                }
                              >
                                {UNIT_RECEIPT_KIND_TR[s.receiptKind ?? 'PLANNED'] ?? 'Planlanan'}
                              </span>
                            </td>
                            <td style={{ fontSize: 13 }}>{s.productName}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Bekleyen (Yolda) ve İç Kabul Edilen Cihazlar */}
          {waitingUnits.length > 0 && (
            <div className="card flush">
              <div className="card-header">
                <h2>Okutulmayı Bekleyen Ürünler ({waitingUnits.length})</h2>
                <span className="muted" style={{ fontSize: 12 }}>
                  Dış kabulde seri verilen ancak henüz İç Kabulde okutulmayan cihazlar
                </span>
              </div>
              <div style={{ maxHeight: 360, overflowY: 'auto', overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>ERP Seri No</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Tür</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Dış Kabul Zamanı</th>
                    {canScan && <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Simülasyon</th>}
                  </tr>
                </thead>
                <tbody>
                  {waitingUnits.map((u) => {
                    const rowBg = u.isBarcodeCorrected
                      ? '#f3e8ff'
                      : u.receiptKind === 'SUBSTITUTE'
                        ? '#eff6ff'
                        : u.receiptKind === 'EXTRA'
                          ? '#fffbeb'
                          : undefined;
                    return (
                    <tr key={u.id} style={rowBg ? { background: rowBg } : undefined}>
                      <td><span className="code-pill">{u.erpSerial}</span></td>
                      <td>
                        <span
                          className="badge DRAFT"
                          style={
                            u.receiptKind === 'EXTRA'
                              ? { background: '#fef3c7', color: '#92400e' }
                              : u.receiptKind === 'SUBSTITUTE'
                                ? { background: '#dbeafe', color: '#1e40af', fontWeight: 700 }
                                : undefined
                          }
                        >
                          {UNIT_RECEIPT_KIND_TR[u.receiptKind ?? 'PLANNED'] ?? 'Planlanan'}
                        </span>
                        {u.isBarcodeCorrected && (
                          <div style={{ marginTop: 3 }}>
                            <span className="badge" style={{ background: '#ede9fe', color: '#6d28d9', fontSize: 10.5, fontWeight: 700 }}>
                              ⚠️ Yeniden Okutuldu
                            </span>
                          </div>
                        )}
                      </td>
                      <td>
                        {u.productId ? <Link to={`/urunler/${u.productId}`}>{u.productName}</Link> : u.productName}
                        {u.isBarcodeCorrected && (
                          <div style={{ fontSize: 11.5, color: '#6d28d9', fontWeight: 600, marginTop: 2 }}>
                            ⚠️ Dış kabulde yanlış barkod düzeltilip yeniden okutuldu — kontrol ediniz.
                            {u.barcodeCorrectionNote ? ` (${u.barcodeCorrectionNote})` : ''}
                          </div>
                        )}
                        {u.receiptKind === 'SUBSTITUTE' && (
                          <div style={{ fontSize: 11.5, color: '#1d4ed8', fontWeight: 600, marginTop: 2 }}>
                            ⚠️ İkame ürün — kontrol ediniz.
                          </div>
                        )}
                        {u.lpn && (
                          <div style={{ marginTop: 2 }}>
                            <span className="code-pill" style={{ fontSize: 10.5, background: '#f0fdf4', borderColor: '#bbf7d0' }}>
                              LPN: {u.lpn}
                            </span>
                          </div>
                        )}
                        {u.extraNote && <div className="muted" style={{ fontSize: 11.5 }}>{u.extraNote}</div>}
                      </td>
                      <td><span className="code-pill">{u.barcodeCode ?? u.sku}</span></td>
                      <td className="muted" style={{ fontSize: 12.5 }}>{fmt(u.preAcceptedAt)}</td>
                      {canScan && (
                        <td>
                          <button type="button" className="sm" disabled={busy} onClick={() => scanErpSerial(u.erpSerial)}>
                            Seriyi Okut
                          </button>
                        </td>
                      )}
                    </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          )}

          {receivedUnits.length > 0 && (
            <div className="card flush">
              <div className="card-header">
                <h2>İç Kabul Deposuna Alınanlar ({receivedUnits.length})</h2>
              </div>
              <div style={{ maxHeight: 360, overflowY: 'auto', overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>ERP Seri No</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Tür</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Durum</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Okutan</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>İç Kabul Zamanı</th>
                  </tr>
                </thead>
                <tbody>
                  {receivedUnits.slice(0, 50).map((u) => {
                    const rowBg = u.isBarcodeCorrected
                      ? '#f3e8ff'
                      : u.receiptKind === 'SUBSTITUTE'
                        ? '#eff6ff'
                        : u.receiptKind === 'EXTRA'
                          ? '#fffbeb'
                          : undefined;
                    return (
                    <tr key={u.id} style={rowBg ? { background: rowBg } : undefined}>
                      <td><span className="code-pill">{u.erpSerial}</span></td>
                      <td>
                        <span
                          className="badge DRAFT"
                          style={
                            u.receiptKind === 'EXTRA'
                              ? { background: '#fef3c7', color: '#92400e' }
                              : u.receiptKind === 'SUBSTITUTE'
                                ? { background: '#dbeafe', color: '#1e40af', fontWeight: 700 }
                                : undefined
                          }
                        >
                          {UNIT_RECEIPT_KIND_TR[u.receiptKind ?? 'PLANNED'] ?? 'Planlanan'}
                        </span>
                        {u.isBarcodeCorrected && (
                          <div style={{ marginTop: 3 }}>
                            <span className="badge" style={{ background: '#ede9fe', color: '#6d28d9', fontSize: 10.5, fontWeight: 700 }}>
                              ⚠️ Yeniden Okutuldu
                            </span>
                          </div>
                        )}
                      </td>
                      <td>
                        {u.productId ? <Link to={`/urunler/${u.productId}`}>{u.productName}</Link> : u.productName}
                        {u.isBarcodeCorrected && (
                          <div style={{ fontSize: 11.5, color: '#6d28d9', fontWeight: 600, marginTop: 2 }}>
                            ⚠️ Dış kabulde yeniden okutulan ürün
                          </div>
                        )}
                        {u.receiptKind === 'SUBSTITUTE' && (
                          <div style={{ fontSize: 11.5, color: '#1d4ed8', fontWeight: 600, marginTop: 2 }}>
                            ⚠️ İkame ürün
                          </div>
                        )}
                        {u.lpn && (
                          <div style={{ marginTop: 2 }}>
                            <span className="code-pill" style={{ fontSize: 10.5, background: '#f0fdf4', borderColor: '#bbf7d0' }}>
                              LPN: {u.lpn}
                            </span>
                          </div>
                        )}
                        {u.extraNote && <div className="muted" style={{ fontSize: 11.5 }}>{u.extraNote}</div>}
                      </td>
                      <td><span className="code-pill">{u.barcodeCode ?? u.sku}</span></td>
                      <td><span className="badge ACTIVE">{UNIT_STATUS_TR[u.status] ?? u.status}</span></td>
                      <td className="muted" style={{ fontSize: 12.5 }}>{u.goodsReceivedByName ?? '—'}</td>
                      <td className="muted" style={{ fontSize: 12.5 }}>{fmt(u.goodsReceivedAt)}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </>
      )}

      {printLabels && (
        <LabelPrintModal
          labels={printLabels}
          onClose={() => setPrintLabels(null)}
        />
      )}

      {issueModal && trip && (
        <div className="modal-backdrop" onClick={() => setIssueModal(null)}>
          <form
            className="modal"
            style={{ maxWidth: 460, width: '95%' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!issueModal.description.trim()) return;
              setBusy(true);
              setError('');
              try {
                await api(`/workflow/trips/${trip.id}/package-issues`, {
                  method: 'POST',
                  body: JSON.stringify({
                    inboundPackageId: activePackageId || undefined,
                    lpn: issueModal.lpn,
                    issueType: issueModal.issueType,
                    description: issueModal.description.trim(),
                  }),
                });
                setIssueModal(null);
                setLpnInput('');
                setSuccess(`LPN sorun kaydı oluşturuldu: ${issueModal.lpn}`);
                refreshAll();
                setTimeout(() => lpnInputRef.current?.focus(), 60);
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <h2>⚠️ Amazon LPN Sorun Bildirimi</h2>
            <div className="field">
              <label>LPN Barkodu</label>
              <input className="mono" readOnly value={issueModal.lpn} style={{ background: 'var(--surface-subtle)' }} />
            </div>
            <div className="field">
              <label>Sorun Türü *</label>
              <select
                value={issueModal.issueType}
                onChange={(e) =>
                  setIssueModal({
                    ...issueModal,
                    issueType: e.target.value as 'DAMAGED' | 'MISSING_ITEM' | 'EMPTY_BOX' | 'WRONG_ITEM',
                  })
                }
              >
                <option value="DAMAGED">Hasarlı Ürün</option>
                <option value="MISSING_ITEM">Eksik Ürün / Parça</option>
                <option value="EMPTY_BOX">Boş Kutu</option>
                <option value="WRONG_ITEM">Yanlış Ürün</option>
              </select>
            </div>
            <div className="field">
              <label>Açıklama (Zorunlu) *</label>
              <textarea
                required
                rows={3}
                value={issueModal.description}
                onChange={(e) => setIssueModal({ ...issueModal, description: e.target.value })}
                placeholder="Örn: LPN etiketi sağlam fakat kutu ezik / içi boş…"
              />
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setIssueModal(null)}>Vazgeç</button>
              <button type="submit" className="danger" disabled={busy || !issueModal.description.trim()}>
                Sorunu Kaydet
              </button>
            </div>
          </form>
        </div>
      )}

      {closePkgModal && trip && (
        <div className="modal-backdrop" onClick={() => setClosePkgModal(null)}>
          <form
            className="modal"
            style={{ maxWidth: 560, width: '96%' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              if (closePkgModal.mode === 'WAYBILL' && !closePkgModal.waybillNo.trim()) {
                setError('İrsaliye yüklenecekse İrsaliye No girmelisiniz veya "İrsaliyesiz Koli" seçmelisiniz.');
                return;
              }
              const parsedRows: Array<{ materialDesc?: string; sku?: string; asin?: string; quantity: number }> = [];
              if (closePkgModal.mode === 'WAYBILL' && closePkgModal.linesText.trim()) {
                for (const rawLine of closePkgModal.linesText.split(/\r?\n/)) {
                  const line = rawLine.trim();
                  if (!line) continue;
                  if (/^(irsaliye\s*no|kolibarkod|urunadi|ürün\s*adı)/i.test(line)) continue;
                  const parts = line.split(/[;\t,|]+/).map((p) => p.trim()).filter(Boolean);
                  if (parts.length >= 2) {
                    const lastNum = Number(parts[parts.length - 1]);
                    const hasQtyTail = Number.isFinite(lastNum) && lastNum > 0;
                    const qty = hasQtyTail ? Math.round(lastNum) : 1;
                    const midEnd = hasQtyTail ? parts.length - 1 : parts.length;
                    const first = parts[0];
                    const has4ColWaybill = parts.length >= 4 && /^22[-_]/i.test(parts[1]);
                    const isPkgPrefix = !has4ColWaybill && parts.length >= 3 && /^22[-_]/i.test(first);
                    const isCodePrefix = !has4ColWaybill && !isPkgPrefix && /^amz|^b0|^86|^40|^0/i.test(first);
                    const desc = has4ColWaybill
                      ? parts.slice(2, midEnd).join(' ')
                      : isPkgPrefix
                      ? parts.slice(1, midEnd).join(' ')
                      : parts.slice(0, midEnd).join(' ') || first;
                    parsedRows.push({
                      materialDesc: desc,
                      sku: isCodePrefix ? first : undefined,
                      quantity: qty,
                    });
                  } else {
                    parsedRows.push({ materialDesc: line, quantity: 1 });
                  }
                }
              }

              setBusy(true);
              setError('');
              setSuccess('');
              try {
                const res = await api<{
                  packageId: string;
                  waybillNo?: string | null;
                  waybillMissing?: boolean;
                  missingFromBox?: Array<{
                    label: string;
                    sku?: string;
                    expectedQty: number;
                    scannedQty: number;
                    missingQty: number;
                  }>;
                }>(`/workflow/trips/${trip.id}/packages/${closePkgModal.pkgId}/close`, {
                  method: 'POST',
                  body: JSON.stringify({
                    waybillMissing: closePkgModal.mode === 'NO_WAYBILL',
                    waybillNo: closePkgModal.mode === 'NO_WAYBILL' ? undefined : closePkgModal.waybillNo.trim(),
                    waybillRows: parsedRows,
                  }),
                });
                if ((res.missingFromBox?.length ?? 0) > 0) {
                  setBoxMissingAlert({
                    packageId: res.packageId,
                    waybillNo: res.waybillNo,
                    items: res.missingFromBox!,
                  });
                }
                if (activePackageId === closePkgModal.pkgId) setActivePackageId('');
                setClosePkgModal(null);
                setSuccess(
                  res.waybillMissing
                    ? `✓ Koli tamamlandı (${res.packageId}) — İrsaliyesiz olarak işaretlendi (E-İrsaliye geldiğinde eşleştirilecek).`
                    : (res.missingFromBox?.length ?? 0) > 0
                    ? `⚠️ Koli tamamlandı (${res.packageId}) — İrsaliyede olup kolide olmayan ${res.missingFromBox!.length} ürün tespit edildi!`
                    : `✓ Koli (${res.packageId}) irsaliye (${res.waybillNo}) ile eşleştirilip tamamlandı.`,
                );
                refreshAll();
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <h2>✓ Bu Koliyi Bitirdim — {closePkgModal.packageId}</h2>
            <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
              Bu koliden toplam <strong>{closePkgModal.scannedQty}</strong> ürün okutuldu. Koli üzerindeki irsaliye durumunu seçin:
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
              <button
                type="button"
                className={closePkgModal.mode === 'WAYBILL' ? 'primary' : ''}
                onClick={() => setClosePkgModal({ ...closePkgModal, mode: 'WAYBILL' })}
              >
                📄 İrsaliye Yükle &amp; Eşleştir
              </button>
              <button
                type="button"
                className={closePkgModal.mode === 'NO_WAYBILL' ? 'primary' : ''}
                style={closePkgModal.mode === 'NO_WAYBILL' ? { background: '#d97706', borderColor: '#d97706' } : undefined}
                onClick={() => setClosePkgModal({ ...closePkgModal, mode: 'NO_WAYBILL' })}
              >
                ⚠️ İrsaliyesiz Koli
              </button>
            </div>

            {closePkgModal.mode === 'WAYBILL' ? (
              <>
                <div className="field">
                  <label>İrsaliye / Belge No *</label>
                  <input
                    className="mono"
                    required
                    value={closePkgModal.waybillNo}
                    onChange={(e) => setClosePkgModal({ ...closePkgModal, waybillNo: e.target.value })}
                    placeholder="Örn: AMZ2026000001"
                  />
                </div>
                <div className="field">
                  <label>Fiziki İrsaliye Satırları (İrsaliyeNo ; 22-... Barkod ; Ürün Adı ; Adet) — veya CSV/TXT yükleyin</label>
                  <input
                    type="file"
                    accept=".csv,.txt"
                    style={{ marginBottom: 6 }}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const txt = await f.text();
                      let detectedWaybill = '';
                      for (const rawLine of txt.split(/\r?\n/)) {
                        const l = rawLine.trim();
                        if (!l || /^(irsaliye\s*no|kolibarkod|urunadi|ürün\s*adı)/i.test(l)) continue;
                        const cols = l.split(/[;\t,|]+/).map((p) => p.trim()).filter(Boolean);
                        if (cols.length >= 4 && /^22[-_]/i.test(cols[1])) {
                          detectedWaybill = cols[0];
                          break;
                        }
                      }
                      setClosePkgModal((prev) =>
                        prev
                          ? {
                              ...prev,
                              waybillNo: detectedWaybill || prev.waybillNo,
                              linesText: txt,
                            }
                          : prev,
                      );
                    }}
                  />
                  <textarea
                    rows={4}
                    value={closePkgModal.linesText}
                    onChange={(e) => setClosePkgModal({ ...closePkgModal, linesText: e.target.value })}
                    placeholder={'Örn:\nAMZ2026000001;22-QXNT5659_001;GP ReCyko+ 800 mAh Pil (AAA, Micro, HR 03, NiMH, 1,2V);1\nPolaroid 600 için renkli film;1'}
                  />
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    İrsaliye No içeren CSV seçildiğinde üstteki İrsaliye No alanı otomatik doldurulur; kolide olmayan ürün varsa kırmızı uyarı çıkar.
                  </span>
                </div>
              </>
            ) : (
              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', padding: 12, borderRadius: 8, fontSize: 12.5, color: '#92400e', marginBottom: 12 }}>
                Bu koli <strong>İrsaliyesiz Koli</strong> olarak kapatılacak. Ertesi gün e-İrsaliye geldiğinde gün içinde alınan ürünlerle otomatik eşleştirilecektir.
              </div>
            )}

            <div className="modal-actions">
              <button type="button" onClick={() => setClosePkgModal(null)}>
                Vazgeç
              </button>
              <button type="submit" className="primary" disabled={busy}>
                Koliyi Bitir &amp; Kaydet
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
