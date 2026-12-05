import { MpIcon } from '../pages/marketplace/icons';
import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { describePublishResult, PublishResponse } from '../utils/publishResult';
import { ChannelEmblem } from './MarketplaceEmblems';

interface PayloadDetail {
  id: string;
  account: { id: string; channel: string; storeName: string };
  listingStatus: string;
  isEnabled: boolean;
  publishMode: 'CATALOG_MATCH' | 'NEW_CATALOG';
  autoSyncOnEdit: boolean;
  title: string;
  shortDescription: string;
  description: string;
  images: string[];
  externalSku: string;
  externalBarcode: string;
  externalProductId: string;
  listPrice: number;
  salePrice: number;
  minAllowedPrice: number | null;
  safetyStock: number;
  allowedGrades: string[];
  poolQty: number;
  publishableQty: number;
  lastSyncedStock: number | null;
  lastSyncedPrice: number | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  brandName: string | null;
  categoryName: string | null;
  validation?: {
    ready: boolean;
    blockers: string[];
    warnings: string[];
  } | null;
}

// D ve E dereceli ürünler pazaryerlerine açılamaz (yalnızca fiziksel mağaza).
const ALL_GRADES = ['A', 'B', 'C'];

export function ListingEditDrawer({
  listingId,
  canManage,
  onClose,
  onNotice,
  onError,
  onChanged,
}: {
  listingId: string | null;
  canManage: boolean;
  onClose: () => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [newImageUrl, setNewImageUrl] = useState('');
  const [form, setForm] = useState({
    title: '',
    shortDescription: '',
    description: '',
    images: [] as string[],
    externalSku: '',
    externalBarcode: '',
    externalProductId: '',
    listPrice: '',
    salePrice: '',
    minAllowedPrice: '',
    safetyStock: '0',
    allowedGrades: ['A', 'B'] as string[],
    publishMode: 'CATALOG_MATCH' as 'CATALOG_MATCH' | 'NEW_CATALOG',
    autoSyncOnEdit: true,
  });

  const detailQ = useQuery({
    queryKey: ['mp-listing-payload', listingId],
    queryFn: () => api<PayloadDetail>(`/marketplace/listings/${listingId}/payload`),
    enabled: Boolean(listingId),
  });

  const contentUpdatesQ = useQuery({
    queryKey: ['mp-listing-content-updates', listingId],
    queryFn: () =>
      api<Array<{ id: string; status: string; createdAt: string; error?: string | null; externalBatchId?: string | null }>>(
        `/marketplace/listings/${listingId}/content-updates`,
      ),
    enabled: Boolean(listingId),
  });

  useEffect(() => {
    const d = detailQ.data;
    if (!d) return;
    setForm({
      title: d.title || '',
      shortDescription: d.shortDescription || '',
      description: d.description || '',
      images: d.images || [],
      externalSku: d.externalSku || '',
      externalBarcode: d.externalBarcode || '',
      externalProductId: d.externalProductId || '',
      listPrice: String(d.listPrice || ''),
      salePrice: String(d.salePrice || ''),
      minAllowedPrice: d.minAllowedPrice != null ? String(d.minAllowedPrice) : '',
      safetyStock: String(d.safetyStock ?? 0),
      allowedGrades: d.allowedGrades?.filter((g) => ALL_GRADES.includes(g)).length
        ? d.allowedGrades.filter((g) => ALL_GRADES.includes(g))
        : ['A', 'B'],
      publishMode: d.publishMode || 'CATALOG_MATCH',
      autoSyncOnEdit: d.autoSyncOnEdit ?? true,
    });
  }, [detailQ.data]);

  if (!listingId) return null;

  const d = detailQ.data;

  const savePayload = async () => {
    if (!listingId) return;
    setBusy(true);
    try {
      const res = await api<{ autoSynced: boolean }>(`/marketplace/listings/${listingId}/payload`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: form.title,
          shortDescription: form.shortDescription,
          description: form.description,
          images: form.images,
          externalSku: form.externalSku,
          externalBarcode: form.externalBarcode,
          externalProductId: form.externalProductId,
          listPrice: form.listPrice ? Number(form.listPrice) : undefined,
          salePrice: form.salePrice ? Number(form.salePrice) : undefined,
          minAllowedPrice: form.minAllowedPrice ? Number(form.minAllowedPrice) : null,
          safetyStock: Number(form.safetyStock || 0),
          allowedGrades: form.allowedGrades,
          publishMode: form.publishMode,
          autoSyncOnEdit: form.autoSyncOnEdit,
        }),
      });
      await qc.invalidateQueries({ queryKey: ['mp-listing-payload', listingId] });
      onChanged();
      onNotice(
        res.autoSynced
          ? 'Değişiklikler kaydedildi ve pazaryerine otomatik gönderildi.'
          : 'Değişiklikler platform kataloğunda kaydedildi.',
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Kaydetme başarısız');
    } finally {
      setBusy(false);
    }
  };

  const handleManualSync = async () => {
    if (!listingId) return;
    setBusy(true);
    try {
      await api(`/marketplace/listings/${listingId}/sync-now`, {
        method: 'POST',
        body: JSON.stringify({ syncStock: true, syncPrice: true, syncContent: true }),
      });
      await qc.invalidateQueries({ queryKey: ['mp-listing-payload', listingId] });
      onChanged();
      onNotice('Pazaryeri stok, fiyat ve içerik bilgileri manuel olarak güncellendi.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Manuel güncelleme başarısız');
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    if (!listingId) return;
    setBusy(true);
    try {
      const res = await api<PublishResponse>(`/marketplace/listings/${listingId}/publish`, {
        method: 'POST',
        body: JSON.stringify({ softLaunchZeroStock: false }),
      });
      await qc.invalidateQueries({ queryKey: ['mp-listing-payload', listingId] });
      onChanged();
      const result = describePublishResult('Ürün', res);
      if (result.tone === 'error') onError(result.text);
      else onNotice(result.text);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Satışa açma başarısız');
    } finally {
      setBusy(false);
    }
  };

  const handlePause = async () => {
    if (!listingId) return;
    setBusy(true);
    try {
      await api('/marketplace/catalog/bulk-pause', {
        method: 'POST',
        body: JSON.stringify({ listingIds: [listingId] }),
      });
      await qc.invalidateQueries({ queryKey: ['mp-listing-payload', listingId] });
      onChanged();
      onNotice('Ürün pazaryerinde satışa kapatıldı ve stok 0 gönderildi.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Satışa kapatma başarısız');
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
          maxWidth: 580,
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
            borderBottom: '1px solid #e2e8f0',
            background: '#f8fafc',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {d && <ChannelEmblem channel={d.account.channel} storeName={d.account.storeName} status={d.listingStatus} isEnabled={d.isEnabled} size="md" />}
              <span className={`badge ${d?.isEnabled ? 'success' : d?.listingStatus === 'PAUSED' ? 'danger' : 'warning'}`}>
                {d?.isEnabled ? '● Bağlı / Satışta' : d?.listingStatus === 'PAUSED' ? 'Satışa Kapatıldı' : 'Taslak (Yayına Hazır)'}
              </span>
            </div>
            <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>
              {d?.title || 'Pazaryeri Ürün Bilgileri'}
            </div>
          </div>
          <button type="button" className="sm" onClick={onClose}>
            <MpIcon name="close" /> Kapat
          </button>
        </div>

        {/* Content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 20, display: 'grid', gap: 16 }}>
          {detailQ.isLoading && <div className="muted">Pazaryeri bilgileri yükleniyor…</div>}

          {d && (
            <>
              {/* Readiness / Error Banners */}
              {d.lastError && (
                <div style={{ padding: '10px 12px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: 12.5 }}>
                  <strong>Son Senkron Hatası:</strong> {d.lastError}
                </div>
              )}
              {contentUpdatesQ.data && contentUpdatesQ.data.length > 0 && (
                <div style={{ padding: '10px 12px', borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0', color: '#334155', fontSize: 12.5 }}>
                  <strong>Son İçerik Güncellemeleri:</strong>
                  <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                    {contentUpdatesQ.data.map((j) => {
                      const label =
                        j.status === 'COMPLETED'
                          ? 'Pazaryerine iletildi'
                          : j.status === 'SUBMITTED'
                            ? 'Gönderildi, pazaryeri işliyor'
                            : j.status === 'FAILED'
                              ? 'Başarısız'
                              : j.status === 'QUEUED'
                                ? 'Sırada'
                                : j.status;
                      return (
                        <li key={j.id}>
                          {new Date(j.createdAt).toLocaleString('tr-TR')} — {label}
                          {j.error ? ` (${j.error})` : ''}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {d.validation && d.validation.blockers.length > 0 && (
                <div style={{ padding: '10px 12px', borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontSize: 12.5 }}>
                  <strong>Yayın Engelleri:</strong>
                  <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                    {d.validation.blockers.map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Stock & Sync Summary Strip */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
                <div style={{ padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Hazır / Yayın Stoğu</div>
                  <div style={{ fontWeight: 700, fontSize: 15, color: d.publishableQty > 0 ? '#059669' : '#dc2626' }}>
                    {d.publishableQty} adet <span className="muted" style={{ fontSize: 11, fontWeight: 400 }}>(Havuz: {d.poolQty})</span>
                  </div>
                </div>
                <div style={{ padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Son Gönderilen</div>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>
                    {d.lastSyncedStock ?? '—'} ad / {d.lastSyncedPrice != null ? `${d.lastSyncedPrice} ₺` : '—'}
                  </div>
                </div>
                <div style={{ padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Son Güncelleme</div>
                  <div style={{ fontWeight: 600, fontSize: 12 }}>
                    {d.lastSyncedAt ? new Date(d.lastSyncedAt).toLocaleString('tr-TR') : 'Henüz gönderilmedi'}
                  </div>
                </div>
              </div>

              {/* Section 1: Kanal Başlık & Açıklama */}
              <div style={{ display: 'grid', gap: 10, padding: 14, borderRadius: 10, border: '1px solid #e2e8f0' }}>
                <strong style={{ fontSize: 13 }}>Pazaryerine Gönderilecek Ürün Bilgileri</strong>
                <div className="field">
                  <label>Pazaryeri Başlığı</label>
                  <input
                    disabled={!canManage}
                    value={form.title}
                    onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                  />
                </div>
                <div className="field">
                  <label>Kısa Açıklama</label>
                  <input
                    disabled={!canManage}
                    value={form.shortDescription}
                    onChange={(e) => setForm((p) => ({ ...p, shortDescription: e.target.value }))}
                    placeholder="Öne çıkan kısa ürün özeti…"
                  />
                </div>
                <div className="field">
                  <label>Detaylı Açıklama</label>
                  <textarea
                    rows={4}
                    disabled={!canManage}
                    value={form.description}
                    onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                  <div className="field">
                    <label>Harici SKU</label>
                    <input
                      className="mono"
                      disabled={!canManage}
                      value={form.externalSku}
                      onChange={(e) => setForm((p) => ({ ...p, externalSku: e.target.value }))}
                    />
                  </div>
                  <div className="field">
                    <label>Barkod / EAN</label>
                    <input
                      className="mono"
                      disabled={!canManage}
                      value={form.externalBarcode}
                      onChange={(e) => setForm((p) => ({ ...p, externalBarcode: e.target.value }))}
                    />
                  </div>
                  <div className="field">
                    <label>Entegrasyon Kodu</label>
                    <input
                      className="mono"
                      disabled={!canManage}
                      value={form.externalProductId}
                      onChange={(e) => setForm((p) => ({ ...p, externalProductId: e.target.value }))}
                      placeholder="Pazaryeri Ürün Kodu"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Fiyat & Stok */}
              <div style={{ display: 'grid', gap: 10, padding: 14, borderRadius: 10, border: '1px solid #e2e8f0' }}>
                <strong style={{ fontSize: 13 }}>Fiyat, Güvenlik Stoğu &amp; Kalite Dereceleri</strong>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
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
                    <label>Min. Alt Sınır (₺)</label>
                    <input
                      type="number"
                      step="0.01"
                      disabled={!canManage}
                      value={form.minAllowedPrice}
                      onChange={(e) => setForm((p) => ({ ...p, minAllowedPrice: e.target.value }))}
                    />
                  </div>
                  <div className="field">
                    <label>Güvenlik Stoğu</label>
                    <input
                      type="number"
                      min={0}
                      disabled={!canManage}
                      value={form.safetyStock}
                      onChange={(e) => setForm((p) => ({ ...p, safetyStock: e.target.value }))}
                    />
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Satışa İzinli Kalite Dereceleri</div>
                  <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>
                    Pazaryerlerine yalnızca A, B ve C dereceli ürünler açılabilir; D ve E dereceleri engellidir.
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {ALL_GRADES.map((g) => {
                      const active = form.allowedGrades.includes(g);
                      const disabled = !canManage;
                      return (
                        <button
                          key={g}
                          type="button"
                          disabled={disabled}
                          className={`sm ${active ? 'primary' : ''}`}
                          onClick={() =>
                            setForm((p) => ({
                              ...p,
                              allowedGrades: active
                                ? p.allowedGrades.filter((x) => x !== g)
                                : [...p.allowedGrades, g],
                            }))
                          }
                        >
                          Derece {g}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Section 3: Görseller */}
              <div style={{ display: 'grid', gap: 10, padding: 14, borderRadius: 10, border: '1px solid #e2e8f0' }}>
                <strong style={{ fontSize: 13 }}>Pazaryerine Gönderilecek Görseller ({form.images.length})</strong>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {form.images.map((url, idx) => (
                    <div
                      key={`${url}-${idx}`}
                      style={{
                        position: 'relative',
                        width: 68,
                        height: 68,
                        borderRadius: 8,
                        border: '1px solid #e2e8f0',
                        overflow: 'hidden',
                        background: '#f8fafc',
                      }}
                    >
                      <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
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

              {/* Section 4: Sync Controls */}
              <div style={{ padding: '10px 14px', borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, margin: 0, cursor: 'pointer' }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>Otomatik Pazaryeri Güncellemesi</div>
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      Açık olduğunda, satışta olan ürünün bilgilerini kaydettiğiniz an stok, fiyat ve içerik pazaryerine otomatik gönderilir.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={!canManage}
                    checked={form.autoSyncOnEdit}
                    onChange={(e) => setForm((p) => ({ ...p, autoSyncOnEdit: e.target.checked }))}
                  />
                </label>
              </div>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        {canManage && d && (
          <div
            style={{
              padding: '14px 20px',
              borderTop: '1px solid #eaecf0',
              background: '#ffffff',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', gap: 8 }}>
              {(!d.isEnabled || d.listingStatus !== 'ACTIVE') && d.publishableQty > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePublish}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 8,
                    background: '#2c3856',
                    border: '1px solid #2c3856',
                    color: '#ffffff',
                    fontWeight: 600,
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                >
                  <MpIcon name="rocket" /> Pazaryerinde Satışa Aç
                </button>
              )}
              {d.isEnabled && (
                <button type="button" className="danger" disabled={busy} onClick={handlePause}>
                  <MpIcon name="pause" /> Satışa Kapat
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {d.isEnabled && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleManualSync}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 8,
                    background: '#ffffff',
                    border: '1px solid #d0d5dd',
                    color: '#344054',
                    fontWeight: 600,
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                >
                  <MpIcon name="refresh" /> Pazaryerinde Şimdi Güncelle
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={savePayload}
                style={{
                  padding: '8px 16px',
                  borderRadius: 8,
                  background: '#2c3856',
                  border: '1px solid #2c3856',
                  color: '#ffffff',
                  fontWeight: 600,
                  fontSize: 12.5,
                  cursor: 'pointer',
                }}
              >
                {busy ? 'Kaydediliyor…' : 'Kaydet'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
