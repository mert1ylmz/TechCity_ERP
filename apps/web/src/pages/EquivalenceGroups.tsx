import { FormEvent, Fragment, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import { LabelPrintModal, PrintableLabel } from '../components/LabelPrintModal';
import { SendToMarketplaceModal } from '../components/SendToMarketplaceModal';
import { UniversalScanModal } from '../components/UniversalScanModal';
import { useUiFeedback } from '../context/UiFeedbackContext';
import {
  EquivalenceGroupDetail,
  Product,
  StageBucketCounts,
  SUPPLIER_CHANNEL_TR,
  UNIT_STATUS_TR,
  WAREHOUSE_CATEGORY_TR,
} from '../types';

interface GroupListRow {
  id: string;
  altCode: string;
  canonicalName: string;
  masterVariantId: string | null;
  unifiedSalePrice: number | null;
  allocationStrategy: string;
  status: string;
  note: string | null;
  memberCount: number;
  totalsByStage: StageBucketCounts;
  totalPhysical: number;
  totalSellable: number;
  isOutOfStock: boolean;
  sources: {
    variantId: string;
    productId: string;
    productName: string;
    brandName: string;
    sku: string;
    sourceChannel: string;
    primaryBarcode: string | null;
    stageCounts: StageBucketCounts;
  }[];
  channelMappings: { id: string; channel: string; listingBarcode: string | null; listingSku: string | null }[];
}

interface DuplicateSuggestion {
  score: number;
  reason: string;
  left: {
    variantId: string;
    productId: string;
    productName: string;
    brandName: string;
    sku: string;
    primaryBarcode: string;
    sourceChannel: string | null;
    altCode: string | null;
  };
  right: {
    variantId: string;
    productId: string;
    productName: string;
    brandName: string;
    sku: string;
    primaryBarcode: string;
    sourceChannel: string | null;
    altCode: string | null;
  };
}

export function EquivalenceGroups({ me }: { me: Me }) {
  const qc = useQueryClient();
  const loc = useLocation();
  const { confirm } = useUiFeedback();
  const canWrite = me.permissions.includes('catalog.write');

  const [tab, setTab] = useState<'groups' | 'suggestions'>('groups');
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'ALL' | 'IN_STOCK' | 'OUT_OF_STOCK'>('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedMemberUnits, setExpandedMemberUnits] = useState<{ variantId: string; stageFilter?: string } | null>(null);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createNote, setCreateNote] = useState('');
  const [createStrategy, setCreateStrategy] = useState<'FIFO' | 'PRIORITY_THEN_FIFO'>('FIFO');
  const [productSearch, setProductSearch] = useState('');
  const [selectedVariantIds, setSelectedVariantIds] = useState<string[]>([]);

  const [showAddMemberModal, setShowAddMemberModal] = useState(false);
  const [addSearch, setAddSearch] = useState('');

  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergeSourceId, setMergeSourceId] = useState('');
  const [showMarketplaceModal, setShowMarketplaceModal] = useState(false);

  const [channelForm, setChannelForm] = useState({
    channel: 'HEPSIBURADA',
    listingBarcode: '',
    listingSku: '',
    note: '',
  });

  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [scanModalCode, setScanModalCode] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [errMsg, setErrMsg] = useState('');

  // Query parameter ?code=TCH-ALT-001 ile gelindiğinde doğrudan seç
  useEffect(() => {
    const sp = new URLSearchParams(loc.search);
    const codeParam = sp.get('code');
    if (codeParam) {
      setSearch(codeParam);
      setSelectedId(codeParam);
    }
  }, [loc.search]);

  const groupsQ = useQuery({
    queryKey: ['equivalence-groups', search, stockFilter],
    queryFn: () => {
      const p = new URLSearchParams();
      if (search.trim()) p.set('search', search.trim());
      if (stockFilter !== 'ALL') p.set('stockFilter', stockFilter);
      return api<GroupListRow[]>(`/catalog/equivalence?${p.toString()}`);
    },
  });

  const detailQ = useQuery({
    queryKey: ['equivalence-detail', selectedId],
    queryFn: () => api<EquivalenceGroupDetail>(`/catalog/equivalence/${encodeURIComponent(selectedId!)}`),
    enabled: Boolean(selectedId),
  });

  const suggestionsQ = useQuery({
    queryKey: ['equivalence-suggestions'],
    queryFn: () => api<DuplicateSuggestion[]>('/catalog/equivalence/suggestions'),
    enabled: tab === 'suggestions',
  });

  const pickerQ = useQuery({
    queryKey: ['products-picker', showCreateModal ? productSearch : addSearch],
    queryFn: () => {
      const q = (showCreateModal ? productSearch : addSearch).trim();
      return api<{ items: Product[] }>(`/catalog/products?page=1${q ? `&search=${encodeURIComponent(q)}` : ''}`);
    },
    enabled: showCreateModal || showAddMemberModal,
  });

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['equivalence-groups'] });
    qc.invalidateQueries({ queryKey: ['equivalence-detail'] });
    qc.invalidateQueries({ queryKey: ['equivalence-suggestions'] });
    qc.invalidateQueries({ queryKey: ['products'] });
    qc.invalidateQueries({ queryKey: ['product'] });
  };

  const createMut = useMutation({
    mutationFn: () =>
      api<EquivalenceGroupDetail>('/catalog/equivalence', {
        method: 'POST',
        body: JSON.stringify({
          canonicalName: createName.trim() || undefined,
          variantIds: selectedVariantIds,
          allocationStrategy: createStrategy,
          note: createNote.trim() || undefined,
        }),
      }),
    onSuccess: (res) => {
      setShowCreateModal(false);
      setSelectedVariantIds([]);
      setCreateName('');
      setCreateNote('');
      setSelectedId(res.group.id);
      setFeedback(`✓ ${res.group.altCode} alternatif kod grubu oluşturuldu.`);
      setErrMsg('');
      invalidateAll();
    },
    onError: (e) => setErrMsg((e as Error).message),
  });

  const addMemberMut = useMutation({
    mutationFn: (variantId: string) =>
      api<EquivalenceGroupDetail>(`/catalog/equivalence/${detailQ.data!.group.id}/members`, {
        method: 'POST',
        body: JSON.stringify({ variantIds: [variantId] }),
      }),
    onSuccess: (res) => {
      setShowAddMemberModal(false);
      setFeedback(`✓ Ürün ${res.group.altCode} grubuna eklendi.`);
      setErrMsg('');
      invalidateAll();
    },
    onError: (e) => setErrMsg((e as Error).message),
  });

  const removeMemberMut = useMutation({
    mutationFn: (variantId: string) =>
      api<EquivalenceGroupDetail>(`/catalog/equivalence/${detailQ.data!.group.id}/members/${variantId}`, {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      setFeedback(`✓ Üye ${res.group.altCode} grubundan ayrıldı (grup kodu ve geçmiş veriler korundu).`);
      setErrMsg('');
      invalidateAll();
    },
    onError: (e) => setErrMsg((e as Error).message),
  });

  const mergeMut = useMutation({
    mutationFn: () =>
      api<EquivalenceGroupDetail>(`/catalog/equivalence/${detailQ.data!.group.id}/merge`, {
        method: 'POST',
        body: JSON.stringify({ sourceGroupId: mergeSourceId }),
      }),
    onSuccess: (res) => {
      setShowMergeModal(false);
      setMergeSourceId('');
      setFeedback(`✓ İki grup ${res.group.altCode} çatısı altında birleştirildi (eski kod alias olarak yaşamaya devam eder).`);
      setErrMsg('');
      invalidateAll();
    },
    onError: (e) => setErrMsg((e as Error).message),
  });

  const deleteGroupMut = useMutation({
    mutationFn: (id: string) =>
      api<{ ok: boolean; id: string; altCode: string; unlinkedCount: number }>(`/catalog/equivalence/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      setSelectedId(null);
      setExpandedMemberUnits(null);
      setFeedback(
        `✓ ${res.altCode} alternatif kod grubu silindi (${res.unlinkedCount} ürün bağımsız hale getirildi).`,
      );
      setErrMsg('');
      invalidateAll();
    },
    onError: (e) => setErrMsg((e as Error).message),
  });

  const channelMut = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return api<EquivalenceGroupDetail>(`/catalog/equivalence/${detailQ.data!.group.id}/channels`, {
        method: 'PUT',
        body: JSON.stringify({
          channel: channelForm.channel,
          listingBarcode: channelForm.listingBarcode.trim() || null,
          listingSku: channelForm.listingSku.trim() || null,
          note: channelForm.note.trim() || null,
        }),
      });
    },
    onSuccess: (res) => {
      setFeedback(`✓ ${res.group.altCode} kanal listeleme eşleşmesi güncellendi.`);
      setErrMsg('');
      invalidateAll();
    },
    onError: (e) => setErrMsg((e as Error).message),
  });

  const quickPairMut = useMutation({
    mutationFn: async (s: DuplicateSuggestion) => {
      // Eğer ikisinden biri zaten bir gruptaysa diğerini o gruba ekle; değilse yeni TCH-ALT grubu aç
      const existingAlt = s.left.altCode || s.right.altCode;
      if (existingAlt) {
        const targetIdOrCode = existingAlt;
        const memberToAdd = s.left.altCode ? s.right.variantId : s.left.variantId;
        return api<EquivalenceGroupDetail>(`/catalog/equivalence/${encodeURIComponent(targetIdOrCode)}/members`, {
          method: 'POST',
          body: JSON.stringify({ variantIds: [memberToAdd] }),
        });
      }
      return api<EquivalenceGroupDetail>('/catalog/equivalence', {
        method: 'POST',
        body: JSON.stringify({
          canonicalName: s.left.productName,
          variantIds: [s.left.variantId, s.right.variantId],
        }),
      });
    },
    onSuccess: (res) => {
      setTab('groups');
      setSelectedId(res.group.id);
      setFeedback(`✓ Ürünler ${res.group.altCode} Alternatif Kod Çatısı altına alındı.`);
      setErrMsg('');
      invalidateAll();
    },
    onError: (e) => setErrMsg((e as Error).message),
  });

  const detail = detailQ.data;

  const filterUnitsForStage = (units: EquivalenceGroupDetail['members'][number]['units'], stage?: string) => {
    if (!stage || stage === 'all') return units;
    if (stage === 'staging') return units.filter((u) => u.status === 'STAGING');
    if (stage === 'qc') return units.filter((u) => ['QC_PENDING', 'QC_IN_PROGRESS', 'QC_DONE_AWAITING_RELEASE'].includes(u.status));
    if (stage === 'sellable') return units.filter((u) => u.status === 'SELLABLE');
    if (stage === 'pendingPutaway') return units.filter((u) => u.status === 'SELLABLE_PENDING_PUTAWAY');
    if (stage === 'preAccepted') return units.filter((u) => u.status === 'PRE_ACCEPTED');
    return units;
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Alternatif Kod Grupları (TCH-ALT)</h1>
          <p className="page-subtitle">
            Farklı tedarikçilerden (Amazon, Hepsiburada, Trendyol…) farklı EAN/SKU ile gelen aynı ürünlerin ortak stok çatısı ve çapraz kanal eşleşmeleri
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" onClick={() => setScanModalCode('')}>
            🔍 3 Seviyeli Barkod Sorgula
          </button>
          {canWrite && (
            <button type="button" className="primary" onClick={() => setShowCreateModal(true)}>
              + Yeni Alternatif Kod Grubu
            </button>
          )}
        </div>
      </div>

      {feedback && <div className="success">{feedback}</div>}
      {errMsg && <div className="error">{errMsg}</div>}

      <div className="tabs" style={{ marginBottom: 14 }}>
        <button
          type="button"
          className={`tab-btn ${tab === 'groups' ? 'active' : ''}`}
          onClick={() => setTab('groups')}
        >
          🔗 Alternatif Kod Grupları ({groupsQ.data?.length ?? 0})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'suggestions' ? 'active' : ''}`}
          onClick={() => setTab('suggestions')}
        >
          💡 Olası Aynı Ürün Önerileri {suggestionsQ.data ? `(${suggestionsQ.data.length})` : ''}
        </button>
      </div>

      {tab === 'groups' && (
        <div style={{ display: 'grid', gridTemplateColumns: detail ? 'minmax(240px, 270px) minmax(0, 1fr)' : 'minmax(0, 1fr)', gap: 14, alignItems: 'start', width: '100%' }}>
          {/* Sol Panel: Grup Listesi */}
          <div className="card" style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="TCH-ALT-001, ürün adı, EAN veya SKU ara…"
                style={{ flex: 1, minWidth: 160 }}
              />
              <select
                value={stockFilter}
                onChange={(e) => setStockFilter(e.target.value as 'ALL' | 'IN_STOCK' | 'OUT_OF_STOCK')}
              >
                <option value="ALL">Tüm Gruplar (Stok 0 Dahil)</option>
                <option value="IN_STOCK">Stokta Olanlar</option>
                <option value="OUT_OF_STOCK">Stoğu Tükenenler (0)</option>
              </select>
            </div>

            {groupsQ.isLoading && <div className="muted">Yükleniyor…</div>}
            {!groupsQ.isLoading && (groupsQ.data?.length ?? 0) === 0 && (
              <div className="muted" style={{ padding: '16px 0' }}>
                Henüz Alternatif Kod Grubu yok. Farklı tedarikçilerden aynı ürün geldiğinde buradan veya Excel aktarımından oluşturabilirsiniz.
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {(groupsQ.data ?? []).map((g) => {
                const isSel = detail?.group.id === g.id || selectedId === g.altCode;
                return (
                  <div
                    key={g.id}
                    onClick={() => {
                      setSelectedId(g.id);
                      setExpandedMemberUnits(null);
                    }}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      cursor: 'pointer',
                      border: isSel ? '2px solid var(--accent)' : '1px solid var(--border)',
                      background: isSel ? '#eef2ff' : '#fff',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span className="code-pill" style={{ fontWeight: 700 }}>{g.altCode}</span>
                      {g.isOutOfStock ? (
                        <span className="badge DRAFT" style={{ fontSize: 11 }}>Stok 0 · Kalıcı Aktif</span>
                      ) : (
                        <span className="badge ACTIVE" style={{ fontSize: 11 }}>
                          Depoda: {g.totalPhysical} · Rafta: {g.totalSellable}
                        </span>
                      )}
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 6 }}>{g.canonicalName}</div>
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                      {g.memberCount} Kaynak:{' '}
                      {g.sources
                        .map((s) => `${SUPPLIER_CHANNEL_TR[s.sourceChannel] ?? s.sourceChannel} (${s.primaryBarcode ?? s.sku})`)
                        .join(' · ')}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Sağ Panel: Seçili Grup Detayı + Kaynak x Aşama x Seri Matrisi */}
          {detail && (
            <div className="card" style={{ minWidth: 0, overflow: 'hidden' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="code-pill" style={{ fontSize: 15, fontWeight: 800 }}>{detail.group.altCode}</span>
                    <span className="badge ACTIVE">Kalıcı Grup</span>
                    {detail.isOutOfStock && (
                      <span className="badge DRAFT">Stok Tükendi (0) — Yeni Alımlarda Korunur</span>
                    )}
                  </div>
                  <h2 style={{ margin: '6px 0 4px', fontSize: 17 }}>{detail.group.canonicalName}</h2>
                  {detail.group.aliases.length > 0 && (
                    <div className="muted" style={{ fontSize: 12 }}>
                      Yönlendirilen Eski Kodlar: {detail.group.aliases.map((a) => a.oldCode).join(', ')}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {me.permissions.includes('marketplace.manage') && (
                    <button
                      type="button"
                      className="sm primary"
                      onClick={() => setShowMarketplaceModal(true)}
                    >
                      🛒 Pazaryerine Gönder
                    </button>
                  )}
                  <button type="button" className="sm" onClick={() => setScanModalCode(detail.group.altCode)}>
                    🔍 Barkod Okuma Görünümü
                  </button>
                  {canWrite && (
                    <>
                      <button type="button" className="sm primary" onClick={() => setShowAddMemberModal(true)}>
                        + Gruba Ürün Ekle
                      </button>
                      {(groupsQ.data?.length ?? 0) > 1 && (
                        <button type="button" className="sm" onClick={() => setShowMergeModal(true)}>
                          ⇄ Başka Grupla Birleştir
                        </button>
                      )}
                      <button
                        type="button"
                        className="sm danger"
                        disabled={deleteGroupMut.isPending}
                        onClick={async () => {
                          const ok = await confirm({
                            title: 'Alternatif Grubu Sil',
                            message: `${detail.group.altCode} (${detail.group.canonicalName}) grubunu silmek istiyor musunuz? Bağlı ${detail.members.length} ürün ve stokları silinmez, yalnızca gruptan ayrılır.`,
                            confirmLabel: 'Grubu Sil',
                            danger: true,
                          });
                          if (ok) deleteGroupMut.mutate(detail.group.id);
                        }}
                      >
                        🗑️ Grubu Sil
                      </button>
                    </>
                  )}
                  <button type="button" className="sm" onClick={() => setSelectedId(null)}>✕</button>
                </div>
              </div>

              {/* Aşama Özet Kartları */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))', gap: 8, margin: '14px 0' }}>
                <div style={{ padding: 8, borderRadius: 6, background: '#f8fafc', border: '1px solid var(--border)' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Dış Kabul (Yolda)</div>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>{detail.totalsByStage.preAccepted}</div>
                </div>
                <div style={{ padding: 8, borderRadius: 6, background: '#fef3c7', border: '1px solid #fde68a' }}>
                  <div style={{ fontSize: 11, color: '#92400e' }}>Mal Kabul Deposu</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: '#92400e' }}>{detail.totalsByStage.staging}</div>
                </div>
                <div style={{ padding: 8, borderRadius: 6, background: '#e0f2fe', border: '1px solid #bae6fd' }}>
                  <div style={{ fontSize: 11, color: '#0369a1' }}>Kalite Kontrolde</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: '#0369a1' }}>{detail.totalsByStage.qc}</div>
                </div>
                <div style={{ padding: 8, borderRadius: 6, background: '#ede9fe', border: '1px solid #ddd6fe' }}>
                  <div style={{ fontSize: 11, color: '#5b21b6' }}>Rafa Kaldırılacak</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: '#5b21b6' }}>{detail.totalsByStage.pendingPutaway}</div>
                </div>
                <div style={{ padding: 8, borderRadius: 6, background: '#dcfce7', border: '1px solid #bbf7d0' }}>
                  <div style={{ fontSize: 11, color: '#166534' }}>Satılabilir (Rafta)</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: '#166534' }}>{detail.totalsByStage.sellable}</div>
                </div>
                <div style={{ padding: 8, borderRadius: 6, background: '#f3f4f6', border: '1px solid var(--border)' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Satıldı / Rezerve</div>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>
                    {detail.totalsByStage.sold} / {detail.totalsByStage.reserved}
                  </div>
                </div>
              </div>

              {/* Depo / Raf Kategorisi Dağılımı (V/K yok -> Raf Bazlı!) */}
              {Object.keys(detail.sellableByWarehouseCategory).length > 0 && (
                <div style={{ marginBottom: 14, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Raftaki Durum Dağılımı (KK / Raf Bazlı):</span>
                  {Object.entries(detail.sellableByWarehouseCategory).map(([cat, count]) => (
                    <span key={cat} className="badge ACTIVE">
                      {WAREHOUSE_CATEGORY_TR[cat] ?? cat}: {count}
                    </span>
                  ))}
                </div>
              )}

              {/* Kaynak × Aşama Matrisi + ERP Seri Drill-down */}
              <h3 style={{ fontSize: 14, marginBottom: 8 }}>
                Kaynak Tedarikçiler × Aşama Matrisi ({detail.members.length} Kaynak · {detail.totalsByStage.total} Toplam Cihaz)
              </h3>
              <div className="table-scroll" style={{ marginBottom: 16 }}>
                <table style={{ width: '100%', fontSize: 12 }}>
                  <thead>
                    <tr>
                      <th>Kaynak</th>
                      <th>Ürün &amp; Orijinal EAN</th>
                      <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>D.Kabul</th>
                      <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>M.Kabul</th>
                      <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>KK</th>
                      <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>Rafa</th>
                      <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>Rafta</th>
                      <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>Satıldı</th>
                      <th>İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.members.map((m) => {
                      const isExpanded = expandedMemberUnits?.variantId === m.variantId;
                      const visibleUnits = filterUnitsForStage(
                        m.units,
                        isExpanded ? expandedMemberUnits?.stageFilter : undefined,
                      );
                      return (
                        <Fragment key={m.variantId}>
                          <tr>
                            <td>
                              <strong>{m.sourceChannel ? SUPPLIER_CHANNEL_TR[m.sourceChannel] ?? m.sourceChannel : 'Diğer'}</strong>
                            </td>
                            <td style={{ wordBreak: 'break-word' }}>
                              <Link to={`/urunler/${m.productId}`} style={{ fontWeight: 600 }}>
                                {m.productName}
                              </Link>
                              <div className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                                EAN: <span className="mono">{m.primaryBarcode ?? '—'}</span> · SKU:{' '}
                                <span className="mono">{m.sku}</span>
                              </div>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setExpandedMemberUnits({ variantId: m.variantId, stageFilter: 'preAccepted' })}
                              >
                                {m.stageCounts.preAccepted}
                              </button>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setExpandedMemberUnits({ variantId: m.variantId, stageFilter: 'staging' })}
                              >
                                {m.stageCounts.staging}
                              </button>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setExpandedMemberUnits({ variantId: m.variantId, stageFilter: 'qc' })}
                              >
                                {m.stageCounts.qc}
                              </button>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setExpandedMemberUnits({ variantId: m.variantId, stageFilter: 'pendingPutaway' })}
                              >
                                {m.stageCounts.pendingPutaway}
                              </button>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setExpandedMemberUnits({ variantId: m.variantId, stageFilter: 'sellable' })}
                                style={{ fontWeight: 700, color: '#166534' }}
                              >
                                {m.stageCounts.sellable}
                              </button>
                              {m.shelfBreakdown.length > 0 && (
                                <div className="muted" style={{ fontSize: 11 }}>
                                  {m.shelfBreakdown.map((s) => `${s.locationCode}:${s.count}`).join(', ')}
                                </div>
                              )}
                            </td>
                            <td>{m.stageCounts.sold}</td>
                            <td style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="sm"
                                onClick={() =>
                                  setExpandedMemberUnits(
                                    isExpanded ? null : { variantId: m.variantId, stageFilter: 'all' },
                                  )
                                }
                              >
                                {isExpanded ? 'Gizle' : `Seriler (${m.units.length})`}
                              </button>
                              {canWrite && (
                                <button
                                  type="button"
                                  className="sm"
                                  style={{ color: 'var(--danger)' }}
                                  onClick={async () => {
                                    const ok = await confirm({
                                      title: 'Alternatif Kod Grubundan Ayır',
                                      message: `"${m.productName}" bu gruptan ayrılsın mı? Grup kodu (${detail.group.altCode}) ve geçmiş veriler korunur.`,
                                      confirmLabel: 'Gruptan Ayır',
                                      danger: true,
                                    });
                                    if (ok) {
                                      removeMemberMut.mutate(m.variantId);
                                    }
                                  }}
                                >
                                  Ayır
                                </button>
                              )}
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr key={`${m.variantId}-expanded`}>
                              <td colSpan={9} style={{ background: '#f8fafc', padding: 12 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <strong style={{ fontSize: 12.5 }}>
                                      {m.sourceChannel ? SUPPLIER_CHANNEL_TR[m.sourceChannel] : ''} Cihazları ({visibleUnits.length}):
                                    </strong>
                                    {[
                                      { k: 'all', l: `Tümü (${m.units.length})` },
                                      { k: 'staging', l: `Mal Kabul (${m.stageCounts.staging})` },
                                      { k: 'qc', l: `KK (${m.stageCounts.qc})` },
                                      { k: 'sellable', l: `Rafta (${m.stageCounts.sellable})` },
                                    ].map((f) => (
                                      <button
                                        key={f.k}
                                        type="button"
                                        className={`sm ${expandedMemberUnits?.stageFilter === f.k ? 'primary' : ''}`}
                                        onClick={() => setExpandedMemberUnits({ variantId: m.variantId, stageFilter: f.k })}
                                      >
                                        {f.l}
                                      </button>
                                    ))}
                                  </div>
                                  {visibleUnits.length > 0 && (
                                    <button
                                      type="button"
                                      className="sm primary"
                                      onClick={() =>
                                        setPrintLabels(
                                          visibleUnits.map((u) => ({
                                            unitId: u.id,
                                            erpSerial: u.erpSerial,
                                            barcodeCode: u.originalBarcodeCode ?? m.primaryBarcode ?? m.sku,
                                            altCode: detail.group.altCode,
                                            productName: m.productName,
                                            grade: u.qcGrade ?? undefined,
                                          })),
                                        )
                                      }
                                    >
                                      🏷️ Seçili Cihazlara 3 Barkodlu Etiket Bas ({visibleUnits.length})
                                    </button>
                                  )}
                                </div>

                                {visibleUnits.length === 0 ? (
                                  <div className="muted" style={{ fontSize: 12 }}>Bu aşamada cihaz bulunmuyor.</div>
                                ) : (
                                  <div className="table-scroll">
                                    <table style={{ width: '100%', fontSize: 12 }}>
                                      <thead>
                                        <tr>
                                          <th>ERP Seri No</th>
                                          <th>Orijinal EAN</th>
                                          <th>Aşama</th>
                                          <th>Depo / Raf (Durum)</th>
                                          <th>KK Derece</th>
                                          <th>Alım Partisi</th>
                                          <th>Etiket</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {visibleUnits.map((u) => (
                                          <tr key={u.id}>
                                            <td>
                                              <button
                                                type="button"
                                                className="sm"
                                                onClick={() => setScanModalCode(u.erpSerial)}
                                                title="Seviye 3 Seri Detayını Aç"
                                              >
                                                <span className="mono" style={{ fontWeight: 700 }}>{u.erpSerial}</span>
                                              </button>
                                            </td>
                                            <td className="mono" style={{ fontSize: 12 }}>{u.originalBarcodeCode ?? '—'}</td>
                                            <td>{UNIT_STATUS_TR[u.status] ?? u.status}</td>
                                            <td style={{ fontSize: 12 }}>
                                              {u.warehouseName ? (
                                                <>
                                                  <strong>{u.warehouseName}</strong> / {u.locationCode}{' '}
                                                  <span className="muted">
                                                    ({WAREHOUSE_CATEGORY_TR[u.warehouseCategory ?? ''] ?? u.warehouseCategory})
                                                  </span>
                                                </>
                                              ) : (
                                                '—'
                                              )}
                                            </td>
                                            <td>{u.qcGrade ? <span className="badge ACTIVE">{u.qcGrade}</span> : '—'}</td>
                                            <td style={{ fontSize: 12 }}>{u.purchaseBatchRef ?? '—'}</td>
                                            <td>
                                              <button
                                                type="button"
                                                className="sm"
                                                onClick={() =>
                                                  setPrintLabels([
                                                    {
                                                      unitId: u.id,
                                                      erpSerial: u.erpSerial,
                                                      barcodeCode: u.originalBarcodeCode ?? m.primaryBarcode ?? m.sku,
                                                      altCode: detail.group.altCode,
                                                      productName: m.productName,
                                                      grade: u.qcGrade ?? undefined,
                                                    },
                                                  ])
                                                }
                                              >
                                                🏷️ 3 Barkod
                                              </button>
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Pazaryeri Kanal Listeleme Haritası */}
              <div style={{ padding: 12, borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a' }}>
                <h3 style={{ fontSize: 13.5, margin: '0 0 6px', color: '#92400e' }}>
                  Pazaryeri Kanal Listeleme Haritası (Çapraz Kanal Satış &amp; Sevkiyat)
                </h3>
                <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
                  Örn: Amazon’dan gelen ürün Hepsiburada’da satılacaksa sisteme <strong>HB Listeleme EAN / SKU</strong> kodu gönderilir; ancak müşteriye giden sevkiyat/etikette Amazon’dan gelen fiziksel cihazın gerçek <strong>Orijinal EAN Barkodu</strong> ve <strong>ERP Seri No</strong> yazar.
                </p>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                  {detail.channelMappings.map((cm) => (
                    <div key={cm.id} style={{ background: '#fff', padding: '6px 10px', borderRadius: 6, border: '1px solid #fcd34d' }}>
                      <div style={{ fontWeight: 700, fontSize: 12 }}>{SUPPLIER_CHANNEL_TR[cm.channel] ?? cm.channel}</div>
                      <div style={{ fontSize: 11.5 }}>
                        Listeleme EAN: <span className="mono">{cm.listingBarcode ?? '—'}</span> · SKU:{' '}
                        <span className="mono">{cm.listingSku ?? '—'}</span>
                      </div>
                    </div>
                  ))}
                  {detail.channelMappings.length === 0 && (
                    <span className="muted" style={{ fontSize: 12 }}>Henüz kanal eşleşmesi yok. Aşağıdan ekleyebilirsiniz.</span>
                  )}
                </div>

                {canWrite && (
                  <form onSubmit={(e) => channelMut.mutate(e)} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <select
                      value={channelForm.channel}
                      onChange={(e) => setChannelForm({ ...channelForm, channel: e.target.value })}
                    >
                      {Object.entries(SUPPLIER_CHANNEL_TR).map(([k, v]) => (
                        <option key={k} value={k}>{v}</option>
                      ))}
                    </select>
                    <input
                      value={channelForm.listingBarcode}
                      onChange={(e) => setChannelForm({ ...channelForm, listingBarcode: e.target.value })}
                      placeholder="Kanal Listeleme EAN (örn. HB EAN)"
                      style={{ width: 200 }}
                    />
                    <input
                      value={channelForm.listingSku}
                      onChange={(e) => setChannelForm({ ...channelForm, listingSku: e.target.value })}
                      placeholder="Kanal SKU (örn. HBCV...)"
                      style={{ width: 170 }}
                    />
                    <button type="submit" className="sm primary" disabled={channelMut.isPending}>
                      {channelMut.isPending ? 'Kaydediliyor…' : 'Kanal Eşleşmesini Kaydet'}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'suggestions' && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Farklı Tedarikçi / Barkodlardan Tespit Edilen Olası Aynı Ürünler</h3>
          <p className="muted" style={{ fontSize: 12.5 }}>
            Aynı marka ve benzer ürün adına sahip ancak farklı barkod/tedarikçiden gelmiş ürünleri tek tıkla <strong>TCH-ALT</strong> çatısı altında birleştirebilirsiniz.
          </p>
          {suggestionsQ.isLoading && <div className="muted">Analiz ediliyor…</div>}
          {!suggestionsQ.isLoading && (suggestionsQ.data?.length ?? 0) === 0 && (
            <div className="muted">Şu an birleştirilmesi önerilen ek ürün çifti bulunmuyor.</div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {(suggestionsQ.data ?? []).map((s, idx) => (
              <div
                key={`${s.left.variantId}-${s.right.variantId}-${idx}`}
                style={{
                  padding: 12,
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ flex: 1 }}>
                  <div style={{ marginBottom: 6 }}>
                    <span className="badge ACTIVE">{s.reason}</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>{s.left.productName}</div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {s.left.sourceChannel ? SUPPLIER_CHANNEL_TR[s.left.sourceChannel] : 'Kaynak Belirtilmemiş'} · SKU:{' '}
                        <span className="mono">{s.left.sku}</span> · Barkod:{' '}
                        <span className="mono">{s.left.primaryBarcode}</span>
                        {s.left.altCode && <> · Çatı: <strong>{s.left.altCode}</strong></>}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontWeight: 600 }}>{s.right.productName}</div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {s.right.sourceChannel ? SUPPLIER_CHANNEL_TR[s.right.sourceChannel] : 'Kaynak Belirtilmemiş'} · SKU:{' '}
                        <span className="mono">{s.right.sku}</span> · Barkod:{' '}
                        <span className="mono">{s.right.primaryBarcode}</span>
                        {s.right.altCode && <> · Çatı: <strong>{s.right.altCode}</strong></>}
                      </div>
                    </div>
                  </div>
                </div>
                {canWrite && (
                  <button
                    type="button"
                    className="primary sm"
                    disabled={quickPairMut.isPending}
                    onClick={() => quickPairMut.mutate(s)}
                  >
                    {s.left.altCode || s.right.altCode
                      ? `🔗 ${s.left.altCode || s.right.altCode} Grubuna Ekle`
                      : '🔗 TCH-ALT Çatısı Kur'}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Modal: Yeni Alternatif Kod Grubu */}
      {showCreateModal && (
        <div className="modal-backdrop" onClick={() => setShowCreateModal(false)}>
          <div className="modal" style={{ width: 'min(700px, 95vw)', maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h2>+ Yeni Alternatif Kod Grubu (TCH-ALT)</h2>
            <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
              Aynı fiziksel ürün olup farklı tedarikçi/EAN ile gelen ürün kartlarını seçin. Sistem otomatik olarak kalıcı <strong>TCH-ALT-XXX</strong> kodu üretecektir.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <label>Ortak Grup Adı (boş bırakılırsa ilk seçili ürünün adı kullanılır)</label>
                <input value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="Örn. Logitech M185 Kablosuz Mouse Siyah" />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label>Stok Çıkış Stratejisi</label>
                  <select value={createStrategy} onChange={(e) => setCreateStrategy(e.target.value as 'FIFO' | 'PRIORITY_THEN_FIFO')}>
                    <option value="FIFO">FIFO (Depoya En Eski Giren Önce Çıkar)</option>
                    <option value="PRIORITY_THEN_FIFO">Önce Kaynak Önceliği Sonra FIFO</option>
                  </select>
                </div>
                <div>
                  <label>Not (Opsiyonel)</label>
                  <input value={createNote} onChange={(e) => setCreateNote(e.target.value)} placeholder="Katalog notu…" />
                </div>
              </div>
              <div>
                <label>Bağlanacak Ürünleri Ara ve Seç (Seçili: {selectedVariantIds.length})</label>
                <input value={productSearch} onChange={(e) => setProductSearch(e.target.value)} placeholder="Ürün adı, marka, barkod veya SKU ara…" />
                <div style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6, marginTop: 6 }}>
                  {(pickerQ.data?.items ?? []).flatMap((p) =>
                    p.variants.map((v) => {
                      const checked = selectedVariantIds.includes(v.id);
                      const inGroup = v.equivalenceGroup?.status === 'ACTIVE' ? v.equivalenceGroup.altCode : null;
                      return (
                        <label
                          key={v.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '8px 10px',
                            borderBottom: '1px solid var(--border)',
                            cursor: inGroup ? 'not-allowed' : 'pointer',
                            opacity: inGroup ? 0.55 : 1,
                          }}
                        >
                          <input
                            type="checkbox"
                            disabled={Boolean(inGroup)}
                            checked={checked}
                            onChange={(e) =>
                              setSelectedVariantIds((prev) =>
                                e.target.checked ? [...prev, v.id] : prev.filter((id) => id !== v.id),
                              )
                            }
                          />
                          <div style={{ flex: 1 }}>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                            <div className="muted" style={{ fontSize: 11.5 }}>
                              {v.sourceChannel ? `${SUPPLIER_CHANNEL_TR[v.sourceChannel]} · ` : ''}
                              SKU: <span className="mono">{v.sku}</span> · Barkod: <span className="mono">{v.barcodes[0]?.code ?? v.sku}</span> · Stok: {v.stock?.physical ?? 0}
                              {inGroup && <> · <strong>Zaten {inGroup} grubunda</strong></>}
                            </div>
                          </div>
                        </label>
                      );
                    }),
                  )}
                </div>
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setShowCreateModal(false)}>İptal</button>
              <button
                type="button"
                className="primary"
                disabled={selectedVariantIds.length === 0 || createMut.isPending}
                onClick={() => createMut.mutate()}
              >
                {createMut.isPending ? 'Oluşturuluyor…' : `Grubu Oluştur (${selectedVariantIds.length} Ürün)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Mevcut Gruba Ürün Ekle */}
      {showAddMemberModal && detail && (
        <div className="modal-backdrop" onClick={() => setShowAddMemberModal(false)}>
          <div className="modal" style={{ width: 'min(620px, 95vw)', maxHeight: '85vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h2>{detail.group.altCode} Grubuna Ürün Ekle</h2>
            <input value={addSearch} onChange={(e) => setAddSearch(e.target.value)} placeholder="Eklenecek ürünü arayın…" />
            <div style={{ maxHeight: 300, overflowY: 'auto', marginTop: 8, border: '1px solid var(--border)', borderRadius: 6 }}>
              {(pickerQ.data?.items ?? []).flatMap((p) =>
                p.variants.map((v) => {
                  const inGroup = v.equivalenceGroup?.status === 'ACTIVE' ? v.equivalenceGroup.altCode : null;
                  return (
                    <div
                      key={v.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '8px 10px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {v.sourceChannel ? `${SUPPLIER_CHANNEL_TR[v.sourceChannel]} · ` : ''}
                          {v.barcodes[0]?.code ?? v.sku}
                          {inGroup && ` · (${inGroup})`}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="sm primary"
                        disabled={Boolean(inGroup) || addMemberMut.isPending}
                        onClick={() => addMemberMut.mutate(v.id)}
                      >
                        {inGroup ? 'Grupta' : 'Ekle'}
                      </button>
                    </div>
                  );
                }),
              )}
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setShowAddMemberModal(false)}>Kapat</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Grupları Birleştir */}
      {showMergeModal && detail && (
        <div className="modal-backdrop" onClick={() => setShowMergeModal(false)}>
          <div className="modal" style={{ width: 'min(480px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
            <h2>{detail.group.altCode} İçine Başka Grup Birleştir</h2>
            <p className="muted" style={{ fontSize: 12.5 }}>
              Seçeceğiniz grubun tüm ürünleri ve kanal eşleşmeleri <strong>{detail.group.altCode}</strong> altına taşınacak; eski grup kodu alias olarak korunacaktır (etiket okutmada bu gruba yönlenir).
            </p>
            <select value={mergeSourceId} onChange={(e) => setMergeSourceId(e.target.value)} style={{ width: '100%' }}>
              <option value="">Birleştirilecek grubu seçin…</option>
              {(groupsQ.data ?? [])
                .filter((g) => g.id !== detail.group.id)
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.altCode} — {g.canonicalName} ({g.memberCount} kaynak)
                  </option>
                ))}
            </select>
            <div className="modal-actions">
              <button type="button" onClick={() => setShowMergeModal(false)}>İptal</button>
              <button type="button" className="primary" disabled={!mergeSourceId || mergeMut.isPending} onClick={() => mergeMut.mutate()}>
                Birleştir
              </button>
            </div>
          </div>
        </div>
      )}

      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
      {showMarketplaceModal && detail && (
        <SendToMarketplaceModal
          equivalenceGroup={{
            id: detail.group.id,
            altCode: detail.group.altCode,
            canonicalName: detail.group.canonicalName,
            primaryBarcode: detail.members.find((m) => m.primaryBarcode)?.primaryBarcode ?? null,
            unifiedSalePrice: detail.group.unifiedSalePrice,
          }}
          onClose={() => setShowMarketplaceModal(false)}
        />
      )}
      {scanModalCode !== null && (
        <UniversalScanModal initialCode={scanModalCode} onClose={() => setScanModalCode(null)} />
      )}
    </>
  );
}
