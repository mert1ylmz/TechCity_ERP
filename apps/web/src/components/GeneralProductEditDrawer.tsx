import React, { useEffect, useState } from 'react';
import { api } from '../api';
import { ChannelEmblem } from './MarketplaceEmblems';

export interface EditableGeneralCatalogItem {
  id: string;
  variantId: string;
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
  }>;
}

export function GeneralProductEditDrawer({
  item,
  canManage,
  onClose,
  onNotice,
  onError,
  onSaved,
}: {
  item: EditableGeneralCatalogItem | null;
  canManage: boolean;
  onClose: () => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
  onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [dummyBusy, setDummyBusy] = useState(false);
  const [dummyQty, setDummyQty] = useState('0');
  const [newImageUrl, setNewImageUrl] = useState('');
  const [form, setForm] = useState({
    title: '',
    description: '',
    listPrice: '',
    salePrice: '',
    images: [] as string[],
    syncActiveListings: true,
  });

  useEffect(() => {
    if (!item) return;
    setForm({
      title: item.productName || '',
      description: item.description || '',
      listPrice: item.listPrice ? String(item.listPrice) : '',
      salePrice: item.salePrice ? String(item.salePrice) : '',
      images: item.images?.length ? item.images : item.imageUrl ? [item.imageUrl] : [],
      syncActiveListings: true,
    });
    setDummyQty(
      item.dummyStockBalance && item.dummyStockBalance < 0
        ? String(Math.abs(item.dummyStockBalance))
        : '0',
    );
    setNewImageUrl('');
  }, [item]);

  if (!item) return null;

  const handleSaveDummyStock = async () => {
    const qty = Number(dummyQty);
    if (!Number.isInteger(qty) || qty < 0 || qty > 10000) {
      onError('Dummy stok adedi 0 ile 10000 arasında tam sayı olmalıdır.');
      return;
    }
    setDummyBusy(true);
    try {
      await api('/marketplace/catalog/dummy-stock', {
        method: 'POST',
        body: JSON.stringify({ variantId: item.variantId, quantity: qty }),
      });
      onSaved();
      onNotice(
        qty > 0
          ? `Dummy stok ayarlandı: ERP bakiyesi -${qty}, pazaryerlerine +${qty} olarak yansıtıldı.`
          : 'Dummy stok sıfırlandı.',
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Dummy stok güncellenemedi');
    } finally {
      setDummyBusy(false);
    }
  };

  const handleSave = async () => {
    setBusy(true);
    try {
      const res = await api<{ syncedListings: number }>(`/marketplace/catalog/general-product/${item.variantId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: form.title,
          description: form.description,
          images: form.images,
          listPrice: form.listPrice ? Number(form.listPrice) : undefined,
          salePrice: form.salePrice ? Number(form.salePrice) : undefined,
          syncActiveListings: form.syncActiveListings,
        }),
      });
      onSaved();
      onNotice(
        res.syncedListings > 0
          ? `✓ Ürün içeriği güncellendi ve ${res.syncedListings} aktif pazaryerine gönderildi.`
          : '✓ Ürün bilgileri güncellendi.',
      );
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Ürün güncellenemedi');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.4)',
        backdropFilter: 'blur(2px)',
        display: 'flex',
        justifyContent: 'flex-end',
        zIndex: 1000,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 560,
          height: '100%',
          background: '#ffffff',
          boxShadow: '-12px 0 36px rgba(15, 23, 42, 0.2)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid #eaecf0',
            background: '#f9fafb',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div>
            <div style={{ fontSize: 11.5, color: '#667085', fontWeight: 600 }}>
              Genel Ürün Kartı · SKU: <span className="mono">{item.sku}</span>
            </div>
            <div style={{ fontWeight: 700, fontSize: 15.5, color: '#101828', marginTop: 2 }}>
              {item.productName}
            </div>
          </div>
          <button type="button" className="sm" onClick={onClose}>
            ✕ Kapat
          </button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 20, display: 'grid', gap: 16 }}>
          {item.activeChannels.length > 0 && (
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#f9fafb', border: '1px solid #eaecf0' }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#475467', marginBottom: 6 }}>
                Bağlı Pazaryeri Kanalları
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {item.activeChannels.map((ch) => (
                  <ChannelEmblem
                    key={ch.listingId}
                    channel={ch.channel}
                    storeName={ch.storeName}
                    status={ch.listingStatus}
                    isEnabled={ch.isEnabled}
                    size="sm"
                  />
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gap: 10, padding: 14, borderRadius: 10, border: '1px solid #eaecf0' }}>
            <strong style={{ fontSize: 13, color: '#101828' }}>📝 Ürün Başlığı &amp; Açıklama</strong>
            <div className="field">
              <label>Ürün Başlığı</label>
              <input
                disabled={!canManage}
                value={form.title}
                onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
              />
            </div>
            <div className="field">
              <label>Ürün Açıklaması</label>
              <textarea
                rows={5}
                disabled={!canManage}
                value={form.description}
                onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="Ürünün teknik özelliklerini ve satış açıklamasını girin…"
              />
            </div>
          </div>

          <div style={{ display: 'grid', gap: 10, padding: 14, borderRadius: 10, border: '1px solid #eaecf0' }}>
            <strong style={{ fontSize: 13, color: '#101828' }}>💰 Baz Fiyatlar &amp; Satılabilir Stok</strong>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
              <div className="field">
                <label>Liste Fiyatı (₺)</label>
                <input
                  type="number"
                  step="0.01"
                  disabled={!canManage}
                  value={form.listPrice}
                  onChange={(e) => setForm((p) => ({ ...p, listPrice: e.target.value }))}
                />
              </div>
              <div className="field">
                <label>Satış Fiyatı (₺)</label>
                <input
                  type="number"
                  step="0.01"
                  disabled={!canManage}
                  value={form.salePrice}
                  onChange={(e) => setForm((p) => ({ ...p, salePrice: e.target.value }))}
                />
              </div>
              <div className="field">
                <label>Hazır Stok</label>
                <input readOnly value={`${item.sellableQty} adet`} style={{ background: '#f9fafb', fontWeight: 700 }} />
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gap: 10, padding: 14, borderRadius: 10, border: '1px solid #eaecf0', background: '#fafafa' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 13, color: '#101828' }}>Dummy Stok Yönetimi (Ön Satış)</strong>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: 6,
                  background: (item.dummyStockBalance ?? 0) < 0 ? '#fef3f2' : '#f2f4f7',
                  color: (item.dummyStockBalance ?? 0) < 0 ? '#b42318' : '#475467',
                  border: `1px solid ${(item.dummyStockBalance ?? 0) < 0 ? '#fecdca' : '#e4e7ec'}`,
                }}
              >
                ERP Bakiye: {item.dummyStockBalance ?? 0}
              </span>
            </div>
            <div style={{ fontSize: 12, color: '#667085' }}>
              Kalite kontrolden geçmemiş ürünler için satışa açılacak adedi girin. ERP içinde eksi bakiye olarak tutulur, pazaryerlerine artı stok olarak yansır.
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="number"
                min={0}
                max={10000}
                step={1}
                disabled={!canManage || dummyBusy}
                value={dummyQty}
                onChange={(e) => setDummyQty(e.target.value)}
                style={{ width: 120 }}
              />
              <button
                type="button"
                className="sm secondary"
                disabled={!canManage || dummyBusy}
                onClick={handleSaveDummyStock}
              >
                {dummyBusy ? 'Kaydediliyor...' : 'Dummy Stok Kaydet'}
              </button>
              {(item.dummyStockBalance ?? 0) < 0 && (
                <button
                  type="button"
                  className="sm danger-outline"
                  disabled={!canManage || dummyBusy}
                  onClick={async () => {
                    setDummyBusy(true);
                    try {
                      await api('/marketplace/catalog/dummy-stock', {
                        method: 'POST',
                        body: JSON.stringify({ variantId: item.variantId, quantity: 0 }),
                      });
                      setDummyQty('0');
                      onNotice('Dummy stok silindi; fiziksel stok yoksa genel ürün listesinden ve pazaryeri kataloglarından kaldırıldı.');
                      onSaved();
                    } catch (err) {
                      onError(err instanceof Error ? err.message : 'Dummy stok silinemedi');
                    } finally {
                      setDummyBusy(false);
                    }
                  }}
                >
                  Dummy Stok Sil
                </button>
              )}
            </div>
          </div>

          <div style={{ display: 'grid', gap: 10, padding: 14, borderRadius: 10, border: '1px solid #eaecf0' }}>
            <strong style={{ fontSize: 13, color: '#101828' }}>🖼️ Ürün Görselleri ({form.images.length})</strong>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {form.images.map((url, idx) => (
                <div
                  key={`${url}-${idx}`}
                  style={{
                    position: 'relative',
                    width: 68,
                    height: 68,
                    borderRadius: 8,
                    border: '1px solid #eaecf0',
                    overflow: 'hidden',
                    background: '#f9fafb',
                  }}
                >
                  <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => setForm((p) => ({ ...p, images: p.images.filter((_, i) => i !== idx) }))}
                      style={{
                        position: 'absolute',
                        top: 2,
                        right: 2,
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        background: 'rgba(15, 23, 42, 0.78)',
                        color: '#fff',
                        border: 'none',
                        fontSize: 10,
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
            {canManage && (
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  placeholder="https://… yeni görsel URL ekle"
                  value={newImageUrl}
                  onChange={(e) => setNewImageUrl(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    if (!newImageUrl.trim()) return;
                    setForm((p) => ({ ...p, images: [...p.images, newImageUrl.trim()] }));
                    setNewImageUrl('');
                  }}
                >
                  + Ekle
                </button>
              </div>
            )}
          </div>

          <div style={{ padding: '10px 14px', borderRadius: 10, background: '#f9fafb', border: '1px solid #eaecf0' }}>
            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, margin: 0, cursor: 'pointer' }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 13 }}>🔄 Aktif Pazaryerlerini Otomatik Güncelle</div>
                <div className="muted" style={{ fontSize: 11.5 }}>
                  Açık olduğunda, bu ürünü kaydettiğiniz anda satışta olduğu tüm kanallardaki fiyat ve içerikler güncellenir.
                </div>
              </div>
              <input
                type="checkbox"
                disabled={!canManage}
                checked={form.syncActiveListings}
                onChange={(e) => setForm((p) => ({ ...p, syncActiveListings: e.target.checked }))}
              />
            </label>
          </div>
        </div>

        {/* Sticky Footer */}
        {canManage && (
          <div
            style={{
              padding: '14px 20px',
              borderTop: '1px solid #eaecf0',
              background: '#ffffff',
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
            }}
          >
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                background: '#ffffff',
                border: '1px solid #d0d5dd',
                color: '#344054',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              İptal
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleSave}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                background: '#2c3856',
                border: '1px solid #2c3856',
                color: '#ffffff',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {busy ? 'Kaydediliyor…' : '💾 Kaydet ve Güncelle'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
