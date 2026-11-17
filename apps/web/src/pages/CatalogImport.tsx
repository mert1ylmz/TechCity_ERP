import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, apiForm } from '../api';
import { BARCODE_TYPE_TR, SERIAL_TR, STATUS_TR } from '../types';

interface InspectResult {
  fileName: string;
  headers: string[];
  totalRows: number;
  sampleRows: Record<string, string>[];
  suggestedMapping: {
    nameCol?: string;
    codeCol?: string;
    qtyCol?: string;
    codeTypeCol?: string;
    skuCol?: string;
    brandCol?: string;
    categoryCol?: string;
  };
}

interface PreviewMatch {
  barcodeId: string;
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  productStatus: string;
  codeType: string;
}

interface PreviewRow {
  rowNumbers: number[];
  name: string;
  code: string;
  codeType: string;
  qty: number;
  sku?: string;
  brandName?: string;
  categoryName?: string;
  status: 'MATCHED' | 'NEW_DRAFT' | 'SHARED_CONFLICT' | 'INVALID';
  action: 'USE_EXISTING' | 'CREATE_DRAFT';
  targetVariantId?: string;
  matches: PreviewMatch[];
  warnings: string[];
  error?: string;
}

interface PreviewResult {
  fileName: string;
  summary: {
    totalRows: number;
    matchedCount: number;
    newDraftCount: number;
    sharedConflictCount: number;
    errorCount: number;
    totalQty: number;
  };
  rows: PreviewRow[];
}

interface CommitResult {
  createdProductsCount: number;
  linkedExistingCount: number;
  sharedBarcodeWarnings: { code: string; newProductName: string; sharedWith: string[] }[];
  createdProducts: { id: string; name: string; sku: string; code: string; codeType: string }[];
  batch?: { id: string; referenceNo: string; itemCount: number; totalExpectedQty: number };
}

export function CatalogImport() {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [inspect, setInspect] = useState<InspectResult | null>(null);
  const [mapping, setMapping] = useState({
    nameCol: '',
    codeCol: '',
    qtyCol: '',
    codeTypeCol: '',
    skuCol: '',
    brandCol: '',
    categoryCol: '',
  });
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [batchOpts, setBatchOpts] = useState({
    createBatch: true,
    referenceNo: '',
    supplierName: '',
    waybillNo: '',
    defaultSerialPolicy: 'REQUIRED',
  });
  const [result, setResult] = useState<CommitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleInspect = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError('');
    setPreview(null);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiForm<InspectResult>('/catalog/import/inspect', fd);
      setInspect(res);
      setMapping({
        nameCol: res.suggestedMapping.nameCol ?? '',
        codeCol: res.suggestedMapping.codeCol ?? '',
        qtyCol: res.suggestedMapping.qtyCol ?? '',
        codeTypeCol: res.suggestedMapping.codeTypeCol ?? '',
        skuCol: res.suggestedMapping.skuCol ?? '',
        brandCol: res.suggestedMapping.brandCol ?? '',
        categoryCol: res.suggestedMapping.categoryCol ?? '',
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handlePreview = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append(
        'mapping',
        JSON.stringify({
          nameCol: mapping.nameCol,
          codeCol: mapping.codeCol,
          qtyCol: mapping.qtyCol,
          codeTypeCol: mapping.codeTypeCol || undefined,
          skuCol: mapping.skuCol || undefined,
          brandCol: mapping.brandCol || undefined,
          categoryCol: mapping.categoryCol || undefined,
        }),
      );
      const res = await apiForm<PreviewResult>('/catalog/import/preview', fd);
      setPreview(res);
      setRows(res.rows);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    const validRows = rows.filter((r) => r.status !== 'INVALID');
    if (validRows.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const res = await api<CommitResult>('/catalog/import/commit', {
        method: 'POST',
        body: JSON.stringify({
          rows: validRows.map((r) => ({
            name: r.name,
            code: r.code,
            codeType: r.codeType,
            qty: r.qty,
            action: r.action,
            targetVariantId: r.action === 'USE_EXISTING' ? r.targetVariantId : undefined,
            sku: r.sku,
            brandName: r.brandName,
            categoryName: r.categoryName,
          })),
          createBatch: batchOpts.createBatch,
          referenceNo: batchOpts.referenceNo || undefined,
          supplierName: batchOpts.supplierName || undefined,
          waybillNo: batchOpts.waybillNo || undefined,
          sourceFile: file?.name,
          defaultSerialPolicy: batchOpts.defaultSerialPolicy,
        }),
      });
      setResult(res);
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['purchase-batches'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const updateRow = (idx: number, patch: Partial<PreviewRow>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Excel / CSV İçe Aktarım</h1>
          <p className="page-subtitle">
            Satın alma listesinden taslak ürün kartları oluşturun, mağaza kodlarını eşleyin ve alım partisi açın
          </p>
        </div>
        <Link to="/urunler">
          <button type="button">← Ürün Kataloğu</button>
        </Link>
      </div>

      {error && <div className="error">{error}</div>}

      {result && (
        <div className="card">
          <div className="ok-banner">
            <strong>İçe aktarım tamamlandı:</strong> {result.createdProductsCount} yeni taslak ürün kartı oluşturuldu,{' '}
            {result.linkedExistingCount} satır mevcut ürünlerle eşleştirildi.
            {result.batch && (
              <>
                {' '}
                Alım partisi açıldı: <strong>{result.batch.referenceNo}</strong> ({result.batch.totalExpectedQty} adet bekleniyor).
              </>
            )}
          </div>

          {result.sharedBarcodeWarnings.length > 0 && (
            <div className="warn">
              <strong>Ortak Barkod Bildirimi:</strong> Aşağıdaki yeni kartlar mevcut ürünlerle aynı barkodu/kodu paylaşıyor:
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {result.sharedBarcodeWarnings.map((w, idx) => (
                  <li key={idx}>
                    <span className="code-pill">{w.code}</span> — <strong>{w.newProductName}</strong> (ortak olduğu:{' '}
                    {w.sharedWith.join(', ')})
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result.createdProducts.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <h2>Oluşturulan Taslak Ürün Kartları (Bilgi Tamamlanması Bekleniyor)</h2>
              <p className="muted" style={{ fontSize: 13, margin: '4px 0 10px' }}>
                Bu kartlar mal kabulde kullanılabilir; satışa/rafa çıkabilmeleri için marka, kategori ve barkod onaylarının tamamlanması gerekir.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Ürün Adı</th>
                    <th>SKU</th>
                    <th>Kod Tipi</th>
                    <th>Barkod / Mağaza Kodu</th>
                  </tr>
                </thead>
                <tbody>
                  {result.createdProducts.slice(0, 20).map((cp) => (
                    <tr key={cp.id}>
                      <td>
                        <Link to={`/urunler/${cp.id}`}>{cp.name}</Link>
                      </td>
                      <td>
                        <span className="code-pill">{cp.sku}</span>
                      </td>
                      <td>{BARCODE_TYPE_TR[cp.codeType] ?? cp.codeType}</td>
                      <td>
                        <span className="code-pill">{cp.code}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
            <Link to="/urunler">
              <button className="primary">Ürün Kataloğuna Git</button>
            </Link>
            {result.batch && (
              <Link to="/alim-partileri">
                <button>Alım Partilerini Görüntüle</button>
              </Link>
            )}
          </div>
        </div>
      )}

      {!result && (
        <form className="card flush" onSubmit={handleInspect}>
          <div className="card-header">
            <h2>1. Dosya Seçimi (.xlsx veya .csv)</h2>
          </div>
          <div style={{ padding: '18px 20px' }}>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <input
                type="file"
                accept=".xlsx,.csv"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setInspect(null);
                  setPreview(null);
                }}
                required
              />
              <button className="primary" disabled={!file || busy}>
                {busy ? 'Okunuyor…' : 'Dosyayı Oku'}
              </button>
            </div>
            <p className="muted" style={{ fontSize: 12.5, margin: '8px 0 0' }}>
              Baştaki sıfırlar (örn. 0195…) metin olarak korunur. Barkodu olmayan ürünlerde Amazon ASIN/FNSKU veya Hepsiburada kodu kullanılabilir.
            </p>
          </div>
        </form>
      )}

      {inspect && !result && (
        <form className="card flush" onSubmit={handlePreview}>
          <div className="card-header">
            <h2>2. Sütun Eşleştirme ({inspect.totalRows} satır bulundu)</h2>
          </div>
          <div style={{ padding: '18px 20px' }}>
            <div className="row">
              <div className="field">
                <label>Ürün Adı Sütunu *</label>
                <select value={mapping.nameCol} onChange={(e) => setMapping({ ...mapping, nameCol: e.target.value })} required>
                  <option value="">Seçiniz</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Barkod / Mağaza Kodu Sütunu *</label>
                <select value={mapping.codeCol} onChange={(e) => setMapping({ ...mapping, codeCol: e.target.value })} required>
                  <option value="">Seçiniz</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Stok Adedi Sütunu *</label>
                <select value={mapping.qtyCol} onChange={(e) => setMapping({ ...mapping, qtyCol: e.target.value })} required>
                  <option value="">Seçiniz</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Kod Tipi Sütunu (Opsiyonel)</label>
                <select value={mapping.codeTypeCol} onChange={(e) => setMapping({ ...mapping, codeTypeCol: e.target.value })}>
                  <option value="">Otomatik tahmin et</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>SKU Sütunu (Opsiyonel)</label>
                <select value={mapping.skuCol} onChange={(e) => setMapping({ ...mapping, skuCol: e.target.value })}>
                  <option value="">Otomatik üret</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Marka Sütunu (Opsiyonel)</label>
                <select value={mapping.brandCol} onChange={(e) => setMapping({ ...mapping, brandCol: e.target.value })}>
                  <option value="">Yok (Tanımsız olarak açılır)</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Kategori Sütunu (Opsiyonel)</label>
                <select value={mapping.categoryCol} onChange={(e) => setMapping({ ...mapping, categoryCol: e.target.value })}>
                  <option value="">Yok (Tamamlanacak olarak açılır)</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {inspect.sampleRows.length > 0 && (
              <div style={{ marginTop: 8, marginBottom: 14, overflowX: 'auto' }}>
                <label>İlk {inspect.sampleRows.length} Satır Örneği</label>
                <table>
                  <thead>
                    <tr>
                      {inspect.headers.map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {inspect.sampleRows.map((sr, idx) => (
                      <tr key={idx}>
                        {inspect.headers.map((h) => (
                          <td key={h}>{sr[h] || '—'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <button className="primary" disabled={busy}>
              {busy ? 'Hazırlanıyor…' : 'Önizle ve Doğrula'}
            </button>
          </div>
        </form>
      )}

      {preview && !result && (
        <>
          <div className="stats-grid">
            <div className="stat-box">
              <div className="stat-label">Toplam Kalem</div>
              <div className="stat-value">{preview.summary.totalRows}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Mevcut Eşleşen</div>
              <div className="stat-value">{preview.summary.matchedCount}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Yeni Taslak Kart</div>
              <div className="stat-value">{preview.summary.newDraftCount}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Ortak Barkod</div>
              <div className="stat-value">{preview.summary.sharedConflictCount}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Hatalı Satır</div>
              <div className="stat-value">{preview.summary.errorCount}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Toplam Beklenen Adet</div>
              <div className="stat-value">{preview.summary.totalQty}</div>
            </div>
          </div>

          <div className="card flush">
            <div className="card-header">
              <h2>3. Alım Partisi ve Onay Ayarları</h2>
            </div>
            <div style={{ padding: '18px 20px' }}>
              <div style={{ marginBottom: 14 }}>
                <label className="check-inline">
                  <input
                    type="checkbox"
                    checked={batchOpts.createBatch}
                    onChange={(e) => setBatchOpts({ ...batchOpts, createBatch: e.target.checked })}
                  />
                  <strong>Alım Partisi (Beklenen Liste) Oluştur</strong> — stok adetleri beklenen kabul listesine yazılsın
                </label>
              </div>
              <div className="row">
                {batchOpts.createBatch && (
                  <>
                    <div className="field">
                      <label>Parti Referans No (Boş bırakılırsa otomatik üretilir)</label>
                      <input
                        value={batchOpts.referenceNo}
                        onChange={(e) => setBatchOpts({ ...batchOpts, referenceNo: e.target.value })}
                        placeholder="Örn. ALIM-2026-001"
                      />
                    </div>
                    <div className="field">
                      <label>Tedarikçi / Kaynak</label>
                      <input
                        value={batchOpts.supplierName}
                        onChange={(e) => setBatchOpts({ ...batchOpts, supplierName: e.target.value })}
                        placeholder="Örn. Amazon Tasfiye / Hepsiburada"
                      />
                    </div>
                    <div className="field">
                      <label>İrsaliye No (Opsiyonel)</label>
                      <input
                        value={batchOpts.waybillNo}
                        onChange={(e) => setBatchOpts({ ...batchOpts, waybillNo: e.target.value })}
                      />
                    </div>
                  </>
                )}
                <div className="field">
                  <label>Yeni Kartlar İçin Seri Takip Politikası</label>
                  <select
                    value={batchOpts.defaultSerialPolicy}
                    onChange={(e) => setBatchOpts({ ...batchOpts, defaultSerialPolicy: e.target.value })}
                  >
                    {Object.entries(SERIAL_TR).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>

          <div className="card flush">
            <div className="card-header">
              <h2>Önizleme Tablosu</h2>
              <button
                className="primary"
                disabled={busy || rows.filter((r) => r.status !== 'INVALID').length === 0}
                onClick={handleCommit}
              >
                {busy ? 'Kaydediliyor…' : 'Onayla ve Kartları Oluştur'}
              </button>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Satır</th>
                    <th>Excel Ürün Adı</th>
                    <th>Kod &amp; Tip</th>
                    <th>Adet</th>
                    <th>İşlem / Eşleştirme</th>
                    <th>Uyarılar</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, idx) => (
                    <tr key={idx}>
                      <td className="muted">{r.rowNumbers.join(', ')}</td>
                      <td>{r.name}</td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span className="code-pill">{r.code || '—'}</span>
                          {r.status !== 'INVALID' && r.action === 'CREATE_DRAFT' ? (
                            <select
                              value={r.codeType}
                              onChange={(e) => updateRow(idx, { codeType: e.target.value })}
                              style={{ fontSize: 12, padding: '3px 6px' }}
                            >
                              {Object.entries(BARCODE_TYPE_TR).map(([k, v]) => (
                                <option key={k} value={k}>
                                  {v}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="muted" style={{ fontSize: 12 }}>
                              {BARCODE_TYPE_TR[r.codeType] ?? r.codeType}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <strong>{r.qty}</strong>
                      </td>
                      <td>
                        {r.status === 'INVALID' ? (
                          <span className="badge" style={{ color: 'var(--danger)' }}>
                            Atlanacak
                          </span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <select
                              value={r.action === 'CREATE_DRAFT' ? '__CREATE_DRAFT__' : r.targetVariantId ?? ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === '__CREATE_DRAFT__') {
                                  updateRow(idx, { action: 'CREATE_DRAFT', targetVariantId: undefined });
                                } else {
                                  updateRow(idx, { action: 'USE_EXISTING', targetVariantId: val });
                                }
                              }}
                              style={{ fontSize: 12.5, padding: '4px 8px', maxWidth: 300 }}
                            >
                              {r.matches.map((m) => (
                                <option key={m.variantId} value={m.variantId}>
                                  Mevcut: {m.productName} ({m.sku} · {STATUS_TR[m.productStatus]})
                                </option>
                              ))}
                              <option value="__CREATE_DRAFT__">
                                {r.matches.length > 0 ? '+ Ortak Barkodlu Yeni Taslak Kart Aç' : '+ Yeni Taslak Kart Oluştur'}
                              </option>
                            </select>
                            {r.action === 'CREATE_DRAFT' && r.matches.length > 0 && (
                              <span className="badge DRAFT">Ortak barkodla yeni ürün açılacak</span>
                            )}
                          </div>
                        )}
                      </td>
                      <td style={{ fontSize: 12.5 }}>
                        {r.error && <div style={{ color: 'var(--danger)' }}>{r.error}</div>}
                        {r.warnings.map((w, wi) => (
                          <div key={wi} style={{ color: 'var(--warn)' }}>
                            {w}
                          </div>
                        ))}
                        {!r.error && r.warnings.length === 0 && <span className="muted">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  );
}
