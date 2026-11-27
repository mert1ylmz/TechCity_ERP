import { FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { LabelPrintModal, PrintableLabel } from '../components/LabelPrintModal';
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
  batch: { id: string; referenceNo: string; supplierName: string | null };
  units: {
    id: string;
    erpSerial: string;
    barcodeCode: string | null;
    altCode?: string;
    receiptKind?: string;
    extraNote?: string | null;
    isBarcodeCorrected?: boolean;
    barcodeCorrectionNote?: string | null;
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

  const [serialInput, setSerialInput] = useState('');
  const [tripSearch, setTripSearch] = useState('');
  const [completionNote, setCompletionNote] = useState('');
  const [scanLog, setScanLog] = useState<{ erpSerial: string; productName: string; receiptKind?: string; at: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [selectedReceiverIds, setSelectedReceiverIds] = useState<string[]>([]);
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
  }, [tripQ.data?.id, tripQ.data?.receivers, tripQ.data?.handedOverTo]);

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
      const note = window.prompt(
        `Henüz okutulmamış ${waitingUnits.length} ürün var. İstisnai Sistem Yöneticisi onayı için açıklama girin:`,
        '',
      );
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
                {isDirectWarehouse && (trip.counts.unserializedCount ?? 0) > 0 && (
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
              {canManageWarehouse && (receiversQ.data?.length ?? 0) > 0 && (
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

          {canScan && (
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
    </>
  );
}
