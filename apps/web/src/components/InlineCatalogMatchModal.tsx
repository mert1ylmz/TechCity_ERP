import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { Product } from '../types';
import { useDebounce } from '../utils/useDebounce';
import { Modal } from './Modal';

export interface UnmatchedOrderItemTarget {
  externalBarcode?: string | null;
  externalSku?: string | null;
  productName?: string | null;
  channel?: string;
  orderNumber?: string;
}

function guessBarcodeType(raw: string): string {
  const c = raw.replace(/\s+/g, '').toUpperCase();
  if (/^B0[A-Z0-9]{8}$/.test(c)) return 'AMAZON_ASIN';
  if (/^X00[A-Z0-9]{7}$/.test(c)) return 'AMAZON_FNSKU';
  if (/^(HBCV|HBV0)[A-Z0-9]+$/.test(c)) return 'HB_SKU';
  if (/^\d{8,14}$/.test(c)) return 'EAN';
  return 'INTERNAL';
}

export function InlineCatalogMatchModal({
  target,
  onClose,
  onMatched,
}: {
  target: UnmatchedOrderItemTarget;
  onClose: () => void;
  onMatched?: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useUiFeedback();
  const codeToBind = (target.externalBarcode || target.externalSku || '').trim();
  const [search, setSearch] = useState(codeToBind || target.productName || '');
  const [err, setErr] = useState('');
  const debounced = useDebounce(search, 300);

  const productsQ = useQuery({
    queryKey: ['inline-match-products', debounced],
    queryFn: () =>
      api<{ items: Product[] }>(
        `/catalog/products?page=1&pageSize=12${debounced.trim() ? `&search=${encodeURIComponent(debounced.trim())}` : ''}`,
      ),
  });

  const bindMut = useMutation({
    mutationFn: async (variantId: string) => {
      if (!codeToBind) {
        throw new Error('Eşleştirilecek barkod veya pazaryeri SKU kodu bulunamadı.');
      }
      return api(`/catalog/variants/${variantId}/barcodes`, {
        method: 'POST',
        body: JSON.stringify({
          code: codeToBind,
          codeType: guessBarcodeType(codeToBind),
          isPrimary: false,
        }),
      });
    },
    onSuccess: () => {
      toast(`"${codeToBind}" kodu seçilen ürün kartına bağlandı.`, 'success');
      qc.invalidateQueries({ queryKey: ['mp-orders'] });
      qc.invalidateQueries({ queryKey: ['products'] });
      onMatched?.();
      onClose();
    },
    onError: (e) => {
      setErr((e as Error).message);
    },
  });

  const items = productsQ.data?.items ?? [];

  return (
    <Modal
      onClose={onClose}
      cardClassName="modal"
      width="min(720px, 95vw)"
      style={{ maxHeight: '88vh', overflowY: 'auto' }}
      title="🔗 Katalogdan Hızlı Ürün Eşleştir"
      subtitle={
        <>
          {target.orderNumber ? `Sipariş ${target.orderNumber} · ` : ''}
          Bağlanacak Kod: <strong>{codeToBind || '—'}</strong>
          {target.productName ? ` · ${target.productName}` : ''}
        </>
      }
      closeButtonLabel="Eşleştirme penceresini kapat"
    >
      <div style={{ marginTop: 12 }}>
        <label htmlFor="inline-catalog-match-search">Katalogda Ürün Ara (Ad, Barkod, SKU, Marka)</label>
        <input
          id="inline-catalog-match-search"
          autoFocus
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            if (err) setErr('');
          }}
          placeholder="Ürün adı, EAN barkod veya SKU yazın…"
          style={{ width: '100%' }}
        />
      </div>

      {err && (
        <div className="error" style={{ marginTop: 10 }}>
          {err}
        </div>
      )}

      <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {productsQ.isLoading && <div className="muted" style={{ padding: 12 }}>Katalog aranıyor…</div>}
        {!productsQ.isLoading && items.length === 0 && (
          <div className="muted" style={{ padding: 12 }}>
            Aramanızla eşleşen katalog ürünü bulunamadı. Farklı bir anahtar kelime deneyin.
          </div>
        )}
        {items.map((p) => {
          const primaryVariant = p.variants[0];
          const primaryBarcode =
            primaryVariant?.barcodes.find((b) => b.isPrimary)?.code ?? primaryVariant?.barcodes[0]?.code;
          return (
            <div
              key={p.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '10px 12px',
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius)',
                background: 'var(--surface)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                {p.imageUrl && (
                  <img
                    src={p.imageUrl}
                    alt={p.name}
                    style={{
                      width: 36,
                      height: 36,
                      objectFit: 'contain',
                      borderRadius: 4,
                      border: '1px solid var(--border)',
                      background: '#fff',
                      flexShrink: 0,
                    }}
                  />
                )}
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {p.brand?.name} · SKU: <code>{primaryVariant?.sku ?? '—'}</code>
                    {primaryBarcode ? (
                      <>
                        {' '}
                        · Barkod: <code>{primaryBarcode}</code>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="sm primary"
                disabled={!primaryVariant || bindMut.isPending}
                onClick={() => primaryVariant && bindMut.mutate(primaryVariant.id)}
              >
                {bindMut.isPending ? 'Bağlanıyor…' : 'Bu Ürüne Bağla'}
              </button>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
