import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, tokens } from '../api';
import { CatalogTransferModal } from './CatalogTransferModal';
import { EditableGeneralCatalogItem, GeneralProductEditDrawer } from './GeneralProductEditDrawer';
import { ListingEditDrawer } from './ListingEditDrawer';
import { ChannelEmblem, getChannelMeta } from './MarketplaceEmblems';
import { SendToMarketplaceModal } from './SendToMarketplaceModal';

export interface CatalogAccountItem {
  id: string;
  channel: string;
  storeName: string;
  isActive: boolean;
  isKillSwitchOn?: boolean;
}

interface GeneralCatalogItem {
  id: string;
  variantId: string;
  productId?: string | null;
  isUrgentClearance?: boolean;
  shortId: string;
  productName: string;
  sku: string;
  barcode: string | null;
  imageUrl: string | null;
  images?: string[];
  description?: string;
  sellableQty: number;
  physicalQty?: number;
  dummyStockBalance?: number;
  listPrice: number;
  salePrice: number;
  activeChannels: Array<{
    listingId: string;
    accountId: string;
    channel: string;
    storeName: string;
    listingStatus: string;
    isEnabled: boolean;
    externalProductId?: string | null;
  }>;
  connectedChannelCount: number;
}

interface PlatformCatalogItem {
  id: string;
  listingId: string;
  variantId: string | null;
  productId?: string | null;
  isUrgentClearance?: boolean;
  shortId: string;
  productName: string;
  sku: string;
  barcode: string | null;
  externalProductId: string | null;
  imageUrl: string | null;
  sellableQty: number;
  poolQty: number;
  dummyStockBalance?: number;
  listPrice: number;
  salePrice: number;
  listingStatus: string;
  isEnabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  isClosed: boolean;
  isLinked: boolean;
}

interface CatalogResponse {
  view: string;
  account: CatalogAccountItem | null;
  kpis: {
    totalCatalog: number;
    linkedCount: number;
    unlinkedCount: number;
    closedOutOfStockCount: number;
  };
  items: Array<GeneralCatalogItem | PlatformCatalogItem>;
  total: number;
}

interface LiveEvent {
  id: string;
  type: 'ORDER_CREATED' | 'ORDER_CANCELLED' | 'RETURN_CREATED' | 'AUTO_CLOSED_OUT_OF_STOCK' | 'LISTING_PUBLISHED' | 'LISTING_SYNCED';
  channel: string;
  accountId: string;
  storeName?: string;
  title: string;
  message: string;
  listingId?: string;
  orderId?: string;
  returnId?: string;
  createdAt: string;
}

const PIXA_NAVY = '#2c3856';

function PixaSparkline({ variant }: { variant: 'green' | 'purple' }) {
  const stroke = variant === 'green' ? '#10b981' : '#6366f1';
  const fill = variant === 'green' ? 'rgba(16, 185, 129, 0.12)' : 'rgba(99, 102, 241, 0.12)';
  return (
    <svg width="96" height="44" viewBox="0 0 96 44" fill="none" style={{ flexShrink: 0 }}>
      {variant === 'green' ? (
        <>
          <path d="M2 38 L52 38 L66 12 L94 12 L94 42 L2 42 Z" fill={fill} />
          <path d="M2 38 L52 38 L66 12 L94 12" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <path d="M2 34 L62 34 L74 34 L94 34 L94 42 L2 42 Z" fill={fill} />
          <path d="M2 34 L94 34" stroke={stroke} strokeWidth="2" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

const navyBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 7,
  padding: '8px 14px',
  borderRadius: 8,
  background: PIXA_NAVY,
  color: '#ffffff',
  border: `1px solid ${PIXA_NAVY}`,
  fontWeight: 600,
  fontSize: 13,
  cursor: 'pointer',
  boxShadow: '0 1px 2px rgba(16, 24, 40, 0.08)',
};

const outlineBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 7,
  padding: '8px 13px',
  borderRadius: 8,
  background: '#ffffff',
  color: '#344054',
  border: '1px solid #d0d5dd',
  fontWeight: 600,
  fontSize: 13,
  cursor: 'pointer',
  boxShadow: '0 1px 2px rgba(16, 24, 40, 0.05)',
};

export function MarketplaceCatalogView({
  accounts,
  canManage,
  canApproveDGrade = false,
  onNavigateTab,
  onNotice,
  onError,
}: {
  accounts: CatalogAccountItem[];
  canManage: boolean;
  canApproveDGrade?: boolean;
  onNavigateTab?: (tab: 'overview' | 'products' | 'orders' | 'returns' | 'settings') => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const [view, setView] = useState<string>('general');
  const [platformMenuOpen, setPlatformMenuOpen] = useState(false);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [bulkMenuOpen, setBulkMenuOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'linked' | 'unlinked' | 'closed'>('all');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [transferOpen, setTransferOpen] = useState(false);
  const [bulkQuickOpen, setBulkQuickOpen] = useState(false);
  const [bulkQuickAccountId, setBulkQuickAccountId] = useState('');
  const [bulkQuickZeroStock, setBulkQuickZeroStock] = useState(false);
  const [bulkQuickBusy, setBulkQuickBusy] = useState(false);
  const [bulkQuickResult, setBulkQuickResult] = useState<{
    total: number;
    succeededCount: number;
    needsAttentionCount: number;
    succeeded: Array<{ variantId: string; productName: string; sku: string; status?: string }>;
    needsAttention: Array<{ variantId: string; productName: string; sku: string; reasons: string[] }>;
  } | null>(null);
  const [singleFixItem, setSingleFixItem] = useState<GeneralCatalogItem | null>(null);
  const [drawerListingId, setDrawerListingId] = useState<string | null>(null);
  const [editingGeneralItem, setEditingGeneralItem] = useState<EditableGeneralCatalogItem | null>(null);
  const [priceDrafts, setPriceDrafts] = useState<Record<string, { listPrice?: string; salePrice?: string }>>({});
  const [savedPriceIds, setSavedPriceIds] = useState<Record<string, boolean>>({});
  const [bulkBusy, setBulkBusy] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);

  const isGeneral = view === 'general';

  const catalogQ = useQuery({
    queryKey: ['mp-pixa-catalog', view, statusFilter, search],
    queryFn: () =>
      api<CatalogResponse>(
        `/marketplace/catalog?view=${encodeURIComponent(view)}&status=${encodeURIComponent(statusFilter)}&search=${encodeURIComponent(search)}`,
      ),
    refetchInterval: sseConnected ? 30_000 : 10_000,
  });

  useEffect(() => {
    void api<LiveEvent[]>('/marketplace/events/recent?limit=12')
      .then((rows) => {
        if (Array.isArray(rows)) setLiveEvents(rows);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let active = true;

    const connect = async () => {
      try {
        const res = await fetch('/api/marketplace/events/stream', {
          headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          setSseConnected(false);
          if (active) timer = setTimeout(connect, 8000);
          return;
        }
        setSseConnected(true);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
            if (!dataLine) continue;
            try {
              const parsed = JSON.parse(dataLine.slice(5).trim()) as LiveEvent & { ts?: string };
              if (!parsed?.id || !parsed?.type) continue;
              setLiveEvents((prev) => [parsed, ...prev.filter((p) => p.id !== parsed.id)].slice(0, 15));
              qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
              qc.invalidateQueries({ queryKey: ['mp-dashboard'] });
            } catch {
              // ignore heartbeat
            }
          }
        }
      } catch {
        setSseConnected(false);
        if (active && !controller.signal.aborted) {
          timer = setTimeout(connect, 8000);
        }
      }
    };

    void connect();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      controller.abort();
    };
  }, [qc]);

  const items = catalogQ.data?.items ?? [];
  const kpis = catalogQ.data?.kpis ?? { totalCatalog: 0, linkedCount: 0, unlinkedCount: 0, closedOutOfStockCount: 0 };
  const allSelected = items.length > 0 && items.every((it) => selectedIds.includes(it.id));

  const switchView = (nextView: string) => {
    setView(nextView);
    setStatusFilter('all');
    setSelectedIds([]);
    setPlatformMenuOpen(false);
    setStatusMenuOpen(false);
    setBulkMenuOpen(false);
  };

  const commitInlinePrice = async (
    itemId: string,
    payload: { variantId?: string; listingId?: string; listPrice: number; salePrice: number },
  ) => {
    if (!canManage) return;
    try {
      await api('/marketplace/catalog/inline-price', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setSavedPriceIds((p) => ({ ...p, [itemId]: true }));
      setTimeout(() => setSavedPriceIds((p) => ({ ...p, [itemId]: false })), 1800);
      qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Fiyat güncellenemedi');
    }
  };

  const handleBulkPublish = async () => {
    if (selectedIds.length === 0) return;
    setBulkMenuOpen(false);
    setBulkBusy(true);
    try {
      const res = await api<{ succeeded: string[]; failed: Array<{ error: string }> }>('/marketplace/catalog/bulk-publish', {
        method: 'POST',
        body: JSON.stringify({ listingIds: selectedIds, softLaunchZeroStock: false }),
      });
      if (res.succeeded.length > 0) {
        onNotice(`🚀 ${res.succeeded.length} ürün pazaryerinde satışa açıldı.`);
      }
      if (res.failed.length > 0) {
        onError(`${res.failed.length} ürün açılamadı: ${res.failed[0].error}`);
      }
      setSelectedIds([]);
      qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Toplu yayın başarısız');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkPause = async () => {
    if (selectedIds.length === 0) return;
    setBulkMenuOpen(false);
    setBulkBusy(true);
    try {
      const res = await api<{ pausedCount: number }>('/marketplace/catalog/bulk-pause', {
        method: 'POST',
        body: JSON.stringify({ listingIds: selectedIds }),
      });
      onNotice(`⏸ ${res.pausedCount} ürün satışa kapatıldı ve stok 0 gönderildi.`);
      setSelectedIds([]);
      qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Toplu kapatma başarısız');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkSyncNow = async () => {
    if (selectedIds.length === 0) return;
    setBulkMenuOpen(false);
    setBulkBusy(true);
    try {
      let ok = 0;
      for (const id of selectedIds) {
        try {
          await api(`/marketplace/listings/${id}/sync-now`, {
            method: 'POST',
            body: JSON.stringify({ syncStock: true, syncPrice: true, syncContent: false }),
          });
          ok += 1;
        } catch {
          // continue others
        }
      }
      onNotice(`🔄 ${ok} ürün için stok ve fiyat pazaryerinde güncellendi.`);
      qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
    } finally {
      setBulkBusy(false);
    }
  };

  const selectedAccount = accounts.find((a) => a.id === view);
  const statusLabel =
    statusFilter === 'linked'
      ? 'Bağlı Ürünler'
      : statusFilter === 'unlinked'
        ? 'Bağlı Değil'
        : statusFilter === 'closed'
          ? 'Satışa Kapatıldı'
          : 'Tümü';

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {/* Live Tracking Strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '8px 14px',
          borderRadius: 10,
          background: '#ffffff',
          border: '1px solid #eaecf0',
          boxShadow: '0 1px 2px rgba(16, 24, 40, 0.04)',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: sseConnected ? '#12b76a' : '#f79009',
              boxShadow: sseConnected ? '0 0 0 3px rgba(18, 183, 106, 0.18)' : 'none',
            }}
          />
          <strong style={{ fontSize: 12.5, color: '#101828' }}>
            {sseConnected ? 'Canlı Takip Aktif' : 'Canlı Yenileme (10 sn)'}
          </strong>
          {liveEvents[0] ? (
            <span
              onClick={() => {
                if (liveEvents[0].orderId) onNavigateTab?.('orders');
                else if (liveEvents[0].returnId) onNavigateTab?.('returns');
              }}
              style={{
                fontSize: 12,
                color: '#344054',
                background: '#f9fafb',
                border: '1px solid #e4e7ec',
                borderRadius: 999,
                padding: '3px 10px',
                cursor: 'pointer',
              }}
            >
              <strong>{liveEvents[0].title}:</strong> {liveEvents[0].message}
            </span>
          ) : (
            <span style={{ fontSize: 12, color: '#667085' }}>
              Satış, iade ve stok 0 otomatik kapatma olayları burada anlık görünür.
            </span>
          )}
        </div>
        {liveEvents.length > 0 && (
          <span style={{ fontSize: 11.5, color: '#667085' }}>Son {liveEvents.length} canlı olay</span>
        )}
      </div>

      {/* Pixa Title */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#101828', letterSpacing: '-0.02em' }}>
          Ürünler ({(catalogQ.data?.total ?? 0).toLocaleString('tr-TR')})
        </h2>
      </div>

      {/* Pixa 4 KPI Cards (only when platform account selected) */}
      {!isGeneral && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 14 }}>
          {[
            { key: 'all' as const, label: 'Tüm Katalog', val: kpis.totalCatalog, spark: 'green' as const, badgeText: 'Stokta hazır' },
            { key: 'linked' as const, label: 'Bağlı Ürünler', val: kpis.linkedCount, spark: 'green' as const, badgeText: 'Satışta' },
            { key: 'unlinked' as const, label: 'Bağlı Değil', val: kpis.unlinkedCount, spark: 'green' as const, badgeText: 'Taslak' },
            { key: 'closed' as const, label: 'Satışa Kapatıldı', val: kpis.closedOutOfStockCount, spark: 'purple' as const, badgeText: 'Stok 0' },
          ].map((card) => {
            const active = statusFilter === card.key;
            return (
              <button
                key={card.key}
                type="button"
                onClick={() => {
                  setStatusFilter(card.key);
                  setSelectedIds([]);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'flex-end',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '14px 16px',
                  borderRadius: 12,
                  background: '#ffffff',
                  border: `1.5px solid ${active ? PIXA_NAVY : '#eaecf0'}`,
                  boxShadow: active ? '0 4px 12px rgba(44, 56, 86, 0.08)' : '0 1px 2px rgba(16, 24, 40, 0.04)',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <div>
                  <div style={{ fontSize: 12.5, color: '#475467', fontWeight: 500, marginBottom: 8 }}>{card.label}</div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                    <span style={{ fontSize: 22, fontWeight: 700, color: '#101828', lineHeight: 1 }}>
                      {card.val.toLocaleString('tr-TR')}
                    </span>
                    <span style={{ fontSize: 11, fontWeight: 600, color: card.key === 'closed' ? '#6366f1' : '#10b981' }}>
                      {card.badgeText}
                    </span>
                  </div>
                </div>
                <PixaSparkline variant={card.spark} />
              </button>
            );
          })}
        </div>
      )}

      {/* Pixa Two-Row Controls Toolbar */}
      <div style={{ display: 'grid', gap: 10 }}>
        {/* Row 1: Platform selector + status selector + right outline action */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {/* Platform Dropdown */}
            <div style={{ position: 'relative' }}>
              <button
                type="button"
                onClick={() => {
                  setPlatformMenuOpen((v) => !v);
                  setStatusMenuOpen(false);
                }}
                style={{
                  ...outlineBtnStyle,
                  minWidth: 210,
                  justifyContent: 'space-between',
                  padding: '9px 14px',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  {selectedAccount ? (
                    <>
                      <ChannelEmblem channel={selectedAccount.channel} isEnabled size="xs" />
                      <span>{getChannelMeta(selectedAccount.channel).label}</span>
                    </>
                  ) : (
                    <span>Genel Ürün Listesi</span>
                  )}
                </span>
                <span style={{ fontSize: 11, color: '#667085' }}>▾</span>
              </button>

              {platformMenuOpen && (
                <div
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 6px)',
                    left: 0,
                    minWidth: 240,
                    background: '#ffffff',
                    border: '1px solid #eaecf0',
                    borderRadius: 12,
                    boxShadow: '0 12px 32px rgba(16, 24, 40, 0.14)',
                    padding: 6,
                    zIndex: 60,
                    display: 'grid',
                    gap: 2,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => switchView('general')}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '9px 12px',
                      borderRadius: 8,
                      border: 'none',
                      background: isGeneral ? '#f2f4f7' : 'transparent',
                      fontWeight: isGeneral ? 700 : 500,
                      fontSize: 13,
                      color: '#101828',
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <span>Genel Ürün Listesi</span>
                  </button>
                  {accounts.map((acc) => {
                    const meta = getChannelMeta(acc.channel);
                    const active = view === acc.id;
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => switchView(acc.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '8px 10px',
                          borderRadius: 8,
                          border: 'none',
                          background: active ? '#f2f4f7' : 'transparent',
                          fontWeight: active ? 700 : 500,
                          fontSize: 13,
                          color: '#101828',
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <ChannelEmblem channel={acc.channel} isEnabled size="xs" />
                          <span>{meta.label}</span>
                        </span>
                        <span style={{ fontSize: 11, color: '#667085' }}>{acc.storeName}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Pixa Platform Status Dropdown */}
            {!isGeneral && (
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  onClick={() => {
                    setStatusMenuOpen((v) => !v);
                    setPlatformMenuOpen(false);
                  }}
                  style={{ ...outlineBtnStyle, minWidth: 165, justifyContent: 'space-between', padding: '9px 14px' }}
                >
                  <span>⊞ {statusLabel}</span>
                  <span style={{ fontSize: 11, color: '#667085' }}>▾</span>
                </button>
                {statusMenuOpen && (
                  <div
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 6px)',
                      left: 0,
                      minWidth: 190,
                      background: '#ffffff',
                      border: '1px solid #eaecf0',
                      borderRadius: 10,
                      boxShadow: '0 12px 28px rgba(16, 24, 40, 0.14)',
                      padding: 6,
                      zIndex: 60,
                      display: 'grid',
                      gap: 2,
                    }}
                  >
                    {[
                      { key: 'all' as const, label: 'Tümü (Stokta Hazır)' },
                      { key: 'linked' as const, label: 'Bağlı Ürünler' },
                      { key: 'unlinked' as const, label: 'Bağlı Değil (Taslak)' },
                      { key: 'closed' as const, label: 'Satışa Kapatıldı' },
                    ].map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          setStatusFilter(opt.key);
                          setStatusMenuOpen(false);
                        }}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 7,
                          border: 'none',
                          background: statusFilter === opt.key ? '#f2f4f7' : 'transparent',
                          fontWeight: statusFilter === opt.key ? 700 : 500,
                          fontSize: 12.5,
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button type="button" style={outlineBtnStyle} onClick={() => catalogQ.refetch()}>
              ☁️ Yenile
            </button>
          </div>
        </div>

        {/* Row 2: Navy Filtrele + Kataloğa Aktar / Toplu İşlemler + Inline Search */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={navyBtnStyle} onClick={() => setFilterOpen((v) => !v)}>
            <span>▽</span>
            <span>Filtrele</span>
            <span style={{ fontSize: 10 }}>▾</span>
          </button>

          {canManage && isGeneral && (
            <>
              <button
                type="button"
                className="primary"
                style={{
                  opacity: selectedIds.length === 0 ? 0.55 : 1,
                  cursor: selectedIds.length === 0 ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
                disabled={selectedIds.length === 0}
                onClick={() => {
                  const active = accounts.filter((a) => a.isActive);
                  setBulkQuickAccountId((prev) => prev || active[0]?.id || '');
                  setBulkQuickResult(null);
                  setBulkQuickOpen(true);
                }}
              >
                <span>⚡</span>
                <span>Toplu Satışa Aç{selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}</span>
              </button>
              <button
                type="button"
                style={{
                  ...navyBtnStyle,
                  opacity: selectedIds.length === 0 ? 0.55 : 1,
                  cursor: selectedIds.length === 0 ? 'not-allowed' : 'pointer',
                }}
                disabled={selectedIds.length === 0}
                onClick={() => setTransferOpen(true)}
              >
                <span>→</span>
                <span>Kataloğa Aktar{selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}</span>
              </button>
            </>
          )}

          {canManage && !isGeneral && (
            <div style={{ position: 'relative' }}>
              <button
                type="button"
                style={outlineBtnStyle}
                disabled={bulkBusy}
                onClick={() => setBulkMenuOpen((v) => !v)}
              >
                <span>☰ Toplu İşlemler {selectedIds.length > 0 ? `(${selectedIds.length})` : ''}</span>
                <span style={{ fontSize: 10 }}>▾</span>
              </button>
              {bulkMenuOpen && (
                <div
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 6px)',
                    left: 0,
                    minWidth: 230,
                    background: '#ffffff',
                    border: '1px solid #eaecf0',
                    borderRadius: 10,
                    boxShadow: '0 12px 28px rgba(16, 24, 40, 0.14)',
                    padding: 6,
                    zIndex: 60,
                    display: 'grid',
                    gap: 3,
                  }}
                >
                  <button
                    type="button"
                    disabled={selectedIds.length === 0}
                    onClick={handleBulkPublish}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 7,
                      border: 'none',
                      background: 'transparent',
                      textAlign: 'left',
                      fontSize: 12.5,
                      fontWeight: 600,
                      cursor: selectedIds.length === 0 ? 'not-allowed' : 'pointer',
                    }}
                  >
                    🚀 Seçilenleri Satışa Aç
                  </button>
                  <button
                    type="button"
                    disabled={selectedIds.length === 0}
                    onClick={handleBulkSyncNow}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 7,
                      border: 'none',
                      background: 'transparent',
                      textAlign: 'left',
                      fontSize: 12.5,
                      fontWeight: 600,
                      cursor: selectedIds.length === 0 ? 'not-allowed' : 'pointer',
                    }}
                  >
                    🔄 Stok &amp; Fiyat Şimdi Güncelle
                  </button>
                  <button
                    type="button"
                    disabled={selectedIds.length === 0}
                    onClick={handleBulkPause}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 7,
                      border: 'none',
                      background: 'transparent',
                      textAlign: 'left',
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: '#b42318',
                      cursor: selectedIds.length === 0 ? 'not-allowed' : 'pointer',
                    }}
                  >
                    ⏸ Seçilenleri Satışa Kapat
                  </button>
                </div>
              )}
            </div>
          )}

          {(filterOpen || search) && (
            <input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Ürün adı, SKU, barkod veya entegrasyon kodu ile filtrele…"
              style={{
                width: 320,
                maxWidth: '100%',
                padding: '7px 12px',
                borderRadius: 8,
                border: '1px solid #d0d5dd',
                background: '#ffffff',
                fontSize: 13,
              }}
            />
          )}

          {!isGeneral && (
            <span style={{ fontSize: 12, color: '#667085', marginLeft: 'auto' }}>
              Satıra tıklayarak pazaryerine gidecek bilgileri düzenleyebilirsiniz
            </span>
          )}
        </div>
      </div>

      {/* Pixa-Style Clean White Catalog Table */}
      <div
        style={{
          background: '#ffffff',
          borderRadius: 12,
          border: '1px solid #eaecf0',
          boxShadow: '0 1px 3px rgba(16, 24, 40, 0.05)',
          overflow: 'hidden',
        }}
      >
        <div style={{ maxHeight: 640, overflowY: 'auto', overflowX: 'hidden' }}>
          <table style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: '#f9fafb', borderBottom: '1px solid #eaecf0' }}>
                <th style={{ width: 34, padding: '12px 6px', textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={(e) => setSelectedIds(e.target.checked ? items.map((i) => i.id) : [])}
                  />
                </th>
                <th style={{ width: 64, padding: '12px 6px', fontSize: 12, fontWeight: 600, color: '#475467', textAlign: 'left', whiteSpace: 'nowrap' }}>
                  ↕ Id
                </th>
                <th style={{ padding: '12px 8px', fontSize: 12, fontWeight: 600, color: '#475467', textAlign: 'left' }}>
                  ↕ Ürün Adı
                </th>
                <th style={{ width: 112, padding: '12px 6px', fontSize: 12, fontWeight: 600, color: '#475467', textAlign: 'left', whiteSpace: 'nowrap' }}>
                  ↕ Sku
                </th>
                <th style={{ width: 68, padding: '12px 6px', fontSize: 12, fontWeight: 600, color: '#475467', textAlign: 'center', whiteSpace: 'nowrap' }}>
                  ↕ Stok
                </th>
                <th style={{ width: 100, padding: '12px 6px', fontSize: 12, fontWeight: 600, color: '#475467', textAlign: 'center', whiteSpace: 'nowrap' }}>
                  ↕ Liste
                </th>
                <th style={{ width: 100, padding: '12px 6px', fontSize: 12, fontWeight: 600, color: '#475467', textAlign: 'center', whiteSpace: 'nowrap' }}>
                  ↕ Satış
                </th>
                <th style={{ width: 146, padding: '12px 10px', fontSize: 12, fontWeight: 600, color: '#475467', textAlign: 'left', whiteSpace: 'nowrap' }}>
                  {isGeneral ? 'Katalog Durumu' : 'Entegrasyon'}
                </th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: 36, color: '#667085', fontSize: 13 }}>
                    {catalogQ.isLoading
                      ? 'Katalog yükleniyor…'
                      : !isGeneral && statusFilter !== 'closed'
                        ? 'Bu platform kataloğunda şu an stokta hazır ürün bulunmuyor. Genel Ürün Listesi’nden aktarabilirsiniz.'
                        : 'Gösterilecek ürün bulunamadı.'}
                  </td>
                </tr>
              ) : (
                items.map((item) => {
                  const checked = selectedIds.includes(item.id);
                  const draft = priceDrafts[item.id] ?? {};
                  const curList = draft.listPrice ?? (item.listPrice ? Number(item.listPrice).toFixed(2) : '');
                  const curSale = draft.salePrice ?? (item.salePrice ? Number(item.salePrice).toFixed(2) : '');
                  const isSaved = Boolean(savedPriceIds[item.id]);

                  const toggleSelect = () =>
                    setSelectedIds((prev) =>
                      prev.includes(item.id) ? prev.filter((x) => x !== item.id) : [...prev, item.id],
                    );

                  const gItem = isGeneral ? (item as GeneralCatalogItem) : null;
                  const pItem = !isGeneral ? (item as PlatformCatalogItem) : null;

                  return (
                    <tr
                      key={item.id}
                      onClick={() => {
                        if (pItem) setDrawerListingId(pItem.listingId);
                        else if (gItem) setEditingGeneralItem(gItem);
                      }}
                      style={{
                        borderBottom: '1px solid #f2f4f7',
                        background: checked ? '#f8faff' : '#ffffff',
                        cursor: 'pointer',
                        transition: 'background 0.12s ease',
                      }}
                    >
                      <td onClick={(e) => e.stopPropagation()} style={{ padding: '12px 6px', textAlign: 'center' }}>
                        <input type="checkbox" checked={checked} onChange={toggleSelect} />
                      </td>
                      <td className="mono" style={{ padding: '12px 6px', fontSize: 12, color: '#344054', whiteSpace: 'nowrap' }}>
                        {item.shortId}
                      </td>
                      <td style={{ padding: '12px 8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          {item.imageUrl ? (
                            <img
                              src={item.imageUrl}
                              alt=""
                              style={{
                                width: 44,
                                height: 44,
                                borderRadius: 8,
                                objectFit: 'contain',
                                border: '1px solid #f2f4f7',
                                background: '#ffffff',
                                flexShrink: 0,
                              }}
                            />
                          ) : (
                            <div
                              style={{
                                width: 44,
                                height: 44,
                                borderRadius: 8,
                                border: '1px solid #eaecf0',
                                background: '#f9fafb',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: '#98a2b3',
                                fontSize: 17,
                                flexShrink: 0,
                              }}
                            >
                              📦
                            </div>
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 600, fontSize: 13.5, color: '#101828', lineHeight: 1.4, wordBreak: 'normal', whiteSpace: 'normal' }}>
                              {item.productName}
                            </div>
                            <div className="mono" style={{ fontSize: 11.5, color: '#667085', marginTop: 3 }}>
                              {item.barcode || item.sku}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td
                        className="mono"
                        title={item.sku}
                        style={{
                          padding: '12px 6px',
                          fontSize: 11.5,
                          color: '#344054',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {item.sku}
                      </td>
                      <td style={{ padding: '12px 6px', textAlign: 'center', fontWeight: 600, fontSize: 13, color: '#101828', whiteSpace: 'nowrap' }}>
                        <div>{item.sellableQty}</div>
                        {(item.dummyStockBalance ?? 0) < 0 && (
                          <div
                            title={`ERP Dummy Stok Bakiyesi: ${item.dummyStockBalance} (Pazaryerine +${Math.abs(item.dummyStockBalance ?? 0)} olarak yansıtılır)`}
                            style={{
                              marginTop: 2,
                              display: 'inline-block',
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '1px 5px',
                              borderRadius: 4,
                              background: '#fef3f2',
                              color: '#b42318',
                              border: '1px solid #fecdca',
                            }}
                          >
                            Dummy: {item.dummyStockBalance}
                          </div>
                        )}
                      </td>
                      <td onClick={(e) => e.stopPropagation()} style={{ padding: '12px 4px', textAlign: 'center' }}>
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 2,
                            padding: '4px 6px',
                            borderRadius: 7,
                            border: '1px solid #e4e7ec',
                            background: '#ffffff',
                          }}
                        >
                          <input
                            type="number"
                            step="0.01"
                            disabled={!canManage}
                            value={curList}
                            onChange={(e) =>
                              setPriceDrafts((p) => ({
                                ...p,
                                [item.id]: { ...p[item.id], listPrice: e.target.value },
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') e.currentTarget.blur();
                            }}
                            onBlur={() => {
                              const n = Number(curList);
                              if (n > 0 && n !== item.listPrice) {
                                void commitInlinePrice(item.id, {
                                  ...(gItem ? { variantId: gItem.variantId } : { listingId: pItem?.listingId }),
                                  listPrice: n,
                                  salePrice: Number(curSale) || item.salePrice,
                                });
                              }
                            }}
                            style={{
                              width: 54,
                              border: 'none',
                              outline: 'none',
                              background: 'transparent',
                              fontSize: 12,
                              fontWeight: 500,
                              color: '#101828',
                              textAlign: 'right',
                              padding: 0,
                            }}
                          />
                          <span style={{ fontSize: 12.5, color: '#667085' }}>₺</span>
                        </div>
                      </td>
                      <td onClick={(e) => e.stopPropagation()} style={{ padding: '12px 4px', textAlign: 'center' }}>
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 2,
                            padding: '4px 6px',
                            borderRadius: 7,
                            border: '1px solid #e4e7ec',
                            background: '#ffffff',
                          }}
                        >
                          <input
                            type="number"
                            step="0.01"
                            disabled={!canManage}
                            value={curSale}
                            onChange={(e) =>
                              setPriceDrafts((p) => ({
                                ...p,
                                [item.id]: { ...p[item.id], salePrice: e.target.value },
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') e.currentTarget.blur();
                            }}
                            onBlur={() => {
                              const n = Number(curSale);
                              if (n > 0 && n !== item.salePrice) {
                                void commitInlinePrice(item.id, {
                                  ...(gItem ? { variantId: gItem.variantId } : { listingId: pItem?.listingId }),
                                  listPrice: Number(curList) || item.listPrice,
                                  salePrice: n,
                                });
                              }
                            }}
                            style={{
                              width: 54,
                              border: 'none',
                              outline: 'none',
                              background: 'transparent',
                              fontSize: 12,
                              fontWeight: 500,
                              color: '#101828',
                              textAlign: 'right',
                              padding: 0,
                            }}
                          />
                          <span style={{ fontSize: 12.5, color: '#667085' }}>₺</span>
                          {isSaved && <span style={{ color: '#12b76a', fontSize: 12, fontWeight: 700 }}>✓</span>}
                        </div>
                      </td>
                      <td onClick={(e) => e.stopPropagation()} style={{ padding: '12px 10px' }}>
                        {gItem && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span
                              title="Aktif Pazaryeri Sayısı"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                padding: '3px 8px',
                                borderRadius: 6,
                                border: '1px solid #e4e7ec',
                                background: '#ffffff',
                                fontSize: 12,
                                fontWeight: 600,
                                color: '#344054',
                              }}
                            >
                              <span style={{ color: '#64748b' }}>⊞</span>
                              <span>{gItem.connectedChannelCount}</span>
                            </span>
                            {gItem.activeChannels.map((ch) => (
                              <ChannelEmblem
                                key={ch.listingId}
                                channel={ch.channel}
                                storeName={ch.storeName}
                                status={ch.listingStatus}
                                isEnabled={ch.isEnabled}
                                size="xs"
                                onClick={() => {
                                  setView(ch.accountId);
                                  setDrawerListingId(ch.listingId);
                                }}
                              />
                            ))}
                            {canManage && gItem.productId && (
                              <button
                                type="button"
                                title={
                                  gItem.isUrgentClearance
                                    ? 'Acil elden çıkarılacak olarak işaretli (15 günde bir uyarı verilir). İşareti geri çekmek için tıklayın.'
                                    : 'Acil Elden Çıkarılacak İşaretle — Stoktaki bu ürün için her 15 günde bir uyarı verilir.'
                                }
                                onClick={async () => {
                                  try {
                                    if (gItem.isUrgentClearance) {
                                      await api(`/catalog/products/${gItem.productId}/urgent-clearance`, { method: 'DELETE' });
                                      onNotice(`✓ ${gItem.productName} için acil elden çıkarma işareti geri çekildi.`);
                                    } else {
                                      await api(`/catalog/products/${gItem.productId}/urgent-clearance`, {
                                        method: 'POST',
                                        body: JSON.stringify({}),
                                      });
                                      onNotice(`🚨 ${gItem.productName} acil elden çıkarılacak olarak işaretlendi (15 günde bir uyarı).`);
                                    }
                                    qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
                                    qc.invalidateQueries({ queryKey: ['urgent-clearance-alerts'] });
                                  } catch (err) {
                                    onError(err instanceof Error ? err.message : 'İşlem başarısız');
                                  }
                                }}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  padding: '3px 7px',
                                  borderRadius: 6,
                                  border: `1px solid ${gItem.isUrgentClearance ? '#ef4444' : '#d0d5dd'}`,
                                  background: gItem.isUrgentClearance ? '#fef2f2' : '#ffffff',
                                  color: gItem.isUrgentClearance ? '#b42318' : '#667085',
                                  fontSize: 12,
                                  cursor: 'pointer',
                                }}
                              >
                                🚨
                              </button>
                            )}
                          </div>
                        )}

                        {pItem && (
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                  padding: '3px 10px',
                                  borderRadius: 999,
                                  fontSize: 11.5,
                                  fontWeight: 600,
                                  background: pItem.isLinked ? '#ecfdf3' : pItem.isClosed ? '#fef3f2' : '#fffaeb',
                                  color: pItem.isLinked ? '#027a48' : pItem.isClosed ? '#b42318' : '#b54708',
                                }}
                              >
                                <span
                                  style={{
                                    width: 6,
                                    height: 6,
                                    borderRadius: '50%',
                                    background: pItem.isLinked ? '#12b76a' : pItem.isClosed ? '#f04438' : '#f79009',
                                  }}
                                />
                                <span>{pItem.isLinked ? 'Bağlı' : pItem.isClosed ? 'Satışa Kapatıldı' : 'Taslak'}</span>
                              </span>
                              {pItem.externalProductId && (
                                <span className="mono" style={{ fontSize: 11, color: '#667085' }}>
                                  {pItem.externalProductId}
                                </span>
                              )}
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              {canManage && !pItem.isLinked && pItem.sellableQty > 0 && (
                                <button
                                  type="button"
                                  style={{ ...navyBtnStyle, padding: '5px 10px', fontSize: 11.5 }}
                                  onClick={async () => {
                                    try {
                                      await api(`/marketplace/listings/${pItem.listingId}/publish`, {
                                        method: 'POST',
                                        body: JSON.stringify({ softLaunchZeroStock: false }),
                                      });
                                      onNotice(`🚀 ${pItem.productName} pazaryerinde satışa açıldı.`);
                                      qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
                                    } catch (err) {
                                      onError(err instanceof Error ? err.message : 'Satışa açma başarısız');
                                    }
                                  }}
                                >
                                  Satışa Aç
                                </button>
                              )}
                              {canManage && pItem.isLinked && (
                                <button
                                  type="button"
                                  title="Pazaryerinde Şimdi Güncelle"
                                  style={{ ...outlineBtnStyle, padding: '5px 8px', fontSize: 12 }}
                                  onClick={async () => {
                                    try {
                                      await api(`/marketplace/listings/${pItem.listingId}/sync-now`, {
                                        method: 'POST',
                                        body: JSON.stringify({ syncStock: true, syncPrice: true }),
                                      });
                                      onNotice(`🔄 ${pItem.sku} pazaryerinde güncellendi.`);
                                      qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
                                    } catch (err) {
                                      onError(err instanceof Error ? err.message : 'Güncelleme başarısız');
                                    }
                                  }}
                                >
                                  🔄
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2-Step Transfer Modal */}
      <CatalogTransferModal
        open={transferOpen}
        variantIds={selectedIds}
        accounts={accounts}
        onClose={() => setTransferOpen(false)}
        onSuccess={({ createdCount, updatedCount, targetAccountIds }) => {
          onNotice(`✓ ${createdCount} yeni taslak oluşturuldu, ${updatedCount} kayıt güncellendi.`);
          setSelectedIds([]);
          qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
          if (targetAccountIds.length === 1) {
            setView(targetAccountIds[0]);
            setStatusFilter('unlinked');
          }
        }}
        onError={onError}
      />

      {/* Platform Listing Edit Drawer */}
      <ListingEditDrawer
        listingId={drawerListingId}
        canManage={canManage}
        canApproveDGrade={canApproveDGrade}
        onClose={() => setDrawerListingId(null)}
        onNotice={onNotice}
        onError={onError}
        onChanged={() => qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] })}
      />

      {/* General Product Edit Drawer */}
      <GeneralProductEditDrawer
        item={editingGeneralItem}
        canManage={canManage}
        onClose={() => setEditingGeneralItem(null)}
        onNotice={onNotice}
        onError={onError}
        onSaved={() => qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] })}
      />

      {/* Bulk Quick Publish Modal (Faz 3) */}
      {bulkQuickOpen && (
        <div className="modal-backdrop" onClick={() => setBulkQuickOpen(false)}>
          <div
            className="modal"
            style={{ maxWidth: 680, maxHeight: '88vh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div>
                <h2 style={{ margin: 0 }}>⚡ Seçili Ürünleri Toplu Satışa Aç ({selectedIds.length} Ürün)</h2>
                <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                  Markası, kategorisi ve zorunlu özellikleri hazır olan ürünler otomatik yayınlanır; eksiği olanlar listelenir.
                </div>
              </div>
              <button type="button" className="sm" onClick={() => setBulkQuickOpen(false)}>
                ✕ Kapat
              </button>
            </div>

            <div className="field">
              <label>Hedef Pazaryeri Mağazası *</label>
              <select
                value={bulkQuickAccountId}
                onChange={(e) => setBulkQuickAccountId(e.target.value)}
                disabled={bulkQuickBusy}
              >
                {accounts
                  .filter((a) => a.isActive)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.channel} — {a.storeName}
                    </option>
                  ))}
              </select>
            </div>

            <label className="check-inline" style={{ marginBottom: 14, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={bulkQuickZeroStock}
                onChange={(e) => setBulkQuickZeroStock(e.target.checked)}
                disabled={bulkQuickBusy}
              />
              <span>Tümünü ilk açılışta 0 stok ile aç (Soft Launch)</span>
            </label>

            {bulkQuickResult && (
              <div style={{ display: 'grid', gap: 10, marginBottom: 14 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <span className="badge ok">Yayına Gönderildi: {bulkQuickResult.succeededCount}</span>
                  <span className={`badge ${bulkQuickResult.needsAttentionCount > 0 ? 'warn' : 'neutral'}`}>
                    Eksik / İlgi Bekleyen: {bulkQuickResult.needsAttentionCount}
                  </span>
                </div>

                {bulkQuickResult.needsAttention.length > 0 && (
                  <div className="sub-card" style={{ maxHeight: 240, overflowY: 'auto' }}>
                    <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>
                      Otomatik Gönderilemeyenler (Tek Tıkla Düzeltebilirsiniz)
                    </div>
                    <div style={{ display: 'grid', gap: 6 }}>
                      {bulkQuickResult.needsAttention.map((na) => {
                        const gRow = (items as GeneralCatalogItem[]).find((it) => it.variantId === na.variantId);
                        return (
                          <div
                            key={na.variantId}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 8,
                              padding: '6px 8px',
                              borderRadius: 6,
                              background: 'var(--surface)',
                              border: '1px solid var(--border)',
                              fontSize: 12,
                            }}
                          >
                            <div>
                              <strong>{na.productName}</strong>{' '}
                              {na.sku ? <code className="muted">({na.sku})</code> : null}
                              <div className="muted" style={{ color: 'var(--warn)', marginTop: 2 }}>
                                {na.reasons.join(' · ')}
                              </div>
                            </div>
                            {gRow && (
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setSingleFixItem(gRow)}
                              >
                                Tekli Düzelt &amp; Aç
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="modal-actions">
              <button type="button" onClick={() => setBulkQuickOpen(false)}>
                Kapat
              </button>
              <button
                type="button"
                className="primary"
                disabled={!bulkQuickAccountId || selectedIds.length === 0 || bulkQuickBusy}
                onClick={async () => {
                  setBulkQuickBusy(true);
                  try {
                    const res = await api<{
                      total: number;
                      succeededCount: number;
                      needsAttentionCount: number;
                      succeeded: Array<{ variantId: string; productName: string; sku: string; status?: string }>;
                      needsAttention: Array<{ variantId: string; productName: string; sku: string; reasons: string[] }>;
                    }>(`/marketplace/accounts/${bulkQuickAccountId}/bulk-quick-publish`, {
                      method: 'POST',
                      body: JSON.stringify({
                        variantIds: selectedIds,
                        softLaunchZeroStock: bulkQuickZeroStock,
                      }),
                    });
                    setBulkQuickResult(res);
                    qc.invalidateQueries({ queryKey: ['mp-listings'] });
                    qc.invalidateQueries({ queryKey: ['mp-dashboard'] });
                    qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
                    onNotice(
                      `✓ ${res.succeededCount}/${res.total} ürün otomatik satışa açıldı.${
                        res.needsAttentionCount > 0 ? ` (${res.needsAttentionCount} ürün eksik bilgiden dolayı listede)` : ''
                      }`,
                    );
                    if (res.needsAttentionCount === 0) {
                      setSelectedIds([]);
                    }
                  } catch (e) {
                    onError(e instanceof Error ? e.message : 'Toplu satışa açma başarısız.');
                  } finally {
                    setBulkQuickBusy(false);
                  }
                }}
              >
                {bulkQuickBusy ? 'Hazırlanıyor & Gönderiliyor…' : 'Hazır Olanları Toplu Yayınla'}
              </button>
            </div>
          </div>
        </div>
      )}

      {singleFixItem && (
        <SendToMarketplaceModal
          productName={singleFixItem.productName}
          variantOptions={[
            {
              id: singleFixItem.variantId,
              sku: singleFixItem.sku,
              salePrice: singleFixItem.salePrice,
              barcodes: singleFixItem.barcode ? [{ code: singleFixItem.barcode, verified: true }] : [],
            },
          ]}
          onClose={() => {
            setSingleFixItem(null);
            qc.invalidateQueries({ queryKey: ['mp-pixa-catalog'] });
          }}
        />
      )}
    </div>
  );
}
