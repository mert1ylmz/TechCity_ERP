import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiForm, tokens } from '../api';
import { useUiFeedback } from '../context/UiFeedbackContext';

interface PixaStats {
  total: number;
  withImage: number;
  withBrand: number;
  withDescription: number;
  lastUpdatedAt: string | null;
  lastSourceFileName: string | null;
  lastUploadedByName: string | null;
}

interface PixaItem {
  id: string;
  pixaProductId: string;
  barcode: string | null;
  sku: string | null;
  sku2: string | null;
  name: string;
  brand: string | null;
  description: string | null;
  imageUrl: string | null;
  updatedAt: string;
}

interface PixaColumnMapping {
  primaryJoinCol: string;
  barcodeCol: string;
  skuCol: string;
  sku2Col: string;
  nameCol: string;
  brandCol: string;
  shortDescCol: string;
  longDescCol: string;
  imageUrlCol: string;
  secondaryJoinCol: string;
  secondarySkuCol: string;
  secondaryImageCol: string;
}

interface PixaInspectResponse {
  primary: {
    fileName: string;
    rowCount: number;
    headers: string[];
    sampleRows: Record<string, string>[];
  };
  secondary: {
    fileName: string;
    rowCount: number;
    headers: string[];
    sampleRows: Record<string, string>[];
  } | null;
  suggestedMapping: PixaColumnMapping;
}

interface PixaImportResult {
  sourceFileName: string;
  totalRows: number;
  upsertedCount: number;
  matchedSecondaryCount: number;
  withImageCount: number;
  withBrandCount: number;
  withDescriptionCount: number;
  skippedCount: number;
}

const EMPTY_MAPPING: PixaColumnMapping = {
  primaryJoinCol: '',
  barcodeCol: '',
  skuCol: '',
  sku2Col: '',
  nameCol: '',
  brandCol: '',
  shortDescCol: '',
  longDescCol: '',
  imageUrlCol: '',
  secondaryJoinCol: '',
  secondarySkuCol: '',
  secondaryImageCol: '',
};

export function PixaSourcePanel() {
  const qc = useQueryClient();
  const { confirm } = useUiFeedback();
  const [primaryFile, setPrimaryFile] = useState<File | null>(null);
  const [secondaryFile, setSecondaryFile] = useState<File | null>(null);
  const [inspect, setInspect] = useState<PixaInspectResponse | null>(null);
  const [mapping, setMapping] = useState<PixaColumnMapping>(EMPTY_MAPPING);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<PixaImportResult | null>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const statsQ = useQuery<PixaStats>({
    queryKey: ['pixa-source-stats'],
    queryFn: () => api<PixaStats>('/catalog/pixa-source/stats'),
  });

  const itemsQ = useQuery<{ items: PixaItem[]; total: number; page: number; totalPages: number }>({
    queryKey: ['pixa-source-items', search, page],
    queryFn: () => {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      params.set('page', String(page));
      params.set('limit', '25');
      return api(`/catalog/pixa-source/items?${params.toString()}`);
    },
  });

  const handleInspect = async () => {
    if (!primaryFile) {
      setError('Lütfen ana Pixa katalog dosyasını (.xlsx veya .csv) seçin.');
      return;
    }
    setError(null);
    setImportResult(null);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('primaryFile', primaryFile);
      if (secondaryFile) fd.append('secondaryFile', secondaryFile);
      const res = await apiForm<PixaInspectResponse>('/catalog/pixa-source/inspect', fd);
      setInspect(res);
      setMapping({ ...EMPTY_MAPPING, ...res.suggestedMapping });
    } catch (e: any) {
      setError(e?.message || 'Dosyalar incelenirken hata oluştu');
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!primaryFile) {
      setError('Lütfen ana Pixa katalog dosyasını seçin.');
      return;
    }
    if (!mapping.nameCol) {
      setError('Ürün Adı sütunu seçilmelidir.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('primaryFile', primaryFile);
      if (secondaryFile) fd.append('secondaryFile', secondaryFile);
      fd.append('mapping', JSON.stringify(mapping));
      const res = await apiForm<PixaImportResult>('/catalog/pixa-source/import', fd);
      setImportResult(res);
      setInspect(null);
      qc.invalidateQueries({ queryKey: ['pixa-source-stats'] });
      qc.invalidateQueries({ queryKey: ['pixa-source-items'] });
    } catch (e: any) {
      setError(e?.message || 'Dahili Pixa kaynağına aktarım sırasında hata oluştu');
    } finally {
      setBusy(false);
    }
  };

  const handleExportExcel = async () => {
    setError(null);
    setExporting(true);
    try {
      const res = await fetch('/api/catalog/pixa-source/export', {
        headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || `Dışa aktarım başarısız (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Pixa_Dahili_Depo_${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setError(e?.message || 'Excel dışa aktarımı sırasında hata oluştu');
    } finally {
      setExporting(false);
    }
  };

  const handleClearAll = async () => {
    const ok = await confirm({
      title: '⚠️ Veri Havuzunu Temizle',
      message: 'Dahili Pixa veri havuzundaki TÜM kayıtlar silinecek. Emin misiniz?',
      confirmLabel: 'Tümünü Sil',
      danger: true,
    });
    if (!ok) return;
    setError(null);
    setBusy(true);
    try {
      await api('/catalog/pixa-source/items', { method: 'DELETE' });
      setImportResult(null);
      qc.invalidateQueries({ queryKey: ['pixa-source-stats'] });
      qc.invalidateQueries({ queryKey: ['pixa-source-items'] });
    } catch (e: any) {
      setError(e?.message || 'Havuz temizlenirken hata oluştu');
    } finally {
      setBusy(false);
    }
  };

  const stats = statsQ.data;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="info-banner" style={{ fontSize: 13 }}>
        <span>
          🔒 <strong>Yöneticiye Özel Dahili Veri Kaynağı (Pixa):</strong> Buraya yüklenen dosyalar doğrudan aktif ürün
          kataloğuna eklenmez. Ürün bilgisi pazaryerlerinden (Trendyol / HB / Amazon) bulunamadığında{' '}
          <strong>İnternet Araması ve Katalog Zekasından ÖNCE</strong> yalnızca kesin Barkod/SKU eşleşmesiyle buradan
          çekilir (Ad, Marka, Temizlenmiş Açıklama, Görsel URL — fiyat alınmaz) ve ilgili karta{' '}
          <strong>"Pixa kataloğundan çekildi"</strong> uyarısı eklenir.
        </span>
      </div>

      {error && <div className="error">{error}</div>}

      {importResult && (
        <div className="ok-banner">
          <strong>Pixa Dahili Havuzu Güncellendi:</strong> {importResult.upsertedCount} kayıt işlendi
          {importResult.matchedSecondaryCount > 0 && ` (${importResult.matchedSecondaryCount} görsel/ikincil satır eşleşti)`},{' '}
          {importResult.withImageCount} görselli, {importResult.withBrandCount} markalı,{' '}
          {importResult.withDescriptionCount} açıklamalı
          {importResult.skippedCount > 0 && ` (${importResult.skippedCount} geçersiz/kodsuz satır atlandı)`}.
        </div>
      )}

      {/* Özet Kartları */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>Havuz Durumu</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
              {stats?.lastUpdatedAt
                ? `Son güncelleme: ${new Date(stats.lastUpdatedAt).toLocaleString('tr-TR')}${stats.lastUploadedByName ? ` (${stats.lastUploadedByName})` : ''}${stats.lastSourceFileName ? ` · ${stats.lastSourceFileName}` : ''}`
                : 'Henüz dahili Pixa verisi yüklenmedi.'}
            </p>
          </div>
          {(stats?.total ?? 0) > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="sm primary" onClick={handleExportExcel} disabled={busy || exporting}>
                {exporting ? '⏳ Hazırlanıyor…' : '📥 Pixa Deposunu Excel’e Aktar'}
              </button>
              <button type="button" className="sm danger" onClick={handleClearAll} disabled={busy || exporting}>
                🗑 Havuzu Temizle
              </button>
            </div>
          )}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginTop: 12 }}>
          <div style={{ padding: 10, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)' }}>
            <div className="muted" style={{ fontSize: 12 }}>Toplam Kayıt</div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{stats?.total ?? 0}</div>
          </div>
          <div style={{ padding: 10, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)' }}>
            <div className="muted" style={{ fontSize: 12 }}>Görselli Kayıt</div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{stats?.withImage ?? 0}</div>
          </div>
          <div style={{ padding: 10, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)' }}>
            <div className="muted" style={{ fontSize: 12 }}>Markalı Kayıt</div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{stats?.withBrand ?? 0}</div>
          </div>
          <div style={{ padding: 10, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)' }}>
            <div className="muted" style={{ fontSize: 12 }}>Açıklamalı Kayıt</div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{stats?.withDescription ?? 0}</div>
          </div>
        </div>
      </div>

      {/* Dosya Yükleme & Birleştirme */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>1. Pixa Dosyalarını Yükle ve Sütunları Eşleştir</h3>
        <div className="row" style={{ marginBottom: 12 }}>
          <div className="field">
            <label>Ana Katalog Dosyası (.xlsx veya .csv — Zorunlu)</label>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => {
                setPrimaryFile(e.target.files?.[0] ?? null);
                setInspect(null);
              }}
            />
            <span className="muted" style={{ fontSize: 11.5 }}>
              Örn: <code>idefix-urunler-....xlsx</code> (Ürün Adı, Barkod, SKU, Marka, Kısa/Uzun Açıklama)
            </span>
          </div>
          <div className="field">
            <label>İkincil Görsel Dosyası (.csv veya .xlsx — Opsiyonel)</label>
            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={(e) => {
                setSecondaryFile(e.target.files?.[0] ?? null);
                setInspect(null);
              }}
            />
            <span className="muted" style={{ fontSize: 11.5 }}>
              Örn: <code>IdefixProductCatalogFull_Information.csv</code> (Id / Sku üzerinden görsel URL birleştirilir)
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="primary" onClick={handleInspect} disabled={busy || !primaryFile}>
            {busy ? '⏳ İnceleniyor…' : '🔍 Dosyaları İncele & Sütunları Getir'}
          </button>
        </div>

        {inspect && (
          <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
            <h4 style={{ margin: '0 0 10px' }}>
              2. Sütun Başlığı Eşleştirme ({inspect.primary.rowCount} ana satır
              {inspect.secondary ? ` · ${inspect.secondary.rowCount} görsel satırı` : ''})
            </h4>

            <div className="row">
              {[
                { key: 'nameCol', label: 'Ürün Adı *' },
                { key: 'barcodeCol', label: 'EAN / Barkod' },
                { key: 'skuCol', label: 'Stok Kodu / SKU' },
                { key: 'sku2Col', label: 'Stok Kodu 2' },
                { key: 'brandCol', label: 'Marka' },
                { key: 'shortDescCol', label: 'Kısa Açıklama' },
                { key: 'longDescCol', label: 'Uzun Açıklama (HTML Temizlenir)' },
                { key: 'imageUrlCol', label: 'Ana Dosyadaki Görsel URL (Varsa)' },
                { key: 'primaryJoinCol', label: 'Birleştirme Anahtarı (ProductId)' },
              ].map((f) => (
                <div className="field" key={f.key}>
                  <label>{f.label}</label>
                  <select
                    value={(mapping as unknown as Record<string, string>)[f.key] ?? ''}
                    onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })}
                  >
                    <option value="">Yok</option>
                    {inspect.primary.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            {inspect.secondary && (
              <div className="row" style={{ marginTop: 10 }}>
                {[
                  { key: 'secondaryJoinCol', label: 'İkincil Dosya Eşleştirme Anahtarı (Id)' },
                  { key: 'secondarySkuCol', label: 'İkincil Dosya Yedek SKU/Barkod' },
                  { key: 'secondaryImageCol', label: 'İkincil Dosya Görsel URL (Ürün Adı Src)' },
                ].map((f) => (
                  <div className="field" key={f.key}>
                    <label>{f.label}</label>
                    <select
                      value={(mapping as unknown as Record<string, string>)[f.key] ?? ''}
                      onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })}
                    >
                      <option value="">Yok</option>
                      {inspect.secondary!.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            <div style={{ marginTop: 14, display: 'flex', gap: 10, alignItems: 'center' }}>
              <button type="button" className="primary" onClick={handleImport} disabled={busy || !mapping.nameCol}>
                {busy ? '⏳ Havuza Kaydediliyor…' : '💾 Dahili Pixa Havuzuna Kaydet / Güncelle'}
              </button>
              <span className="muted" style={{ fontSize: 12 }}>
                HTML açıklamalar temiz metne (+ korunan görsellere) dönüştürülür; fiyatlar alınmaz.
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Havuzdaki Kayıtlar */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>Yüklü Pixa Kayıtları ({itemsQ.data?.total ?? 0})</h3>
          <input
            type="search"
            placeholder="Barkod, SKU, Marka veya Ürün Adı ara..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            style={{ minWidth: 260 }}
          />
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Görsel</th>
                <th>Ürün Adı</th>
                <th>Marka</th>
                <th>Barkod / SKU</th>
                <th>Açıklama</th>
              </tr>
            </thead>
            <tbody>
              {(itemsQ.data?.items ?? []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 16 }}>
                    Kayıt bulunamadı.
                  </td>
                </tr>
              ) : (
                (itemsQ.data?.items ?? []).map((item) => (
                  <tr key={item.id}>
                    <td style={{ width: 52 }}>
                      {item.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt={item.name}
                          style={{ width: 40, height: 40, objectFit: 'contain', borderRadius: 4, background: '#fff', border: '1px solid var(--border)' }}
                        />
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td style={{ maxWidth: 320 }}>
                      <div style={{ fontWeight: 600 }}>{item.name}</div>
                      <div className="muted" style={{ fontSize: 11 }}>Pixa ID: {item.pixaProductId}</div>
                    </td>
                    <td>{item.brand || <span className="muted">—</span>}</td>
                    <td style={{ fontFamily: 'monospace', fontSize: 12 }}>
                      <div>{item.barcode || '—'}</div>
                      {item.sku && item.sku !== item.barcode && <div className="muted">SKU: {item.sku}</div>}
                    </td>
                    <td style={{ maxWidth: 320, fontSize: 12 }}>
                      {item.description ? (
                        <span>
                          {item.description.slice(0, 110)}
                          {item.description.length > 110 ? '…' : ''}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {(itemsQ.data?.totalPages ?? 1) > 1 && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, marginTop: 10 }}>
            <button type="button" className="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              ← Önceki
            </button>
            <span className="muted" style={{ fontSize: 12 }}>
              Sayfa {page} / {itemsQ.data?.totalPages ?? 1}
            </span>
            <button
              type="button"
              className="sm"
              disabled={page >= (itemsQ.data?.totalPages ?? 1)}
              onClick={() => setPage((p) => p + 1)}
            >
              Sonraki →
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
