import React, { useState } from 'react';
import { api } from '../api';
import { ChannelEmblem } from './MarketplaceEmblems';

export interface TransferAccountOption {
  id: string;
  channel: string;
  storeName: string;
  isActive: boolean;
}

interface Props {
  open: boolean;
  variantIds: string[];
  accounts: TransferAccountOption[];
  onClose: () => void;
  onSuccess: (res: { createdCount: number; updatedCount: number; targetAccountIds: string[] }) => void;
  onError: (msg: string) => void;
}

export function CatalogTransferModal({
  open,
  variantIds,
  accounts,
  onClose,
  onSuccess,
  onError,
}: Props) {
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  const [copyAll, setCopyAll] = useState(true);
  const [copyTitle, setCopyTitle] = useState(true);
  const [copyPrices, setCopyPrices] = useState(true);
  const [copyDescription, setCopyDescription] = useState(true);
  const [copyImages, setCopyImages] = useState(true);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const hasDataSelection = copyAll || copyTitle || copyPrices || copyDescription || copyImages;
  const canSubmit = selectedAccounts.length > 0 && hasDataSelection && variantIds.length > 0 && !busy;

  const toggleAccount = (id: string) => {
    setSelectedAccounts((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleToggleAll = (checked: boolean) => {
    setCopyAll(checked);
    setCopyTitle(checked);
    setCopyPrices(checked);
    setCopyDescription(checked);
    setCopyImages(checked);
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      const res = await api<{ createdCount: number; updatedCount: number }>('/marketplace/catalog/bulk-transfer', {
        method: 'POST',
        body: JSON.stringify({
          variantIds,
          targetAccountIds: selectedAccounts,
          options: {
            copyAll,
            copyTitle,
            copyPrices,
            copyDescription,
            copyImages,
          },
        }),
      });
      onSuccess({ ...res, targetAccountIds: selectedAccounts });
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Aktarım sırasında hata oluştu');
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
        background: 'rgba(15, 23, 42, 0.45)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        zIndex: 1000,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 640,
          background: '#ffffff',
          borderRadius: 14,
          boxShadow: '0 24px 48px rgba(15, 23, 42, 0.22)',
          border: '1px solid #e2e8f0',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '18px 22px',
            borderBottom: '1px solid #eaecf0',
            background: '#ffffff',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 18, color: '#2c3856' }}>☁️</span>
            <div style={{ fontWeight: 700, fontSize: 15.5, color: '#101828' }}>Ürünleri Kataloğa Aktar</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            style={{ background: 'transparent', border: 'none', color: '#667085', fontSize: 16, cursor: 'pointer', padding: 4 }}
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: 22, maxHeight: '72vh', overflowY: 'auto', display: 'grid', gap: 22 }}>
          <div style={{ fontSize: 12.5, color: '#667085', marginTop: -8 }}>
            Seçili <strong>{variantIds.length}</strong> ürünü bir veya birden fazla platformun kataloğuna kopyalayın. Önce hedef platformları, ardından aktarılacak verileri seçin.
          </div>

          {/* Step 1 */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  background: '#2c3856',
                  color: '#fff',
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                1
              </span>
              <strong style={{ fontSize: 13.5, color: '#101828' }}>Ürünlerin aktarılacağı platformları belirleyin</strong>
            </div>
            {accounts.length === 0 ? (
              <div className="muted" style={{ fontSize: 12.5, padding: 12, background: '#f8fafc', borderRadius: 8 }}>
                Henüz bağlı pazaryeri mağazası yok. Ayarlar sekmesinden mağaza bağlayabilirsiniz.
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
                {accounts.map((acc) => {
                  const checked = selectedAccounts.includes(acc.id);
                  return (
                    <label
                      key={acc.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '10px 12px',
                        borderRadius: 10,
                        border: `1.5px solid ${checked ? '#2563eb' : '#e2e8f0'}`,
                        background: checked ? '#eff6ff' : '#ffffff',
                        cursor: 'pointer',
                        margin: 0,
                        transition: 'all 0.12s ease',
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleAccount(acc.id)}
                        />
                        <ChannelEmblem channel={acc.channel} isEnabled size="sm" />
                      </span>
                      <span style={{ fontSize: 11.5, color: '#64748b' }}>{acc.storeName}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* Step 2 */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  background: '#2c3856',
                  color: '#fff',
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                2
              </span>
              <strong style={{ fontSize: 13.5, color: '#101828' }}>Aktarılacak ürün verilerini belirleyin</strong>
            </div>
            <div style={{ display: 'grid', gap: 8 }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: `1.5px solid ${copyAll ? '#2563eb' : '#e2e8f0'}`,
                  background: copyAll ? '#f0f7ff' : '#ffffff',
                  cursor: 'pointer',
                  margin: 0,
                }}
              >
                <input
                  type="checkbox"
                  checked={copyAll}
                  onChange={(e) => handleToggleAll(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13, color: '#0f172a' }}>Ürünleri tüm verileriyle aktar</div>
                  <div style={{ fontSize: 11.5, color: '#64748b' }}>
                    Ürün adı, liste/satış fiyatları, açıklamalar ve görseller seçili platform kataloğuna kopyalanır.
                  </div>
                </div>
              </label>

              {[
                { key: 'title', label: 'Ürün adını kopyala', desc: 'Ürünün başlığı seçili platform kataloğuna aktarılır.', val: copyTitle, set: setCopyTitle },
                { key: 'prices', label: 'Ürün fiyatlarını kopyala', desc: 'Liste ve satış fiyatları seçili platformlara aktarılır.', val: copyPrices, set: setCopyPrices },
                { key: 'desc', label: 'Açıklamayı kopyala', desc: 'Ürünün teknik ve genel açıklama metni kopyalanır.', val: copyDescription, set: setCopyDescription },
                { key: 'img', label: 'Görselleri kopyala', desc: 'Ürün kartındaki tüm onaylı görseller kopyalanır.', val: copyImages, set: setCopyImages },
              ].map((opt) => (
                <label
                  key={opt.key}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid #e2e8f0',
                    background: '#fff',
                    cursor: 'pointer',
                    margin: 0,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={opt.val}
                    onChange={(e) => {
                      opt.set(e.target.checked);
                      if (!e.target.checked) setCopyAll(false);
                    }}
                    style={{ marginTop: 2 }}
                  />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 12.5 }}>{opt.label}</div>
                    <div style={{ fontSize: 11.5, color: '#64748b' }}>{opt.desc}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            padding: '14px 22px',
            borderTop: '1px solid #eaecf0',
            background: '#ffffff',
          }}
        >
          <span style={{ fontSize: 12, color: selectedAccounts.length === 0 || !hasDataSelection ? '#d92d20' : '#027a48', fontWeight: 600 }}>
            {selectedAccounts.length === 0
              ? 'Lütfen aktarılacak hedef platformları seçiniz.'
              : !hasDataSelection
                ? 'Lütfen aktarılacak ürün verilerini belirleyiniz.'
                : `✓ ${selectedAccounts.length} platforma taslak aktarım hazır`}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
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
              disabled={!canSubmit}
              onClick={handleSubmit}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                background: '#2c3856',
                border: '1px solid #2c3856',
                color: '#ffffff',
                fontWeight: 600,
                opacity: canSubmit ? 1 : 0.45,
                cursor: canSubmit ? 'pointer' : 'not-allowed',
              }}
            >
              {busy ? 'Aktarılıyor…' : '✓ Aktarımı başlat'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
