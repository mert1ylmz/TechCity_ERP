import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';

export type TodayTarget = 'ship' | 'returns' | 'shortage' | 'connection';

interface OrderLite { status: string }
interface ReturnLite { decision: string }
interface ListingLite {
  id: string;
  listingStatus: string;
  lastError?: string | null;
  externalSku?: string | null;
  variant?: { name?: string | null; product?: { name?: string | null } | null } | null;
  account?: { storeName: string } | null;
}
interface AccountLite { isActive: boolean; lastValidationOk?: boolean | null }

/** "Bugün yapılacaklar": bekleyen işleri tek satırda gösterir; tıklayınca ilgili listeye götürür. */
export function TodayStrip({ onSelect }: { onSelect: (target: TodayTarget) => void }) {
  const [showRejected, setShowRejected] = useState(false);
  const rootRef = useRef<HTMLElement>(null);

  // Liste sayfayı itmeden şeridin üzerinde açılır; Esc veya dışarı tıklama kapatır.
  useEffect(() => {
    if (!showRejected) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !rootRef.current?.contains(e.target as Node)) {
        setShowRejected(false);
      }
    };
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
    };
  }, [showRejected]);
  const orders = useQuery({
    queryKey: ['mp-today', 'orders'],
    queryFn: () => api<OrderLite[]>('/marketplace/orders?limit=200'),
    refetchInterval: 60_000,
  });
  const returns = useQuery({
    queryKey: ['mp-today', 'returns'],
    queryFn: () => api<ReturnLite[]>('/marketplace/returns?limit=200'),
    refetchInterval: 60_000,
  });
  const listings = useQuery({
    queryKey: ['mp-today', 'listings'],
    queryFn: () => api<ListingLite[]>('/marketplace/listings'),
    refetchInterval: 60_000,
  });
  const accounts = useQuery({
    queryKey: ['mp-today', 'accounts'],
    queryFn: () => api<AccountLite[]>('/marketplace/accounts'),
    refetchInterval: 60_000,
  });

  const rejected = (listings.data ?? []).filter((l) => l.listingStatus === 'REJECTED');
  const count = <T,>(rows: T[] | undefined, match: (row: T) => boolean) => rows?.filter(match).length;

  const items = [
    {
      key: 'ship' as const,
      label: 'Hazırlanacak sipariş',
      value: count(orders.data, (o) => ['RESERVED', 'PICKING', 'PACKED'].includes(o.status)),
      tone: 'warn',
    },
    { key: 'returns' as const, label: 'Karar bekleyen iade', value: count(returns.data, (r) => r.decision === 'PENDING'), tone: 'warn' },
    { key: 'rejected' as const, label: 'Reddedilen ürün', value: listings.data ? rejected.length : undefined, tone: 'danger' },
    { key: 'shortage' as const, label: 'Stoğu yetmeyen sipariş', value: count(orders.data, (o) => o.status === 'STOCK_SHORTAGE'), tone: 'danger' },
    {
      key: 'connection' as const,
      label: 'Bağlantı sorunu',
      value: count(accounts.data, (a) => a.isActive && a.lastValidationOk === false),
      tone: 'danger',
    },
  ];

  return (
    <section ref={rootRef} className="mp-today" aria-label="Bugün yapılacaklar">
      <p className="mp-today-line">
        <span className="mp-today-title">Bekleyen işler</span>
        {items
          .filter((item) => item.value)
          .map((item) => (
            <button
              key={item.key}
              type="button"
              className="mp-today-link"
              data-tone={item.tone}
              aria-expanded={item.key === 'rejected' ? showRejected : undefined}
              onClick={() => {
                if (item.key === 'rejected') {
                  setShowRejected((v) => !v);
                } else {
                  setShowRejected(false);
                  onSelect(item.key);
                }
              }}
            >
              <strong>{item.value}</strong> {item.label.toLocaleLowerCase('tr-TR')}
            </button>
          ))}
        {items.every((item) => item.value === 0) && <span>Bekleyen iş yok.</span>}
      </p>
      {showRejected && rejected.length > 0 && (
        <ul className="mp-today-detail">
          {rejected.map((l) => (
            <li key={l.id}>
              <strong>{l.variant?.product?.name || l.variant?.name || l.externalSku || 'Ürün'}</strong>
              {l.account ? ` · ${l.account.storeName}` : ''}
              <small>{l.lastError || 'Sebep bildirilmedi. Mağazada "Durumları Kontrol Et" ile güncelleyin.'}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
