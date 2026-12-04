import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { BulkActionBar } from '../components/BulkActionBar';
import { CategoryPath } from '../components/CategoryPath';
import { LabelPrintModal, PrintableLabel } from '../components/LabelPrintModal';
import { QcCardModal } from '../components/QcCardModal';
import { ReQcHandoverPanel } from '../components/ReQcHandoverPanel';
import type { Me } from '../App';
import { UNIT_STATUS_TR, SUPPLIER_CHANNEL_TR } from '../types';
import { useDebounce } from '../utils/useDebounce';

interface UnitRow {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  originalBarcodeCode?: string | null;
  altCode?: string | null;
  sourceChannel?: string | null;
  manufacturerSerial: string | null;
  status: string;
  qcGrade?: string | null;
  createdAt: string;
  preAcceptedAt?: string | null;
  goodsReceivedAt?: string | null;
  categoryPath?: string[];
  location: { code: string; type: string; warehouse?: { name: string } } | null;
  variant: {
    sku: string;
    product: { id: string; name: string };
    barcodes: { code: string }[];
  };
}

interface UnitsRes {
  items: UnitRow[];
  total: number;
  page: number;
  pageSize: number;
}

export function Units({ me }: { me: Me }) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [selectedCardSerial, setSelectedCardSerial] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const canHandover = me.permissions.includes('warehouse.handover') || me.permissions.includes('user.manage');

  const debouncedSearch = useDebounce(search, 350);

  const q = useQuery({
    queryKey: ['units', debouncedSearch, status, page],
    queryFn: () => {
      const p = new URLSearchParams();
      if (debouncedSearch) p.set('search', debouncedSearch);
      if (status) p.set('status', status);
      p.set('page', String(page));
      return api<UnitsRes>(`/receiving/units?${p.toString()}`);
    },
  });

  const items = q.data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((q.data?.total ?? 0) / 50));

  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAll = () => {
    if (selected.length === items.length) setSelected([]);
    else setSelected(items.map((u) => u.id));
  };

  const toLabel = (u: UnitRow): PrintableLabel => ({
    unitId: u.id,
    erpSerial: u.erpSerial.trim(),
    barcodeCode: u.originalBarcodeCode ?? u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku,
    productName: u.variant.product.name,
    grade: u.qcGrade ?? undefined,
    altCode: u.altCode ?? undefined,
  });

  const handlePrintSelected = () => {
    const chosen = items.filter((u) => selected.includes(u.id)).map(toLabel);
    if (chosen.length > 0) setPrintLabels(chosen);
  };


  return (
    <>
      <div className="page-header">
        <div>
          <h1>Cihazlar &amp; ERP Seri Numaraları</h1>
          <p className="page-subtitle">
            {q.data ? `${q.data.total} fiziksel cihaz kayıtlı` : 'Fiziksel envanter yükleniyor…'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {selected.length > 0 && (
            <button className="primary" onClick={handlePrintSelected}>
              Seçili Etiketleri Yazdır ({selected.length})
            </button>
          )}
          <Link to="/on-kabul">
            <button>Dış Kabul</button>
          </Link>
          <Link to="/mal-kabul">
            <button>İç Kabul</button>
          </Link>
        </div>
      </div>

      {canHandover && <ReQcHandoverPanel onSent={setNotice} />}

      {notice && (
        <div className="success" onClick={() => setNotice('')}>
          {notice}
        </div>
      )}

      <div className="card" style={{ padding: '12px 16px' }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <input
            placeholder="ERP seri no (100000…), TCH-ALT-..., barkod, SKU veya ürün adı ara…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
              setSelected([]);
            }}
            style={{ width: 340 }}
          />
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
              setSelected([]);
            }}
          >
            <option value="">Tüm durumlar</option>
            {Object.entries(UNIT_STATUS_TR).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          {(search.trim() || status) && (
            <button
              type="button"
              className="sm"
              onClick={() => {
                setSearch('');
                setStatus('');
                setPage(1);
                setSelected([]);
              }}
            >
              Filtreleri Temizle
            </button>
          )}
        </div>
      </div>

      <div className="card flush">
        <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th style={{ width: 36 }}>
                <input
                  type="checkbox"
                  aria-label="Tüm cihazları seç"
                  checked={items.length > 0 && selected.length === items.length}
                  onChange={toggleAll}
                />
              </th>
              <th>ERP Seri No</th>
              <th>Ürün Adı</th>
              <th className="col-hide-tablet">SKU</th>
              <th className="col-hide-tablet">Barkod</th>
              <th>Lokasyon</th>
              <th>Durum</th>
              <th>Etiket</th>
            </tr>
          </thead>
          <tbody>
            {items.map((u) => (
              <tr key={u.id}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Cihazı seç: ${u.erpSerial.trim()}`}
                    checked={selected.includes(u.id)}
                    onChange={() => toggle(u.id)}
                  />
                </td>
                <td>
                  <span className="code-pill">{u.erpSerial.trim()}</span>
                </td>
                <td>
                  <Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link>
                  <div className="mobile-row-meta">
                    SKU: {u.variant.sku} · Barkod: {u.originalBarcodeCode ?? u.barcodeCode ?? u.variant.barcodes[0]?.code ?? '—'}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 3, alignItems: 'center' }}>
                    {u.altCode && (
                      <Link
                        to={`/alternatif-kodlar?code=${encodeURIComponent(u.altCode)}`}
                        className="badge"
                        style={{ background: '#ede9fe', color: '#5b21b6', fontWeight: 700, fontSize: 11 }}
                      >
                        🔗 {u.altCode}
                      </Link>
                    )}
                    {u.sourceChannel && (
                      <span className="badge neutral" style={{ fontSize: 10.5 }}>
                        {SUPPLIER_CHANNEL_TR[u.sourceChannel] ?? u.sourceChannel}
                      </span>
                    )}
                  </div>
                  {u.categoryPath && u.categoryPath.length > 0 && (
                    <CategoryPath categoryPath={u.categoryPath} style={{ marginTop: 2 }} />
                  )}
                </td>
                <td className="col-hide-tablet">
                  <span className="code-pill">{u.variant.sku}</span>
                </td>
                <td className="col-hide-tablet">
                  <span className="code-pill">{u.originalBarcodeCode ?? u.barcodeCode ?? u.variant.barcodes[0]?.code ?? '—'}</span>
                </td>
                <td>
                  {u.location?.code ?? '—'}
                  {u.location?.warehouse?.name && (
                    <div className="muted" style={{ fontSize: 11.5 }}>{u.location.warehouse.name}</div>
                  )}
                </td>
                <td>
                  <span className={`badge ${u.status === 'SELLABLE' ? 'ACTIVE' : 'DRAFT'}`}>
                    {UNIT_STATUS_TR[u.status] ?? u.status}
                  </span>
                </td>
                <td>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <button className="sm" onClick={() => setPrintLabels([toLabel(u)])}>
                      Yazdır
                    </button>
                    {(u.qcGrade || u.status.startsWith('QC_') || u.status === 'SELLABLE') && (
                      <button
                        className="sm secondary"
                        onClick={() => setSelectedCardSerial(u.erpSerial.trim())}
                        title="Kalite Kontrol Muayene Kartını Görüntüle"
                      >
                        📋 KK
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {q.isLoading && (
              <tr>
                <td colSpan={8} className="muted">
                  Cihazlar yükleniyor…
                </td>
              </tr>
            )}
            {!q.isLoading && items.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  Kayıtlı cihaz bulunamadı.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
        {q.data && totalPages > 1 && (
          <div className="pagination">
            <span>
              Sayfa {q.data.page} / {totalPages} (Toplam {q.data.total})
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="sm"
                disabled={page <= 1}
                onClick={() => {
                  setPage((p) => p - 1);
                  setSelected([]);
                }}
              >
                ← Önceki
              </button>
              <button
                className="sm"
                disabled={page >= totalPages}
                onClick={() => {
                  setPage((p) => p + 1);
                  setSelected([]);
                }}
              >
                Sonraki →
              </button>
            </div>
          </div>
        )}
      </div>

      <BulkActionBar selectedCount={selected.length} entityLabel="cihaz" onClear={() => setSelected([])}>
        <button type="button" className="sm primary" onClick={handlePrintSelected}>
          🏷️ Seçilenlere Etiket Yazdır ({selected.length})
        </button>
      </BulkActionBar>



      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
      {selectedCardSerial && (
        <QcCardModal identifier={selectedCardSerial} onClose={() => setSelectedCardSerial(null)} />
      )}
    </>
  );
}
