import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiForm } from '../api';
import { useUiFeedback } from '../context/UiFeedbackContext';

interface ReconciliationData {
  batch: { id: string; referenceNo: string; supplierChannel: string };
  packages: Array<{
    id: string;
    packageId: string;
    packageBarcode: string;
    waybillNo: string | null;
    isWaybillMissing: boolean;
    status: string;
    expectedQty: number | null;
    scannedQty: number;
  }>;
  issues: Array<{
    id: string;
    lpn: string;
    issueType: string;
    description: string;
    createdAt: string;
  }>;
  invoices: Array<{
    id: string;
    invoiceNo: string;
    paymentStatus: string;
    totalBilledAmount: number;
    disputedAmount: number;
    tolerancePercent: number;
    items: Array<{
      id: string;
      productName: string;
      barcodeCode: string | null;
      billedQty: number;
      receivedQty: number;
      billedUnitCost: number;
      expectedUnitCost: number | null;
      costVariance: number | null;
      variancePercent: number | null;
      isWithinTolerance: boolean;
      status: string;
    }>;
  }>;
  reports: Array<{
    id: string;
    reportType: string;
    fileName: string;
    waybillNo: string | null;
    rowCount: number;
    matchedCount: number;
    unmatchedCount: number;
    createdAt: string;
  }>;
  cases: Array<{
    id: string;
    caseType: string;
    status: string;
    title: string;
    description: string | null;
    expectedQty: number | null;
    actualQty: number | null;
    expectedUnitCost: number | null;
    billedUnitCost: number | null;
    disputedAmount: number | null;
    resolutionNote: string | null;
  }>;
  summary: {
    totalBilled: number;
    totalDisputed: number;
    readyToPay: number;
    openCasesCount: number;
    totalOrdered?: number;
    totalReceived?: number;
    remainingToReceive?: number;
    waybillLinkedUnits?: number;
    waybillMissingUnits?: number;
    waybillMissingPackages?: number;
  };
}

const CASE_TYPE_TR: Record<string, string> = {
  UNRECEIVED_BILLED: 'Kolide Yok / İrsaliyede Var',
  PRICE_VARIANCE: 'Fiyat Farkı',
  OVERAGE_BILLED: 'Sipariş Fazlası Faturalı',
  OVERAGE_UNBILLED: 'Faturasız Fazla (0 TL)',
  UNMATCHED_ITEM: 'Eşleşmeyen Kalem',
  PACKAGE_ISSUE: 'LPN Sorunu',
};

const PAYMENT_STATUS_TR: Record<string, string> = {
  PENDING: 'Beklemede',
  APPROVED_FOR_PAY: '✓ Ödemeye Hazır',
  BLOCKED_PRICE_VARIANCE: '⛔ Bloke (Fiyat Farkı)',
  BLOCKED_UNRECEIVED_GOODS: '⛔ Bloke (Teslim Alınmayan Mal)',
  PARTIALLY_DISPUTED: '⚠️ Kısmi İtirazlı',
};

export function AmazonReconciliationPanel({
  batchId,
  canAssign,
  isSystemAdmin,
}: {
  batchId: string;
  canAssign: boolean;
  isSystemAdmin: boolean;
}) {
  const qc = useQueryClient();
  const { prompt } = useUiFeedback();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Rapor / İrsaliye yapıştırma formu
  const [reportOpen, setReportOpen] = useState(false);
  const [reportType, setReportType] = useState<'WAYBILL' | 'EXCEL_SHIPMENT'>('WAYBILL');
  const [reportFileName, setReportFileName] = useState('amazon-irsaliye.csv');
  const [reportWaybillNo, setReportWaybillNo] = useState('');
  const [reportRowsText, setReportRowsText] = useState('');

  // Fatura mutabakatı formu
  const [invOpen, setInvOpen] = useState(false);
  const [invoiceNo, setInvoiceNo] = useState('');
  const [tolerancePercent, setTolerancePercent] = useState('1');
  const [invoiceRowsText, setInvoiceRowsText] = useState('');

  // E-İrsaliye Excel (Liq_WeeklyManifest) otomatik BOL bulma formu
  const [manifestOpen, setManifestOpen] = useState(false);
  const [manifestFile, setManifestFile] = useState<File | null>(null);
  const [manifestBolNo, setManifestBolNo] = useState('');
  const [manifestResult, setManifestResult] = useState<{
    selectedBol: string;
    bolTotalUnits: number;
    matchedCount: number;
    updatedPackagesCount: number;
    missingFromDeliveryCount: number;
    candidateBols: Array<{ bol: string; totalUnits: number; matchedUnits: number }>;
  } | null>(null);

  const recQ = useQuery({
    queryKey: ['batch-reconciliation', batchId],
    queryFn: () => api<ReconciliationData>(`/workflow/batches/${batchId}/reconciliation`),
    enabled: Boolean(batchId),
  });

  const d = recQ.data;
  if (!d) return null;

  const isAmazonOrHasData =
    d.batch.supplierChannel === 'AMAZON' ||
    d.packages.length > 0 ||
    d.invoices.length > 0 ||
    d.cases.length > 0;
  if (!isAmazonOrHasData) return null;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['batch-reconciliation', batchId] });
    qc.invalidateQueries({ queryKey: ['batch', batchId] });
  };

  const handleImportReport = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = reportRowsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    const rows = lines.map((line) => {
      const cols = line.split(/[;\t,]/).map((c) => c.trim());
      return {
        packageBarcode: cols[0] || undefined,
        barcode: cols[1] || undefined,
        productName: cols[2] || undefined,
        qty: Number(cols[3] ?? 1) || 1,
        waybillNo: reportWaybillNo.trim() || undefined,
      };
    });
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ matchedCount: number; unmatchedCount: number }>(
        `/workflow/batches/${batchId}/reconciliation/import-report`,
        {
          method: 'POST',
          body: JSON.stringify({
            reportType,
            fileName: reportFileName.trim() || 'amazon-rapor.csv',
            waybillNo: reportWaybillNo.trim() || undefined,
            rows,
          }),
        },
      );
      setSuccess(`Belge işlendi: ${res.matchedCount} eşleşti, ${res.unmatchedCount} eşleşmedi.`);
      setReportOpen(false);
      setReportRowsText('');
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleReconcileInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = invoiceRowsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!invoiceNo.trim() || lines.length === 0) return;
    const items = lines.map((line) => {
      const cols = line.split(/[;\t,]/).map((c) => c.trim());
      return {
        barcodeCode: cols[0] || undefined,
        productName: cols[1] || cols[0] || 'Ürün',
        billedQty: Number(cols[2] ?? 1) || 1,
        billedUnitCost: Number(cols[3] ?? 0) || 0,
      };
    });
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ paymentStatus: string; disputedAmount: number }>(
        `/workflow/batches/${batchId}/reconciliation/invoice`,
        {
          method: 'POST',
          body: JSON.stringify({
            invoiceNo: invoiceNo.trim(),
            tolerancePercent: Number(tolerancePercent) || 1,
            items,
          }),
        },
      );
      setSuccess(
        `Fatura mutabakatı tamamlandı (${PAYMENT_STATUS_TR[res.paymentStatus] ?? res.paymentStatus}) · İtiraz Tutarı: ${res.disputedAmount.toLocaleString('tr-TR')} ₺`,
      );
      setInvOpen(false);
      setInvoiceNo('');
      setInvoiceRowsText('');
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleResolveCase = async (caseId: string, decision: 'APPROVE' | 'DISPUTE' | 'CLOSE') => {
    const note = await prompt({
      title:
        decision === 'APPROVE'
          ? 'Uyuşmazlığı Onayla'
          : decision === 'DISPUTE'
            ? 'İtiraz Süreci Başlat'
            : 'Uyuşmazlığı Kapat',
      message:
        decision === 'APPROVE'
          ? 'Onay gerekçesini girin (zorunlu):'
          : decision === 'DISPUTE'
            ? 'İtiraz / iade faturası notunu girin (zorunlu):'
            : 'Kapatma notunu girin (zorunlu):',
      defaultValue: decision === 'APPROVE' ? 'Yönetici onayı verildi' : 'Amazon ile itiraz süreci başlatıldı',
      required: true,
      confirmLabel: 'Kararı Kaydet',
      danger: decision === 'DISPUTE',
    });
    if (!note || !note.trim()) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/workflow/reconciliation/cases/${caseId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ decision, note: note.trim() }),
      });
      setSuccess('Uyuşmazlık kararı kaydedildi.');
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const missingBoxCases = d.cases.filter((c) => c.status === 'OPEN' && c.caseType === 'UNRECEIVED_BILLED');
  const totalOrdered = d.summary.totalOrdered ?? 0;
  const totalReceived = d.summary.totalReceived ?? 0;
  const remainingToReceive = d.summary.remainingToReceive ?? 0;
  const waybillLinkedUnits = d.summary.waybillLinkedUnits ?? 0;
  const waybillMissingUnits = d.summary.waybillMissingUnits ?? 0;
  const waybillMissingPackages = d.summary.waybillMissingPackages ?? 0;
  const pct = totalOrdered > 0 ? Math.min(100, Math.round((totalReceived / totalOrdered) * 100)) : 0;

  return (
    <div className="card" style={{ borderColor: '#bfdbfe' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>🧾 Amazon Mutabakat, Package ID &amp; İstisna Gelen Kutusu</h2>
          <div className="muted" style={{ fontSize: 12 }}>
            Kısmi teslimat &amp; koli takibi, irsaliye eşleştirmesi, %1–%2 fiyat farkı denetimi, LPN sorunları ve faturasız fazla takibi
          </div>
        </div>
        {canAssign && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="sm primary" style={{ background: '#0f766e', borderColor: '#0f766e' }} onClick={() => setManifestOpen((v) => !v)}>
              📊 E-İrsaliye Excel Yükle (Otomatik BOL Bul)
            </button>
            <button type="button" className="sm" onClick={() => setReportOpen((v) => !v)}>
              📄 İrsaliye / E-İrsaliye Yükle
            </button>
            <button type="button" className="sm primary" onClick={() => setInvOpen((v) => !v)}>
              🧾 Fatura Mutabakatı Yap
            </button>
          </div>
        )}
      </div>

      {error && <div className="error" style={{ marginBottom: 10 }}>{error}</div>}
      {success && <div className="success" style={{ marginBottom: 10 }}>{success}</div>}

      {/* Gözden Kaçmaması Gereken Eksik / İrsaliye Uyuşmazlığı Uyarısı */}
      {missingBoxCases.length > 0 && (
        <div
          style={{
            background: '#fef2f2',
            border: '2px solid #dc2626',
            borderRadius: 8,
            padding: '12px 14px',
            marginBottom: 14,
          }}
        >
          <div style={{ fontWeight: 700, color: '#991b1b', fontSize: 14, marginBottom: 6 }}>
            🚨 DİKKAT: İrsaliyede Olup Koliden Çıkmayan Ürünler Var ({missingBoxCases.length})
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, color: '#7f1d1d', fontSize: 12.5 }}>
            {missingBoxCases.map((c) => (
              <li key={c.id} style={{ marginBottom: 3 }}>
                <strong>{c.title}</strong>
                {c.expectedUnitCost != null && (
                  <span> · Belge 2 Birim Maliyet: <strong>{c.expectedUnitCost.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</strong></span>
                )}
                {c.disputedAmount != null && (
                  <span> · Eksik Tutar: <strong>{c.disputedAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺</strong></span>
                )}
                {c.description ? ` — ${c.description}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Sipariş Teslimat & İrsaliye Takip Özeti (Örn: 3.000 Sipariş) */}
      <div
        style={{
          padding: '12px 14px',
          borderRadius: 8,
          background: '#f8fafc',
          border: '1px solid #bae6fd',
          marginBottom: 14,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
          <strong style={{ fontSize: 13.5, color: '#0c4a6e' }}>📊 Sipariş Teslimat &amp; İrsaliye Bağlantı Durumu</strong>
          <span className="badge ACTIVE">
            %{pct} Teslim Alındı ({totalReceived.toLocaleString('tr-TR')} / {totalOrdered.toLocaleString('tr-TR')})
          </span>
        </div>
        <div style={{ height: 9, background: '#e2e8f0', borderRadius: 999, overflow: 'hidden', marginBottom: 10 }}>
          <div style={{ width: `${pct}%`, height: '100%', background: 'linear-gradient(90deg, #0ea5e9, #16a34a)' }} />
        </div>
        <div className="stats-grid">
          <div className="stat-box">
            <div className="stat-label">Toplam Beklenen</div>
            <div className="stat-value">{totalOrdered.toLocaleString('tr-TR')}</div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Teslim Alınan</div>
            <div className="stat-value" style={{ color: '#059669' }}>{totalReceived.toLocaleString('tr-TR')}</div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Teslim Edilmeyi Bekleyen</div>
            <div className="stat-value" style={{ color: remainingToReceive > 0 ? '#2563eb' : '#64748b' }}>
              {remainingToReceive.toLocaleString('tr-TR')}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">İrsaliyeye Bağlı Ürün</div>
            <div className="stat-value" style={{ color: '#0f766e' }}>{waybillLinkedUnits.toLocaleString('tr-TR')}</div>
          </div>
          <div className="stat-box" style={waybillMissingUnits > 0 ? { borderColor: '#fca5a5', background: '#fef2f2' } : undefined}>
            <div className="stat-label">İrsaliyesi Olmayan Ürün</div>
            <div className="stat-value" style={{ color: waybillMissingUnits > 0 ? '#dc2626' : '#64748b' }}>
              {waybillMissingUnits.toLocaleString('tr-TR')}
            </div>
            {waybillMissingPackages > 0 && (
              <div className="muted" style={{ fontSize: 11 }}>{waybillMissingPackages} irsaliyesiz koli</div>
            )}
          </div>
        </div>
      </div>

      {/* Finansal Özet */}
      <div className="stats-grid" style={{ marginBottom: 14 }}>
        <div className="stat-box">
          <div className="stat-label">Toplam Faturalanan</div>
          <div className="stat-value">{d.summary.totalBilled.toLocaleString('tr-TR')} ₺</div>
        </div>
        <div className="stat-box" style={d.summary.totalDisputed > 0 ? { borderColor: '#fca5a5', background: '#fef2f2' } : undefined}>
          <div className="stat-label">İtiraz / Bloke Edilen</div>
          <div className="stat-value" style={d.summary.totalDisputed > 0 ? { color: '#dc2626' } : undefined}>
            {d.summary.totalDisputed.toLocaleString('tr-TR')} ₺
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">Ödemeye Hazır Tutar</div>
          <div className="stat-value" style={{ color: '#059669' }}>
            {d.summary.readyToPay.toLocaleString('tr-TR')} ₺
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">Açık İstisna / Uyuşmazlık</div>
          <div className="stat-value" style={d.summary.openCasesCount > 0 ? { color: '#d97706' } : undefined}>
            {d.summary.openCasesCount}
          </div>
        </div>
      </div>

      {manifestOpen && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!manifestFile) return;
            setBusy(true);
            setError('');
            setSuccess('');
            try {
              const fd = new FormData();
              fd.append('file', manifestFile);
              if (manifestBolNo.trim()) fd.append('bolNo', manifestBolNo.trim());
              const res = await apiForm<{
                selectedBol: string;
                bolTotalUnits: number;
                matchedCount: number;
                updatedPackagesCount: number;
                missingFromDeliveryCount: number;
                candidateBols: Array<{ bol: string; totalUnits: number; matchedUnits: number }>;
              }>(`/workflow/batches/${batchId}/reconciliation/import-manifest-excel`, fd);
              setManifestResult(res);
              setSuccess(
                `✓ BOL ${res.selectedBol} otomatik eşleştirildi: ${res.matchedCount} ürün eşleşti, ${res.updatedPackagesCount} irsaliyesiz koli bağlandı` +
                  (res.missingFromDeliveryCount > 0 ? `, ${res.missingFromDeliveryCount} eksik ürün uyarısı açıldı.` : '.'),
              );
              refresh();
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
          style={{ padding: 12, borderRadius: 8, background: '#f0fdfa', border: '1.5px solid #0d9488', marginBottom: 12 }}
        >
          <strong style={{ fontSize: 13.5, color: '#134e4a' }}>
            📊 Amazon Haftalık E-İrsaliye Excel Yükle (Liq_WeeklyManifest_*.xlsx)
          </strong>
          <div className="muted" style={{ fontSize: 12, marginTop: 2, marginBottom: 8 }}>
            BOL numarasını boş bırakırsanız sistem depoda okuttuğunuz ürünlerin kesişiminden doğru <strong>BOL</strong> numarasını otomatik bulur.
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="file"
              accept=".xlsx,.xls"
              required
              onChange={(e) => setManifestFile(e.target.files?.[0] ?? null)}
            />
            <input
              className="mono"
              value={manifestBolNo}
              onChange={(e) => setManifestBolNo(e.target.value)}
              placeholder="BOL No (opsiyonel — otomatik bulur)"
              style={{ width: 230 }}
            />
            <button type="submit" className="sm primary" style={{ background: '#0f766e', borderColor: '#0f766e' }} disabled={busy || !manifestFile}>
              {busy ? 'Analiz Ediliyor…' : 'BOL Bul & Eşleştir'}
            </button>
            <button type="button" className="sm" onClick={() => setManifestOpen(false)}>Vazgeç</button>
          </div>
          {manifestResult && (
            <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid #99f6e4', fontSize: 12.5 }}>
              <strong>Seçilen BOL:</strong> <span className="code-pill">{manifestResult.selectedBol}</span> ·{' '}
              BOL Toplam Adet: <strong>{manifestResult.bolTotalUnits}</strong> · Eşleşen: <strong>{manifestResult.matchedCount}</strong>
              {manifestResult.candidateBols.length > 1 && (
                <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="muted">Diğer Aday BOL&apos;lar:</span>
                  {manifestResult.candidateBols.map((c) => (
                    <button
                      key={c.bol}
                      type="button"
                      className="sm"
                      disabled={busy}
                      onClick={() => setManifestBolNo(c.bol)}
                    >
                      BOL {c.bol} ({c.matchedUnits} eşleşen / {c.totalUnits} adet)
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </form>
      )}

      {reportOpen && (
        <form onSubmit={handleImportReport} style={{ padding: 12, borderRadius: 8, background: 'var(--surface-subtle)', border: '1px solid var(--border)', marginBottom: 12 }}>
          <strong style={{ fontSize: 13 }}>İrsaliye / Ertesi Gün Amazon Excel Satırlarını Yükle</strong>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            <select value={reportType} onChange={(e) => setReportType(e.target.value as 'WAYBILL' | 'EXCEL_SHIPMENT')}>
              <option value="WAYBILL">İrsaliye Belgesi (Package ID)</option>
              <option value="EXCEL_SHIPMENT">Ertesi Gün Amazon Excel</option>
            </select>
            <input value={reportFileName} onChange={(e) => setReportFileName(e.target.value)} placeholder="Dosya adı" style={{ width: 180 }} />
            <input value={reportWaybillNo} onChange={(e) => setReportWaybillNo(e.target.value)} placeholder="İrsaliye No (opsiyonel)" style={{ width: 180 }} />
          </div>
          <textarea
            rows={4}
            required
            value={reportRowsText}
            onChange={(e) => setReportRowsText(e.target.value)}
            placeholder="Her satır: PackageBarcode;EAN/SKU;Ürün Adı;Adet"
            style={{ width: '100%', marginTop: 8, fontFamily: 'monospace', fontSize: 12 }}
          />
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="submit" className="sm primary" disabled={busy}>Belgeyi İşle</button>
            <button type="button" className="sm" onClick={() => setReportOpen(false)}>Vazgeç</button>
          </div>
        </form>
      )}

      {invOpen && (
        <form onSubmit={handleReconcileInvoice} style={{ padding: 12, borderRadius: 8, background: 'var(--surface-subtle)', border: '1px solid var(--border)', marginBottom: 12 }}>
          <strong style={{ fontSize: 13 }}>Fatura 3&apos;lü Mutabakat (PO ↔ Fiziksel Kabul ↔ Fatura)</strong>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            <input required value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="Amazon Fatura No *" style={{ width: 200 }} />
            <input
              type="number"
              min={0}
              max={2}
              step="0.5"
              value={tolerancePercent}
              onChange={(e) => setTolerancePercent(e.target.value)}
              placeholder="Tolerans % (1-2)"
              style={{ width: 130 }}
            />
          </div>
          <textarea
            rows={4}
            required
            value={invoiceRowsText}
            onChange={(e) => setInvoiceRowsText(e.target.value)}
            placeholder="Her satır: EAN/SKU;Ürün Adı;Faturalı Adet;Fatura Birim Fiyatı"
            style={{ width: '100%', marginTop: 8, fontFamily: 'monospace', fontSize: 12 }}
          />
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="submit" className="sm primary" disabled={busy}>Mutabakatı Çalıştır</button>
            <button type="button" className="sm" onClick={() => setInvOpen(false)}>Vazgeç</button>
          </div>
        </form>
      )}

      {/* Koliler (Package ID) Özeti */}
      {d.packages.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <strong style={{ fontSize: 13.5 }}>📦 Açılan Koliler &amp; İrsaliye Durumu ({d.packages.length})</strong>
          <div style={{ maxHeight: 240, overflowY: 'auto', marginTop: 6, border: '1px solid var(--border)', borderRadius: 6 }}>
            <table>
              <thead>
                <tr>
                  <th>Package ID</th>
                  <th>Okutulan Adet</th>
                  <th>İrsaliye No</th>
                  <th>Durum</th>
                </tr>
              </thead>
              <tbody>
                {d.packages.map((p) => (
                  <tr key={p.id} style={p.status === 'DISCREPANCY' ? { background: '#fef2f2' } : undefined}>
                    <td className="mono">{p.packageId}</td>
                    <td><strong>{p.scannedQty}</strong></td>
                    <td>
                      {p.isWaybillMissing || !p.waybillNo ? (
                        <span className="badge DRAFT">İrsaliyesiz</span>
                      ) : (
                        <span className="code-pill">{p.waybillNo}</span>
                      )}
                    </td>
                    <td>
                      <span
                        className="badge"
                        style={p.status === 'DISCREPANCY' ? { background: '#fee2e2', color: '#991b1b' } : undefined}
                      >
                        {p.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* İstisna Gelen Kutusu */}
      <div style={{ marginBottom: 12 }}>
        <strong style={{ fontSize: 13.5 }}>⚠️ İstisna Gelen Kutusu ({d.cases.length})</strong>
        {d.cases.length === 0 ? (
          <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>Açık uyuşmazlık bulunmuyor.</div>
        ) : (
          <div style={{ maxHeight: 300, overflowY: 'auto', marginTop: 6, border: '1px solid var(--border)', borderRadius: 6 }}>
            <table>
              <thead>
                <tr>
                  <th>Tür</th>
                  <th>Başlık &amp; Açıklama</th>
                  <th>Tutar</th>
                  <th>Durum</th>
                  <th>Karar</th>
                </tr>
              </thead>
              <tbody>
                {d.cases.map((c) => (
                  <tr key={c.id} style={c.status === 'OPEN' ? { background: '#fff7ed' } : undefined}>
                    <td><span className="badge DRAFT">{CASE_TYPE_TR[c.caseType] ?? c.caseType}</span></td>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: 12.5 }}>{c.title}</div>
                      {c.description && <div className="muted" style={{ fontSize: 11.5 }}>{c.description}</div>}
                      {c.resolutionNote && <div style={{ fontSize: 11.5, color: '#059669' }}>Not: {c.resolutionNote}</div>}
                    </td>
                    <td>{c.disputedAmount != null ? `${c.disputedAmount.toLocaleString('tr-TR')} ₺` : '—'}</td>
                    <td><span className={`badge ${c.status === 'APPROVED' ? 'ACTIVE' : 'DRAFT'}`}>{c.status}</span></td>
                    <td>
                      {c.status === 'OPEN' && (
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {(!['PRICE_VARIANCE', 'OVERAGE_BILLED'].includes(c.caseType) || isSystemAdmin) && (
                            <button type="button" className="sm primary" disabled={busy} onClick={() => handleResolveCase(c.id, 'APPROVE')}>
                              ✓ Onayla
                            </button>
                          )}
                          <button type="button" className="sm danger" disabled={busy} onClick={() => handleResolveCase(c.id, 'DISPUTE')}>
                            ✗ İtiraz Et
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Koliler (Package ID) ve Faturalar */}
      {d.invoices.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <strong style={{ fontSize: 13 }}>Faturalar ({d.invoices.length})</strong>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
            {d.invoices.map((inv) => (
              <div key={inv.id} style={{ padding: '8px 10px', borderRadius: 6, border: '1px solid var(--border)', fontSize: 12.5, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <strong>{inv.invoiceNo}</strong> · Toplam: {inv.totalBilledAmount.toLocaleString('tr-TR')} ₺ · İtiraz:{' '}
                  <strong style={{ color: inv.disputedAmount > 0 ? '#dc2626' : '#059669' }}>
                    {inv.disputedAmount.toLocaleString('tr-TR')} ₺
                  </strong>
                </div>
                <span className={`badge ${inv.paymentStatus === 'APPROVED_FOR_PAY' ? 'ACTIVE' : 'DRAFT'}`}>
                  {PAYMENT_STATUS_TR[inv.paymentStatus] ?? inv.paymentStatus}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
