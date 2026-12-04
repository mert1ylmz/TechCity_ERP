import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { Me } from '../App';
import { QcCardModal } from '../components/QcCardModal';
import { QcPerformanceDashboard } from '../components/QcPerformanceDashboard';
import { UNIT_STATUS_TR } from '../types';

const INSPECTION_STATUS_TR: Record<string, string> = {
  DRAFT: 'Taslak / Muayenede',
  IN_PROGRESS: 'Muayenede',
  AWAITING_SUPERVISOR: 'Yönetici Onayında',
  APPROVED: 'Onaylandı',
  COMPLETED: 'Tamamlandı',
  REJECTED: 'Reddedildi',
  SENT_TO_SERVICE: 'Servise Gönderildi',
};

interface StaffHolding {
  staff: { id: string; name: string; email: string };
  units: {
    id: string;
    erpSerial: string;
    productName: string;
    barcode: string;
    status: string;
    qualityGrade: string | null;
    inspectionStatus: string | null;
    locationCode: string | null;
    acceptedAt: string | null;
  }[];
}

export function QcStaffTracking({ me }: { me: Me }) {
  const canManageQc = me.permissions.includes('qc.manage') || me.permissions.includes('user.manage');
  // Sayfa açıldığında ilk olarak Performans & Süre Takibi sekmesi gelir (yetkisi olana).
  const [tab, setTab] = useState<'performance' | 'holdings'>(canManageQc ? 'performance' : 'holdings');
  const [cardSerial, setCardSerial] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const q = useQuery({
    queryKey: ['qc-staff-holdings'],
    queryFn: () => api<StaffHolding[]>('/qc/staff-holdings'),
    refetchInterval: 15000,
  });

  const rows = q.data ?? [];
  const totalUnits = rows.reduce((s, r) => s + r.units.length, 0);
  const filteredRows = rows.filter((r) => {
    const s = search.trim().toLowerCase();
    if (!s) return true;
    return (
      r.staff.name.toLowerCase().includes(s) ||
      r.units.some(
        (u) =>
          u.erpSerial.toLowerCase().includes(s) ||
          u.productName.toLowerCase().includes(s) ||
          u.barcode.toLowerCase().includes(s),
      )
    );
  });

  return (
    <div style={{ padding: '0 4px' }}>
      <div className="page-header">
        <div>
          <h1>KK Personel Takip</h1>
          <p className="page-subtitle">
            KK personelinin performansını, muayene sürelerini ve elindeki ürünleri canlı izleyin.
          </p>
        </div>
        <div style={{ display: tab === 'holdings' ? 'flex' : 'none', gap: 8, alignItems: 'center' }}>
          <span className="badge ACTIVE">{rows.length} Personel</span>
          <span className="badge neutral">{totalUnits} Ürün</span>
          <button type="button" className="sm" onClick={() => q.refetch()}>
            Yenile
          </button>
        </div>
      </div>

      <div className="card" style={{ padding: '10px 14px', marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="tablist" aria-label="KK Personel Takip sekmeleri">
          {canManageQc && (
            <button role="tab" aria-selected={tab === 'performance'} className={tab === 'performance' ? 'primary' : ''} onClick={() => setTab('performance')}>
              📊 Performans &amp; Süre Takibi
            </button>
          )}
          <button role="tab" aria-selected={tab === 'holdings'} className={tab === 'holdings' ? 'primary' : ''} onClick={() => setTab('holdings')}>
            👥 Personeldeki Ürünler
          </button>
        </div>
      </div>

      {tab === 'performance' && canManageQc && <QcPerformanceDashboard onOpenUnitCard={(serial) => setCardSerial(serial)} />}

      {tab === 'holdings' && (
        <>
        <div className="toolbar" style={{ marginBottom: 14 }}>
          <input
            placeholder="Personel adı, ERP seri veya ürün adı ara…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ maxWidth: 360 }}
          />
          {search.trim() && (
            <button type="button" className="sm" onClick={() => setSearch('')}>
              Temizle
            </button>
          )}
        </div>

        {q.isLoading && <div className="muted">Yükleniyor…</div>}
        {q.error && <div className="error">{(q.error as Error).message}</div>}

        {!q.isLoading && rows.length === 0 && (
          <div className="empty-state-card">
            <div className="empty-state-icon">📋</div>
            <div className="empty-state-title">Aktif KK Zimmeti Bulunmuyor</div>
            <div className="empty-state-desc">
              Şu anda hiçbir KK personelinin elinde muayene sürecinde ürün bulunmuyor.
            </div>
          </div>
        )}

        {!q.isLoading && rows.length > 0 && filteredRows.length === 0 && (
          <div className="empty-state-card">
            <div className="empty-state-icon">🔍</div>
            <div className="empty-state-title">Arama Kriterine Uygun Kayıt Bulunamadı</div>
            <div className="empty-state-desc">
              &ldquo;{search}&rdquo; ifadesiyle eşleşen personel, ERP seri no veya ürün bulunamadı.
            </div>
            <button type="button" className="sm" onClick={() => setSearch('')}>
              Aramayı Temizle
            </button>
          </div>
        )}

        {filteredRows.map((r) => (
            <div key={r.staff.id} className="card flush" style={{ marginBottom: 16 }}>
              <div className="card-header">
                <div>
                  <h2 style={{ margin: 0 }}>{r.staff.name}</h2>
                  <span className="muted" style={{ fontSize: 12 }}>{r.staff.email}</span>
                </div>
                <span className="badge ACTIVE">{r.units.length} Adet Ürün</span>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>ERP Seri</th>
                      <th>Ürün</th>
                      <th>Barkod</th>
                      <th>Durum</th>
                      <th>KK Aşaması</th>
                      <th>Kalite</th>
                      <th>Raf</th>
                      <th>Teslim Alma</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.units.map((u) => (
                      <tr key={u.id}>
                        <td className="mono"><strong>{u.erpSerial}</strong></td>
                        <td>{u.productName}</td>
                        <td className="mono">{u.barcode}</td>
                        <td>
                          <span className="badge neutral">{UNIT_STATUS_TR[u.status] ?? u.status}</span>
                        </td>
                        <td>
                          <span className="badge ACTIVE">
                            {u.inspectionStatus
                              ? (INSPECTION_STATUS_TR[u.inspectionStatus] ?? u.inspectionStatus)
                              : 'KK Bekliyor'}
                          </span>
                        </td>
                        <td>{u.qualityGrade ?? '—'}</td>
                        <td className="mono">{u.locationCode ?? '—'}</td>
                        <td style={{ fontSize: 12 }}>
                          {u.acceptedAt ? new Date(u.acceptedAt).toLocaleString('tr-TR') : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </>
      )}

      {cardSerial && <QcCardModal identifier={cardSerial} onClose={() => setCardSerial(null)} />}
    </div>
  );
}
