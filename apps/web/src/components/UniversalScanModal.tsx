import { FormEvent, Fragment, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import {
  BARCODE_TYPE_TR,
  EquivalenceChannelMapping,
  EquivalenceGroupDetail,
  StageBucketCounts,
  SUPPLIER_CHANNEL_TR,
  UNIT_STATUS_TR,
  WAREHOUSE_CATEGORY_TR,
} from '../types';
import { LabelPrintModal, PrintableLabel } from './LabelPrintModal';

interface ScanUnitVariantResult {
  scanLevel: 'UNIT_SERIAL';
  scannedCode: string;
  breadcrumb: {
    group: { id: string; altCode: string; canonicalName: string; memberCount: number } | null;
    variant: {
      variantId: string;
      productId: string;
      productName: string;
      brandName: string;
      sku: string;
      sourceChannel: string | null;
      primaryBarcode: string;
    };
    unit: { id: string; erpSerial: string };
  };
  unit: {
    id: string;
    erpSerial: string;
    status: string;
    qcGrade: string | null;
    qcNotes: string | null;
    originalBarcodeCode: string;
    barcodeCode: string;
    customerShippedBarcode: string;
    receiptKind: string;
    extraNote: string | null;
    warehouseId: string | null;
    warehouseName: string | null;
    warehouseCategory: string | null;
    locationCode: string | null;
    locationType: string | null;
    purchaseBatch: { id: string; referenceNo: string; supplierName: string | null; supplierChannel: string } | null;
    goodsReceivedAt: string | null;
    qcCompletedAt: string | null;
    createdAt: string;
    imageUrl: string | null;
    barcodes: { id: string; code: string; codeType: string; isPrimary: boolean; supplierChannel?: string | null }[];
    channelListings: EquivalenceChannelMapping[];
    movements: {
      id: string;
      at: string;
      type: string;
      note: string | null;
      from?: { code: string; warehouse?: { name: string } } | null;
      to?: { code: string; warehouse?: { name: string } } | null;
    }[];
  };
}

interface ScanVariantEanResult {
  scanLevel: 'VARIANT_EAN';
  scannedCode: string;
  matches: {
    variantId: string;
    productId: string;
    productName: string;
    model: string | null;
    brandName: string;
    categoryName: string;
    imageUrl: string | null;
    sku: string;
    sourceChannel: string | null;
    primaryBarcode: string;
    barcodes: { id: string; code: string; codeType: string; isPrimary: boolean; supplierChannel?: string | null; isAutoAbsorbed?: boolean }[];
    stageCounts: StageBucketCounts;
    shelfBreakdown: { warehouseName: string; warehouseCategory: string; locationCode: string; count: number }[];
    units: {
      id: string;
      erpSerial: string;
      originalBarcodeCode: string;
      status: string;
      qcGrade: string | null;
      warehouseName: string | null;
      warehouseCategory: string | null;
      locationCode: string | null;
    }[];
    equivalenceGroup: {
      id: string;
      altCode: string;
      canonicalName: string;
      memberCount: number;
      channelMappings: EquivalenceChannelMapping[];
      siblings: {
        variantId: string;
        productId: string;
        productName: string;
        sku: string;
        sourceChannel: string | null;
        primaryBarcode: string;
      }[];
    } | null;
  }[];
}

interface ScanGroupResult {
  scanLevel: 'GROUP';
  scannedCode: string;
  resolvedFromAlias?: string;
  group: EquivalenceGroupDetail;
}

type ScanResponse = ScanGroupResult | ScanVariantEanResult | ScanUnitVariantResult;

function StagePills({ counts }: { counts: StageBucketCounts }) {
  const pills: { label: string; value: number; bg: string; fg: string }[] = [
    { label: 'Dış Kabul (Yolda)', value: counts.preAccepted, bg: '#f1f5f9', fg: '#475569' },
    { label: 'Mal Kabul Deposu', value: counts.staging, bg: '#fef3c7', fg: '#92400e' },
    { label: 'Kalite Kontrol', value: counts.qc, bg: '#e0f2fe', fg: '#0369a1' },
    { label: 'Rafa Kaldırılacak', value: counts.pendingPutaway, bg: '#ede9fe', fg: '#5b21b6' },
    { label: 'Satılabilir (Rafta)', value: counts.sellable, bg: '#dcfce7', fg: '#166534' },
    { label: 'Serviste', value: counts.service, bg: '#fee2e2', fg: '#991b1b' },
    { label: 'Rezerve / Paket', value: counts.reserved, bg: '#ffedd5', fg: '#9a3412' },
    { label: 'Satıldı', value: counts.sold, bg: '#f3f4f6', fg: '#374151' },
  ].filter((p) => p.value > 0);

  if (pills.length === 0) {
    return <span className="muted" style={{ fontSize: 12 }}>Henüz fiziksel stok hareketi yok (Toplam: 0)</span>;
  }

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {pills.map((p) => (
        <span
          key={p.label}
          style={{
            background: p.bg,
            color: p.fg,
            fontSize: 11.5,
            fontWeight: 600,
            padding: '3px 8px',
            borderRadius: 999,
          }}
        >
          {p.label}: {p.value}
        </span>
      ))}
    </div>
  );
}

export function UniversalScanModal({
  initialCode = '',
  onClose,
}: {
  initialCode?: string;
  onClose: () => void;
}) {
  const [code, setCode] = useState(initialCode);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [data, setData] = useState<ScanResponse | null>(null);
  const [expandedVariantUnits, setExpandedVariantUnits] = useState<string | null>(null);
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const runScan = async (targetCode: string) => {
    const clean = targetCode.trim();
    if (clean.length < 2) {
      setErr('En az 2 karakterli bir Alternatif Kod (TCH-ALT-...), EAN barkod veya ERP Seri No okutun.');
      return;
    }
    setCode(clean);
    setBusy(true);
    setErr('');
    setExpandedVariantUnits(null);
    try {
      const res = await api<ScanResponse>(`/catalog/identity/scan?code=${encodeURIComponent(clean)}`);
      setData(res);
    } catch (e) {
      setData(null);
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    inputRef.current?.focus();
    if (initialCode.trim().length >= 2) {
      void runScan(initialCode);
    }
  }, [initialCode]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runScan(code);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        style={{ width: 'min(980px, 96vw)', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <div>
            <h2 style={{ margin: 0 }}>🔍 3 Seviyeli Barkod / Alternatif Kod / Seri Sorgula</h2>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
              <strong>TCH-ALT-...</strong> → Grup · <strong>EAN / HB / ASIN</strong> → Gruptaki Ürün ·{' '}
              <strong>ERP Seri No</strong> → Stoktaki Tekil Cihaz
            </div>
          </div>
          <button type="button" onClick={onClose}>
            ✕ Kapat
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <input
            ref={inputRef}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Barkod, TCH-ALT-001 veya 10 haneli ERP Seri okutun…"
            style={{ flex: 1, fontFamily: 'monospace', fontSize: 14 }}
          />
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Sorgulanıyor…' : 'Sorgula'}
          </button>
        </form>

        {err && <div className="error">{err}</div>}

        {/* ── SEVİYE 1: GROUP (TCH-ALT-XXX) ── */}
        {data?.scanLevel === 'GROUP' && (
          <div>
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 8,
                background: '#eef2ff',
                border: '1px solid #c7d2fe',
                marginBottom: 12,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="badge ACTIVE" style={{ fontSize: 11 }}>Seviye 1 · Alternatif Kod Grubu</span>
                  <span className="code-pill" style={{ fontWeight: 700, fontSize: 14 }}>{data.group.group.altCode}</span>
                  {data.resolvedFromAlias && (
                    <span className="muted" style={{ fontSize: 12 }}>
                      (Eski kod <code>{data.resolvedFromAlias}</code> üzerinden yönlendirildi)
                    </span>
                  )}
                  {data.group.isOutOfStock && (
                    <span className="badge DRAFT">Stok Tükendi (0) · Grup Kalıcı Aktif</span>
                  )}
                </div>
                <div style={{ fontSize: 15, fontWeight: 700, marginTop: 6 }}>{data.group.group.canonicalName}</div>
                <div style={{ marginTop: 8 }}>
                  <StagePills counts={data.group.totalsByStage} />
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {data.group.members.length} Kaynak · Depoda: <strong>{data.group.totalPhysical}</strong> · Satılabilir:{' '}
                  <strong>{data.group.totalSellable}</strong>
                </div>
                <div style={{ marginTop: 6, display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                  <Link to={`/alternatif-kodlar?code=${encodeURIComponent(data.group.group.altCode)}`} onClick={onClose}>
                    <button type="button" className="sm primary">Alternatif Kodlar Sayfasında Yönet →</button>
                  </Link>
                </div>
              </div>
            </div>

            {/* Raf kategorisi kırılımı */}
            {Object.keys(data.group.sellableByWarehouseCategory).length > 0 && (
              <div style={{ marginBottom: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="muted" style={{ fontSize: 12 }}>Satılabilir Raf Dağılımı (KK / Raf Bazlı):</span>
                {Object.entries(data.group.sellableByWarehouseCategory).map(([cat, cnt]) => (
                  <span key={cat} className="badge ACTIVE">
                    {WAREHOUSE_CATEGORY_TR[cat] ?? cat}: {cnt}
                  </span>
                ))}
              </div>
            )}

            {/* Kaynak x Aşama Matrisi */}
            <h3 style={{ fontSize: 13.5, marginBottom: 6 }}>Kaynak × Aşama Matrisi (Tıklayarak EAN veya Seri Detayına İnin)</h3>
            <div className="table-wrap" style={{ marginBottom: 14 }}>
              <table>
                <thead>
                  <tr>
                    <th>Tedarikçi / Kaynak</th>
                    <th>Ürün &amp; SKU</th>
                    <th>Orijinal EAN / Kod</th>
                    <th>Mal Kabul</th>
                    <th>KK</th>
                    <th>Rafta</th>
                    <th>Diğer</th>
                    <th>Toplam</th>
                    <th>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {data.group.members.map((m) => (
                    <Fragment key={m.variantId}>
                      <tr>
                        <td>
                          <strong>{m.sourceChannel ? SUPPLIER_CHANNEL_TR[m.sourceChannel] ?? m.sourceChannel : 'Belirtilmedi'}</strong>
                        </td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{m.productName}</div>
                          <div className="muted" style={{ fontSize: 11.5 }}>SKU: {m.sku}</div>
                        </td>
                        <td>
                          {m.primaryBarcode ? (
                            <button
                              type="button"
                              className="sm"
                              onClick={() => runScan(m.primaryBarcode!)}
                              title="Seviye 2: Bu EAN barkodlu ürün görünümüne in"
                            >
                              🔍 <span className="mono">{m.primaryBarcode}</span>
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>{m.stageCounts.staging}</td>
                        <td>{m.stageCounts.qc}</td>
                        <td>
                          <strong>{m.stageCounts.sellable}</strong>
                          {m.shelfBreakdown.length > 0 && (
                            <div className="muted" style={{ fontSize: 11 }}>
                              {m.shelfBreakdown.map((s) => `${s.locationCode} (${s.count})`).join(', ')}
                            </div>
                          )}
                        </td>
                        <td>
                          {m.stageCounts.preAccepted + m.stageCounts.pendingPutaway + m.stageCounts.service + m.stageCounts.reserved}
                        </td>
                        <td><strong>{m.stageCounts.total}</strong></td>
                        <td>
                          <button
                            type="button"
                            className="sm"
                            onClick={() =>
                              setExpandedVariantUnits((cur) => (cur === m.variantId ? null : m.variantId))
                            }
                          >
                            {expandedVariantUnits === m.variantId ? 'Gizle' : `Seriler (${m.units.length})`}
                          </button>
                        </td>
                      </tr>
                      {expandedVariantUnits === m.variantId && (
                        <tr key={`${m.variantId}-units`}>
                          <td colSpan={9} style={{ background: '#f8fafc', padding: 10 }}>
                            {m.units.length === 0 ? (
                              <span className="muted" style={{ fontSize: 12 }}>Bu kaynak için kayıtlı cihaz yok.</span>
                            ) : (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                {m.units.map((u) => (
                                  <button
                                    key={u.id}
                                    type="button"
                                    className="sm"
                                    onClick={() => runScan(u.erpSerial)}
                                    title="Seviye 3: Tekil ERP Seri cihaz detayına in"
                                    style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                                  >
                                    <span className="mono" style={{ fontWeight: 700 }}>{u.erpSerial}</span>
                                    <span className="muted" style={{ fontSize: 11 }}>
                                      {UNIT_STATUS_TR[u.status] ?? u.status}
                                      {u.qcGrade ? ` · ${u.qcGrade}` : ''}
                                      {u.locationCode ? ` · ${u.locationCode}` : ''}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>

            {data.group.channelMappings.length > 0 && (
              <div>
                <h3 style={{ fontSize: 13.5, marginBottom: 6 }}>Pazaryeri Kanal Listeleme Eşleşmeleri</h3>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {data.group.channelMappings.map((cm) => (
                    <div key={cm.id} className="card" style={{ padding: '8px 12px', margin: 0, minWidth: 200 }}>
                      <div style={{ fontWeight: 700, fontSize: 12.5 }}>{SUPPLIER_CHANNEL_TR[cm.channel] ?? cm.channel}</div>
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        EAN: <span className="mono">{cm.listingBarcode ?? '—'}</span> · SKU:{' '}
                        <span className="mono">{cm.listingSku ?? '—'}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── SEVİYE 2: VARIANT_EAN ── */}
        {data?.scanLevel === 'VARIANT_EAN' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {data.matches.map((m) => (
              <div key={m.variantId} className="card" style={{ margin: 0, padding: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                  <span className="badge ACTIVE">Seviye 2 · EAN / Ürün Kartı</span>
                  {m.equivalenceGroup ? (
                    <>
                      <button
                        type="button"
                        className="sm"
                        onClick={() => runScan(m.equivalenceGroup!.altCode)}
                        style={{ background: '#eef2ff', borderColor: '#818cf8', color: '#3730a3', fontWeight: 700 }}
                      >
                        🔗 {m.equivalenceGroup.altCode} ({m.equivalenceGroup.memberCount} Kaynak · Üst Gruba Çık ↑)
                      </button>
                      <span className="muted">›</span>
                    </>
                  ) : (
                    <span className="badge neutral">Tekil Ürün (Alternatif kod grubunda değil)</span>
                  )}
                  <span className="code-pill">{m.primaryBarcode}</span>
                  {m.sourceChannel && (
                    <span className="badge neutral">{SUPPLIER_CHANNEL_TR[m.sourceChannel] ?? m.sourceChannel}</span>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>{m.productName}</div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                      {m.brandName} · {m.categoryName} · SKU: <span className="mono">{m.sku}</span>
                    </div>
                  </div>
                  <Link to={`/urunler/${m.productId}`} onClick={onClose}>
                    <button type="button" className="sm primary">Ürün Kartını Aç →</button>
                  </Link>
                </div>

                <div style={{ marginTop: 10 }}>
                  <StagePills counts={m.stageCounts} />
                </div>

                <div style={{ marginTop: 10, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {m.barcodes.map((b) => (
                    <span key={b.id} className="code-pill" style={{ fontSize: 11.5 }}>
                      {BARCODE_TYPE_TR[b.codeType] ?? b.codeType}: {b.code}
                      {b.isAutoAbsorbed ? ' (Otomatik Emildi)' : ''}
                    </span>
                  ))}
                </div>

                {m.units.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                      Bu Ürüne Ait ERP Seri Numaraları (Seviye 3 detayı için tıklayın):
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {m.units.slice(0, 30).map((u) => (
                        <button
                          key={u.id}
                          type="button"
                          className="sm"
                          onClick={() => runScan(u.erpSerial)}
                        >
                          <span className="mono" style={{ fontWeight: 700 }}>{u.erpSerial}</span>{' '}
                          <span className="muted" style={{ fontSize: 11 }}>
                            ({UNIT_STATUS_TR[u.status] ?? u.status}
                            {u.qcGrade ? ` · ${u.qcGrade}` : ''}
                            {u.locationCode ? ` · ${u.locationCode}` : ''})
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {m.equivalenceGroup && m.equivalenceGroup.siblings.length > 0 && (
                  <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                      Aynı Alternatif Kod Grubundaki Diğer Tedarikçi Kaynakları ({m.equivalenceGroup.altCode}):
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {m.equivalenceGroup.siblings.map((s) => (
                        <button key={s.variantId} type="button" className="sm" onClick={() => runScan(s.primaryBarcode)}>
                          {s.sourceChannel ? SUPPLIER_CHANNEL_TR[s.sourceChannel] ?? s.sourceChannel : 'Diğer'} ·{' '}
                          <span className="mono">{s.primaryBarcode}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* ── SEVİYE 3: UNIT_SERIAL (ERP Seri No) ── */}
        {data?.scanLevel === 'UNIT_SERIAL' && (
          <div>
            {/* 3 Katmanlı Tıklanabilir Breadcrumb */}
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 8,
                background: '#f0fdf4',
                border: '1px solid #bbf7d0',
                marginBottom: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span className="badge ACTIVE">Seviye 3 · Tekil Fiziksel Cihaz</span>
              {data.breadcrumb.group && (
                <>
                  <button
                    type="button"
                    className="sm"
                    onClick={() => runScan(data.breadcrumb.group!.altCode)}
                    style={{ background: '#eef2ff', borderColor: '#818cf8', color: '#3730a3', fontWeight: 700 }}
                  >
                    🔗 {data.breadcrumb.group.altCode} (Grup Seviyesi ↑)
                  </button>
                  <span>›</span>
                </>
              )}
              <button
                type="button"
                className="sm"
                onClick={() => runScan(data.breadcrumb.variant.primaryBarcode)}
              >
                📦 {data.breadcrumb.variant.sourceChannel ? `${SUPPLIER_CHANNEL_TR[data.breadcrumb.variant.sourceChannel]} · ` : ''}
                {data.breadcrumb.variant.primaryBarcode} (Ürün/EAN Seviyesi ↑)
              </button>
              <span>›</span>
              <span className="code-pill" style={{ fontWeight: 700 }}>ERP Seri: {data.unit.erpSerial}</span>
            </div>

            <div className="card" style={{ margin: 0, padding: 14, marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>{data.breadcrumb.variant.productName}</div>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                    {data.breadcrumb.variant.brandName} · SKU: <span className="mono">{data.breadcrumb.variant.sku}</span>
                    {data.unit.purchaseBatch && (
                      <> · Parti: <strong>{data.unit.purchaseBatch.referenceNo}</strong> ({data.unit.purchaseBatch.supplierName ?? SUPPLIER_CHANNEL_TR[data.unit.purchaseBatch.supplierChannel]})</>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="sm primary"
                    onClick={() =>
                      setPrintLabels([
                        {
                          unitId: data.unit.id,
                          erpSerial: data.unit.erpSerial,
                          barcodeCode: data.unit.originalBarcodeCode,
                          altCode: data.breadcrumb.group?.altCode,
                          productName: data.breadcrumb.variant.productName,
                          grade: data.unit.qcGrade ?? undefined,
                        },
                      ])
                    }
                  >
                    🏷️ Etiket Bas ({data.breadcrumb.group ? '3 Barkod: A/B/S' : '2 Barkod: B/S'})
                  </button>
                  <Link to={`/urunler/${data.breadcrumb.variant.productId}`} onClick={onClose}>
                    <button type="button" className="sm">Ürün Kartı</button>
                  </Link>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginTop: 12 }}>
                <div style={{ padding: 10, borderRadius: 6, background: '#f8fafc', border: '1px solid var(--border)' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Anlık Aşama</div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>{UNIT_STATUS_TR[data.unit.status] ?? data.unit.status}</div>
                </div>
                <div style={{ padding: 10, borderRadius: 6, background: '#f8fafc', border: '1px solid var(--border)' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Depo / Raf &amp; Durum Kategorisi</div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                    {data.unit.warehouseName ? `${data.unit.warehouseName} / ${data.unit.locationCode}` : 'Henüz rafta değil'}
                  </div>
                  {data.unit.warehouseCategory && (
                    <div className="muted" style={{ fontSize: 11 }}>
                      {WAREHOUSE_CATEGORY_TR[data.unit.warehouseCategory] ?? data.unit.warehouseCategory}
                    </div>
                  )}
                </div>
                <div style={{ padding: 10, borderRadius: 6, background: '#f8fafc', border: '1px solid var(--border)' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Kalite Kontrol Derecesi</div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>{data.unit.qcGrade ?? 'Henüz KK yapılmadı'}</div>
                  {data.unit.qcNotes && <div className="muted" style={{ fontSize: 11 }}>{data.unit.qcNotes}</div>}
                </div>
                <div style={{ padding: 10, borderRadius: 6, background: '#f8fafc', border: '1px solid var(--border)' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Müşteri Sevkiyat Barkodu (Fiziksel EAN)</div>
                  <div className="mono" style={{ fontWeight: 700, fontSize: 13.5 }}>{data.unit.customerShippedBarcode}</div>
                </div>
              </div>

              {data.unit.channelListings.length > 0 && (
                <div style={{ marginTop: 12, padding: 10, borderRadius: 6, background: '#fffbeb', border: '1px solid #fde68a' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#92400e', marginBottom: 4 }}>
                    Çapraz Kanal Satış &amp; Sevkiyat Eşleşmesi:
                  </div>
                  <div style={{ fontSize: 12 }}>
                    Bu cihaz herhangi bir pazaryerinde satıldığında sistem ilgili kanalın <strong>listeleme kodunu</strong> kullanır; müşteriye paket/irsaliyede cihazın gerçek kutu barkodu olan{' '}
                    <code style={{ fontWeight: 700 }}>{data.unit.customerShippedBarcode}</code> ve seri no{' '}
                    <code style={{ fontWeight: 700 }}>{data.unit.erpSerial}</code> basılır:
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                    {data.unit.channelListings.map((cm) => (
                      <span key={cm.id} className="code-pill" style={{ fontSize: 11.5 }}>
                        {SUPPLIER_CHANNEL_TR[cm.channel] ?? cm.channel}: EAN {cm.listingBarcode ?? '—'} / SKU {cm.listingSku ?? '—'}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {data.unit.movements.length > 0 && (
              <div>
                <h3 style={{ fontSize: 13, marginBottom: 6 }}>Son Stok &amp; Depo Hareketleri</h3>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Tarih</th>
                        <th>İşlem</th>
                        <th>Kaynak → Hedef</th>
                        <th>Açıklama</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.unit.movements.map((mv) => (
                        <tr key={mv.id}>
                          <td className="muted" style={{ fontSize: 11.5 }}>{new Date(mv.at).toLocaleString('tr-TR')}</td>
                          <td><span className="badge neutral">{mv.type}</span></td>
                          <td style={{ fontSize: 12 }}>
                            {(mv.from ? `${mv.from.warehouse?.name ?? ''} / ${mv.from.code}` : '—')} →{' '}
                            {(mv.to ? `${mv.to.warehouse?.name ?? ''} / ${mv.to.code}` : 'Çıkış / Sevk')}
                          </td>
                          <td style={{ fontSize: 12 }}>{mv.note ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
      </div>
    </div>
  );
}
