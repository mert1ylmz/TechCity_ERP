import { CountTaskBanner } from '../components/StoreOperations';
import { CarrierTaskBanner } from '../components/StoreTransfers';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import { useTabItem } from '../context/TabContext';
import { useUiFeedback } from '../context/UiFeedbackContext';

interface TaskAssignee {
  id: string;
  fullName: string;
  roles?: string[];
}

interface TaskItem {
  type:
    | 'CARD_WORK'
    | 'PRE_ACCEPT_TRIP'
    | 'GOODS_RECEIPT'
    | 'QC_TRANSFER'
    | 'QC_RELEASE'
    | 'QC_INSPECT'
    | 'PUTAWAY'
    | 'QC_REQUEST'
    | 'QC_REQUEST_ALERT';
  id: string;
  title: string;
  subtitle: string;
  statusLabel: string;
  nextAction: string;
  since: string | null;
  link: string;
  progress?: { done: number; total: number };
  assignee?: TaskAssignee | null;
  assignees?: TaskAssignee[];
  metadata?: any;
}

interface StaffMember {
  id: string;
  fullName: string;
  roles: string[];
}

interface UrgentClearanceAlert {
  id: string;
  name: string;
  sku: string | null;
  stockCount: number;
  sellableCount: number;
  note: string | null;
  markedAt: string;
  markedByName: string | null;
  nextAlertAt: string;
  daysSinceMarked: number;
  daysSinceLastAlert: number;
  daysRemainingForNextAlert: number;
  isAlertDue: boolean;
}

const TYPE_BADGE: Record<TaskItem['type'], string> = {
  CARD_WORK: 'Ürün Kartı',
  PRE_ACCEPT_TRIP: 'Dış Kabul Seferi',
  GOODS_RECEIPT: 'İç Kabul',
  QC_TRANSFER: 'KK Giriş Teslimi',
  QC_RELEASE: 'KK Çıkış Teslimi',
  QC_INSPECT: 'Kalite Kontrol',
  PUTAWAY: 'Rafa Yerleştirme',
  QC_REQUEST: 'KK Ürün Talebi',
  QC_REQUEST_ALERT: 'Depoda Ürün Yok',
};

function UrgentClearanceBanner({
  canWithdraw,
  onChanged,
}: {
  canWithdraw: boolean;
  onChanged: () => void;
}) {
  const { toast } = useUiFeedback();
  const alertsQ = useQuery({
    queryKey: ['urgent-clearance-alerts'],
    queryFn: () => api<UrgentClearanceAlert[]>('/catalog/products/urgent-clearance-alerts'),
    refetchInterval: 60_000,
  });
  const list = alertsQ.data ?? [];
  if (list.length === 0) return null;

  const dueCount = list.filter((x) => x.isAlertDue).length;

  return (
    <div
      style={{
        marginBottom: 16,
        padding: '12px 16px',
        borderRadius: 10,
        border: `1.5px solid ${dueCount > 0 ? '#ef4444' : '#fbbf24'}`,
        background: dueCount > 0 ? '#fef2f2' : '#fffbeb',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
        <strong style={{ fontSize: 13.5, color: dueCount > 0 ? '#991b1b' : '#92400e' }}>
          🚨 Acil Elden Çıkarılacak Ürünler ({list.length})
          {dueCount > 0 ? ` — ${dueCount} ürün için 15 günlük uyarı zamanı geldi!` : ''}
        </strong>
        <span className="muted" style={{ fontSize: 12 }}>Her 15 günde bir otomatik hatırlatma</span>
      </div>
      <div style={{ display: 'grid', gap: 6 }}>
        {list.map((item) => (
          <div
            key={item.id}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
              padding: '8px 12px',
              borderRadius: 8,
              background: '#ffffff',
              border: `1px solid ${item.isAlertDue ? '#fca5a5' : '#fde68a'}`,
            }}
          >
            <div>
              <Link to={`/products/${item.id}`} style={{ fontWeight: 700, fontSize: 13, color: '#0f172a' }}>
                {item.name}
              </Link>
              <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                {item.sku ? `SKU: ${item.sku} · ` : ''}
                Stok: <strong>{item.stockCount}</strong> (Satılabilir: {item.sellableCount}) ·{' '}
                {item.isAlertDue ? (
                  <strong style={{ color: '#dc2626' }}>15 gün doldu ({item.daysSinceLastAlert} gün geçti)</strong>
                ) : (
                  <span>Sonraki uyarıya {item.daysRemainingForNextAlert} gün</span>
                )}
                {item.note ? ` · Not: ${item.note}` : ''}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {item.isAlertDue && (
                <button
                  type="button"
                  className="sm primary"
                  onClick={async () => {
                    await api(`/catalog/products/${item.id}/urgent-clearance/ack`, { method: 'POST' });
                    toast('✓ Uyarı onaylandı; 15 gün sonra tekrar hatırlatılacak.', 'success');
                    onChanged();
                  }}
                >
                  ✓ Uyarıyı Onayla (15 Gün Ertele)
                </button>
              )}
              {canWithdraw && (
                <button
                  type="button"
                  className="sm"
                  onClick={async () => {
                    await api(`/catalog/products/${item.id}/urgent-clearance`, { method: 'DELETE' });
                    toast('✓ Acil elden çıkarma işareti geri çekildi.', 'success');
                    onChanged();
                  }}
                >
                  ↩️ Geri Çek
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function fmtDate(iso?: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function MyTasks({ me: propMe }: { me?: Me }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { isActive } = useTabItem();
  const { confirm, prompt, toast } = useUiFeedback();
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  // Oturum sahibi bilgisi (prop veya query üzerinden)
  const meQ = useQuery<Me>({
    queryKey: ['me'],
    queryFn: () => api<Me>('/auth/me'),
    enabled: !propMe,
  });
  const currentMe = propMe ?? meQ.data;
  const isManager = Boolean(currentMe?.permissions?.includes('user.manage'));

  // Yönetici ve genel filtreler
  const [scope, setScope] = useState<'all' | 'me'>('all');
  const [staffId, setStaffId] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'NEEDS_ACTION' | 'IN_PROGRESS' | 'REJECTION_PENDING'>('ALL');
  const [quickBucket, setQuickBucket] = useState<'ALL' | 'URGENT' | 'MINE' | 'RECEIPT' | 'QC'>('ALL');
  const [sortBy, setSortBy] = useState<'NEWEST' | 'OLDEST' | 'TITLE'>('NEWEST');

  // Personel listesi (yalnızca yöneticiler için)
  const staffQ = useQuery<StaffMember[]>({
    queryKey: ['workflow-staff'],
    queryFn: () => api<StaffMember[]>('/workflow/staff'),
    enabled: isManager,
  });

  const q = useQuery<TaskItem[]>({
    queryKey: ['my-tasks', isManager ? scope : 'me', isManager ? staffId : ''],
    queryFn: () => {
      const params = new URLSearchParams();
      if (isManager) {
        params.set('scope', scope);
        if (staffId) params.set('staffId', staffId);
      }
      const qs = params.toString();
      return api<TaskItem[]>(`/workflow/tasks${qs ? `?${qs}` : ''}`);
    },
    refetchInterval: isActive ? 30_000 : false,
  });

  const acceptQuick = async (t: TaskItem) => {
    setBusyId(t.id);
    setError('');
    try {
      if (t.type === 'CARD_WORK') {
        await api(`/workflow/batches/${t.id}/accept-assignment`, { method: 'POST' });
      } else if (t.type === 'PRE_ACCEPT_TRIP') {
        await api(`/workflow/trips/${t.id}/transition`, {
          method: 'POST',
          body: JSON.stringify({ action: 'ACCEPT' }),
        });
      } else if (t.type === 'GOODS_RECEIPT') {
        await api(`/workflow/trips/${t.id}/transition`, {
          method: 'POST',
          body: JSON.stringify({ action: 'RECEIVER_ACCEPT' }),
        });
      } else if (t.type === 'QC_TRANSFER') {
        await api(`/qc/transfers/${t.id}/accept`, { method: 'POST' });
      }
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
      nav(t.link);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const rejectTask = async (t: TaskItem) => {
    const input = await prompt({
      title: 'Görevi Reddet',
      message: `"${t.title}" görevini reddetme nedeninizi yazın. Bu neden, görevi atayan kişi tarafından incelenip onaylanacaktır.`,
      placeholder: 'Örn. Başka bir dış kabul seferindeyim / katalog bilgisi eksik…',
      minLength: 3,
      required: true,
      danger: true,
      confirmLabel: 'Red Talebi Gönder',
    });
    if (input === null) return;
    const reason = input.trim();
    setBusyId(t.id);
    setError('');
    try {
      const url =
        t.type === 'CARD_WORK'
          ? `/workflow/batches/${t.id}/reject-assignment`
          : `/workflow/trips/${t.id}/reject`;
      await api(url, { method: 'POST', body: JSON.stringify({ reason }) });
      toast('Görev red talebi onaya gönderildi.', 'info');
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const approveRejection = async (t: TaskItem) => {
    setBusyId(t.id);
    setError('');
    try {
      const url =
        t.type === 'CARD_WORK'
          ? `/workflow/batches/${t.id}/approve-rejection`
          : `/workflow/trips/${t.id}/approve-rejection`;
      await api(url, { method: 'POST' });
      toast('Görev red talebi onaylandı.', 'success');
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const respondQcRequest = async (requestId: string, decision: 'ACCEPT' | 'NOT_AVAILABLE') => {
    let note = '';
    if (decision === 'NOT_AVAILABLE') {
      const input = await prompt({
        title: 'Depoda Ürün Bulunamadı Bildirimi',
        message: 'Depoda ürün bulunamadığı için kalite kontrol sorumlusuna iletilecek açıklamayı girin:',
        defaultValue: 'Depo stoğunda mevcut ürün bulunamamıştır.',
        confirmLabel: 'Bildirimi Gönder',
        danger: true,
      });
      if (input === null) return; // İptal edildi
      note = input.trim();
    }
    setBusyId(requestId);
    setError('');
    try {
      await api(`/qc/requests/${requestId}/respond`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          responseNote: note || undefined,
        }),
      });
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
      await qc.invalidateQueries({ queryKey: ['qc-requests'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const dismissAlert = async (requestId: string) => {
    setBusyId(requestId);
    setError('');
    try {
      await api(`/qc/requests/${requestId}/dismiss`, { method: 'POST' });
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
      await qc.invalidateQueries({ queryKey: ['qc-requests'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const deleteTask = async (t: TaskItem) => {
    const ok = await confirm({
      title: 'Görevi Sil',
      message: `"${t.title}" görevini silmek istediğinize emin misiniz? Bu işlem geri alınamaz.`,
      confirmLabel: 'Görevi Sil',
      danger: true,
    });
    if (!ok) return;
    setBusyId(t.id);
    setError('');
    try {
      const res = await api<{ message?: string }>(`/workflow/tasks/${t.type}/${t.id}`, {
        method: 'DELETE',
      });
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
      toast(res.message || 'Görev silindi.', 'success');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const rawTasks = q.data ?? [];
  const nowMs = Date.now();
  const isUrgentTask = (t: TaskItem) =>
    t.type === 'QC_REQUEST_ALERT' ||
    Boolean(t.metadata?.rejectionPendingApproval) ||
    (t.since ? nowMs - new Date(t.since).getTime() > 24 * 60 * 60 * 1000 : false);
  const isMineTask = (t: TaskItem) =>
    Boolean(
      currentMe?.id &&
        (t.assignee?.id === currentMe.id || t.assignees?.some((a) => a.id === currentMe.id)),
    );
  const isReceiptTask = (t: TaskItem) =>
    t.type === 'PRE_ACCEPT_TRIP' || t.type === 'GOODS_RECEIPT' || t.type === 'PUTAWAY';
  const isQcTask = (t: TaskItem) =>
    t.type === 'QC_TRANSFER' || t.type === 'QC_RELEASE' || t.type === 'QC_INSPECT' || t.type === 'QC_REQUEST';

  const summaryCounts = {
    urgent: rawTasks.filter(isUrgentTask).length,
    mine: rawTasks.filter(isMineTask).length,
    receipt: rawTasks.filter(isReceiptTask).length,
    qc: rawTasks.filter(isQcTask).length,
  };

  const tasks = rawTasks
    .filter((t) => {
      if (quickBucket === 'URGENT' && !isUrgentTask(t)) return false;
      if (quickBucket === 'MINE' && !isMineTask(t)) return false;
      if (quickBucket === 'RECEIPT' && !isReceiptTask(t)) return false;
      if (quickBucket === 'QC' && !isQcTask(t)) return false;
      if (typeFilter && t.type !== typeFilter) return false;
      const rejectionPending = Boolean(t.metadata?.rejectionPendingApproval);
      const needsAccept =
        !rejectionPending &&
        ((t.type === 'CARD_WORK' && t.statusLabel === 'Yönlendirildi') ||
          (t.type === 'PRE_ACCEPT_TRIP' && t.statusLabel === 'Görevlendirildi') ||
          (t.type === 'GOODS_RECEIPT' && t.nextAction === 'Teslimatı onayla') ||
          t.type === 'QC_TRANSFER');
      if (statusFilter === 'NEEDS_ACTION' && !needsAccept && t.type !== 'QC_REQUEST' && !t.metadata?.canApproveRejection) {
        return false;
      }
      if (statusFilter === 'IN_PROGRESS' && (needsAccept || rejectionPending)) {
        return false;
      }
      if (statusFilter === 'REJECTION_PENDING' && !rejectionPending) {
        return false;
      }
      const qText = search.trim().toLowerCase();
      if (qText) {
        const assigneeText = (t.assignees?.length ? t.assignees.map((a) => a.fullName) : t.assignee ? [t.assignee.fullName] : [])
          .join(' ')
          .toLowerCase();
        const hay = `${t.title} ${t.subtitle} ${t.statusLabel} ${t.nextAction} ${assigneeText}`.toLowerCase();
        if (!hay.includes(qText)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (sortBy === 'TITLE') return a.title.localeCompare(b.title, 'tr');
      const ta = a.since ? new Date(a.since).getTime() : 0;
      const tb = b.since ? new Date(b.since).getTime() : 0;
      return sortBy === 'OLDEST' ? ta - tb : tb - ta;
    });

  return (
    <>
      <div className="page-header">
        <div>
          <h1>{isManager ? 'Ekip & Süreç Görev Takibi' : 'Görevlerim'}</h1>
          <p className="page-subtitle">
            {isManager
              ? 'Yönetici Görünümü: Tüm personellerin aktif görevleri, ürün kartı atamaları, dış kabul seferleri ve depo teslimatları'
              : 'Size yönlendirilmiş satın alma belgeleri, dış kabul seferleri ve depo teslimatları'}
          </p>
        </div>
        <button onClick={() => q.refetch()}>🔄 Yenile</button>
      </div>

      {error && <div className="error">{error}</div>}

      <CarrierTaskBanner canCarry={Boolean(currentMe?.permissions?.includes('store.carry'))} onOpen={() => nav('/fiziksel-magaza')} />

      <CountTaskBanner canCount={Boolean(currentMe?.permissions?.includes('store.count'))} onOpen={() => nav('/fiziksel-magaza')} />

      <UrgentClearanceBanner
        canWithdraw={Boolean(currentMe?.permissions?.includes('catalog.write') || currentMe?.permissions?.includes('user.manage'))}
        onChanged={() => qc.invalidateQueries({ queryKey: ['urgent-clearance-alerts'] })}
      />

      {/* Öncelik & Durum Özet Çubuğu */}
      <div className="stats-grid" role="region" aria-label="Görev Öncelik Özeti">
        <button
          type="button"
          className={`stat-box clickable ${quickBucket === 'URGENT' ? 'active' : ''}`}
          aria-pressed={quickBucket === 'URGENT'}
          onClick={() => setQuickBucket((b) => (b === 'URGENT' ? 'ALL' : 'URGENT'))}
        >
          <div className="stat-label">Acil / Geciken</div>
          <div className="stat-value" style={{ color: summaryCounts.urgent > 0 ? 'var(--danger)' : 'var(--text)' }}>
            {summaryCounts.urgent}
          </div>
        </button>
        <button
          type="button"
          className={`stat-box clickable ${quickBucket === 'MINE' ? 'active' : ''}`}
          aria-pressed={quickBucket === 'MINE'}
          onClick={() => setQuickBucket((b) => (b === 'MINE' ? 'ALL' : 'MINE'))}
        >
          <div className="stat-label">Bana Atanan</div>
          <div className="stat-value" style={{ color: 'var(--accent)' }}>
            {summaryCounts.mine}
          </div>
        </button>
        <button
          type="button"
          className={`stat-box clickable ${quickBucket === 'RECEIPT' ? 'active' : ''}`}
          aria-pressed={quickBucket === 'RECEIPT'}
          onClick={() => setQuickBucket((b) => (b === 'RECEIPT' ? 'ALL' : 'RECEIPT'))}
        >
          <div className="stat-label">Bekleyen Kabul</div>
          <div className="stat-value">{summaryCounts.receipt}</div>
        </button>
        <button
          type="button"
          className={`stat-box clickable ${quickBucket === 'QC' ? 'active' : ''}`}
          aria-pressed={quickBucket === 'QC'}
          onClick={() => setQuickBucket((b) => (b === 'QC' ? 'ALL' : 'QC'))}
        >
          <div className="stat-label">Bekleyen KK</div>
          <div className="stat-value">{summaryCounts.qc}</div>
        </button>
      </div>

      {/* Yönetici Filtre ve Ekip Kontrol Paneli */}
      {isManager && (
        <div className="card flush" style={{ padding: '14px 18px', marginBottom: 16, backgroundColor: '#fbfcfd' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14 }}>
            {/* Kapsam Sekmeleri */}
            <div style={{ display: 'flex', gap: 6, backgroundColor: '#f1f5f9', padding: 4, borderRadius: 8 }}>
              <button
                type="button"
                className="sm"
                style={{
                  backgroundColor: scope === 'all' ? '#fff' : 'transparent',
                  color: scope === 'all' ? 'var(--text)' : 'var(--muted)',
                  fontWeight: scope === 'all' ? 600 : 500,
                  boxShadow: scope === 'all' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                  border: 'none',
                  borderRadius: 6,
                  padding: '6px 14px',
                }}
                onClick={() => setScope('all')}
              >
                👥 Tüm Ekip Görevleri ({rawTasks.length})
              </button>
              <button
                type="button"
                className="sm"
                style={{
                  backgroundColor: scope === 'me' ? '#fff' : 'transparent',
                  color: scope === 'me' ? 'var(--text)' : 'var(--muted)',
                  fontWeight: scope === 'me' ? 600 : 500,
                  boxShadow: scope === 'me' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                  border: 'none',
                  borderRadius: 6,
                  padding: '6px 14px',
                }}
                onClick={() => setScope('me')}
              >
                👤 Sadece Bana Atananlar
              </button>
            </div>

            {/* Personel ve Tür Filtresi */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {scope === 'all' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--muted)' }}>Personel:</label>
                  <select
                    value={staffId}
                    onChange={(e) => setStaffId(e.target.value)}
                    style={{ fontSize: 13, padding: '6px 10px', minWidth: 200 }}
                  >
                    <option value="">Tüm Personeller (Hepsi)</option>
                    {staffQ.data?.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName} {u.roles.length ? `(${u.roles.join(', ')})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Genel Listeleme, Arama ve Filtreleme Çubuğu */}
      <div className="card flush" style={{ padding: '12px 18px', marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Görev, parti no, tedarikçi veya personel ara…"
              style={{ width: '100%', fontSize: 13, padding: '6px 10px' }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--muted)' }}>Süreç:</label>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              style={{ fontSize: 13, padding: '6px 10px' }}
            >
              <option value="">Tüm Süreçler ({rawTasks.length})</option>
              {Object.entries(TYPE_BADGE).map(([key, label]) => {
                const count = rawTasks.filter((t) => t.type === key).length;
                return (
                  <option key={key} value={key}>
                    {label} {count ? `(${count})` : ''}
                  </option>
                );
              })}
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--muted)' }}>Durum:</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              style={{ fontSize: 13, padding: '6px 10px' }}
            >
              <option value="ALL">Tümü</option>
              <option value="NEEDS_ACTION">Kabul / Onay Bekleyenler</option>
              <option value="IN_PROGRESS">Devam Edenler</option>
              <option value="REJECTION_PENDING">Red Onayı Bekleyenler</option>
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--muted)' }}>Sırala:</label>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              style={{ fontSize: 13, padding: '6px 10px' }}
            >
              <option value="NEWEST">En Yeni</option>
              <option value="OLDEST">En Eski</option>
              <option value="TITLE">Ada Göre (A-Z)</option>
            </select>
          </div>

          {(search || typeFilter || statusFilter !== 'ALL') && (
            <button
              type="button"
              className="sm"
              onClick={() => {
                setSearch('');
                setTypeFilter('');
                setStatusFilter('ALL');
              }}
            >
              Temizle
            </button>
          )}
        </div>
      </div>

      {q.isLoading && (
        <div>
          {[1, 2, 3].map((k) => (
            <div key={k} className="skeleton-card">
              <div className="skeleton-line" style={{ width: '28%', marginBottom: 10 }} />
              <div className="skeleton-line" style={{ width: '55%', height: 15, marginBottom: 8 }} />
              <div className="skeleton-line" style={{ width: '40%' }} />
            </div>
          ))}
        </div>
      )}

      {!q.isLoading && tasks.length === 0 && (
        <div className="empty-state-card">
          <div className="empty-state-icon">📋</div>
          <div className="empty-state-title">
            {isManager && scope === 'all'
              ? 'Seçili filtreye uygun bekleyen ekip görevi yok'
              : 'Bekleyen göreviniz bulunmuyor'}
          </div>
          <div className="empty-state-desc">
            {isManager && scope === 'all'
              ? 'Ekip personellerine yönlendirilmiş yeni bir görev oluştuğunda veya filtreleri temizlediğinizde burada listelenecektir.'
              : 'Size yeni bir satın alma belgesi, dış kabul seferi veya iç kabul teslimatı yönlendirildiğinde burada görünür.'}
          </div>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
            {(search || typeFilter || statusFilter !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setTypeFilter('');
                  setStatusFilter('ALL');
                }}
              >
                Filtreleri Temizle
              </button>
            )}
            <Link to="/alim-partileri">
              <button type="button" className="primary">Alım Partilerine Git →</button>
            </Link>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {tasks.map((t) => {
          const rejectionPending = Boolean(t.metadata?.rejectionPendingApproval);
          const needsAccept =
            !rejectionPending &&
            ((t.type === 'CARD_WORK' && t.statusLabel === 'Yönlendirildi') ||
              (t.type === 'PRE_ACCEPT_TRIP' && t.statusLabel === 'Görevlendirildi') ||
              (t.type === 'GOODS_RECEIPT' && t.nextAction === 'Teslimatı onayla') ||
              t.type === 'QC_TRANSFER');
          const isAlert = t.type === 'QC_REQUEST_ALERT';
          const isQcRequest = t.type === 'QC_REQUEST';
          const displayAssignees =
            t.assignees && t.assignees.length > 0
              ? t.assignees
              : t.assignee
                ? [t.assignee]
                : [];

          return (
            <div
              key={`${t.type}-${t.id}`}
              className="card"
              style={{
                marginBottom: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 16,
                flexWrap: 'wrap',
                borderLeft: `4px solid ${isAlert ? 'var(--danger, #dc2626)' : isQcRequest || needsAccept ? 'var(--warn)' : 'var(--accent)'}`,
              }}
            >
              <div style={{ flex: 1, minWidth: 260 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
                  <span className={`badge ${isAlert ? 'FAIL' : 'neutral'}`}>{TYPE_BADGE[t.type]}</span>
                  <span className={`badge ${isAlert ? 'FAIL' : needsAccept || isQcRequest ? 'DRAFT' : 'ACTIVE'}`}>{t.statusLabel}</span>

                  {/* Personel Atama Rozeti */}
                  {displayAssignees.length > 0 ? (
                    <span
                      style={{
                        backgroundColor: '#f1f5f9',
                        color: '#1e293b',
                        border: '1px solid #cbd5e1',
                        padding: '2px 8px',
                        borderRadius: 4,
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      👤 Görevli{displayAssignees.length > 1 ? 'ler' : ''}:{' '}
                      {displayAssignees
                        .map((a) => `${a.fullName}${a.roles?.length ? ` (${a.roles.join(', ')})` : ''}`)
                        .join(', ')}
                    </span>
                  ) : (
                    <span
                      style={{
                        backgroundColor: '#fffbeb',
                        color: '#b45309',
                        border: '1px solid #fde68a',
                        padding: '2px 8px',
                        borderRadius: 4,
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      ⚠️ Henüz Atanmadı (Yönlendirme Bekliyor)
                    </span>
                  )}

                  {t.since && (
                    <span className="muted" style={{ fontSize: 12, marginLeft: 'auto' }}>
                      Atama: {fmtDate(t.since)}
                    </span>
                  )}
                </div>

                <div style={{ fontSize: 15, fontWeight: 600 }}>{t.title}</div>
                <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                  {t.subtitle}
                </div>
                <div style={{ fontSize: 13, marginTop: 6, color: 'var(--accent)', fontWeight: 500 }}>
                  Sıradaki adım: {t.nextAction}
                  {t.progress ? ` (${t.progress.done} / ${t.progress.total} okutuldu)` : ''}
                </div>
                {rejectionPending && t.metadata?.rejectionReason && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: '8px 10px',
                      borderRadius: 6,
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      color: '#991b1b',
                      fontSize: 12.5,
                    }}
                  >
                    <strong>
                      Red Talebi{t.metadata?.rejectedByName ? ` (${t.metadata.rejectedByName})` : ''}:
                    </strong>{' '}
                    {t.metadata.rejectionReason}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {t.type === 'QC_REQUEST' && (
                  <>
                    <button
                      className="primary"
                      disabled={busyId === t.id}
                      onClick={() => respondQcRequest(t.id, 'ACCEPT')}
                      title="Depoda ürün varsa onaylayıp KK teslim fişi oluşturur"
                    >
                      {busyId === t.id ? 'İşleniyor…' : '✓ Kabul Et (KK\'ya Teslim Et)'}
                    </button>
                    <button
                      disabled={busyId === t.id}
                      onClick={() => respondQcRequest(t.id, 'NOT_AVAILABLE')}
                      style={{ color: 'var(--danger, #dc2626)', borderColor: 'var(--danger, #dc2626)' }}
                      title="Depoda ürün bulunamadı bildirimi gönderir"
                    >
                      ✕ Depoda Yok
                    </button>
                  </>
                )}

                {t.type === 'QC_REQUEST_ALERT' && (
                  <button
                    className="primary"
                    disabled={busyId === t.id}
                    onClick={() => dismissAlert(t.id)}
                  >
                    {busyId === t.id ? 'İşleniyor…' : '✓ Anladım / Kapat'}
                  </button>
                )}

                {needsAccept && t.type !== 'GOODS_RECEIPT' && (
                  <button
                    className="primary"
                    disabled={busyId === t.id}
                    onClick={() => acceptQuick(t)}
                  >
                    {busyId === t.id ? 'İşleniyor…' : 'Görevi Kabul Et'}
                  </button>
                )}
                {t.metadata?.canReject && (
                  <button
                    disabled={busyId === t.id}
                    onClick={() => rejectTask(t)}
                    style={{ color: 'var(--danger, #dc2626)', borderColor: 'var(--danger, #dc2626)' }}
                  >
                    ✕ Reddet
                  </button>
                )}
                {t.metadata?.canApproveRejection && (
                  <button
                    className="primary"
                    disabled={busyId === t.id}
                    onClick={() => approveRejection(t)}
                  >
                    {busyId === t.id ? 'İşleniyor…' : '✓ Reddi Onayla'}
                  </button>
                )}
                {isManager && t.type !== 'QC_INSPECT' && t.type !== 'PUTAWAY' && (
                  <button
                    disabled={busyId === t.id}
                    onClick={() => deleteTask(t)}
                    style={{ color: 'var(--danger, #dc2626)', borderColor: 'var(--danger, #dc2626)' }}
                    title="Yönetici yetkisiyle bu görevi sil"
                  >
                    🗑️ Görevi Sil
                  </button>
                )}
                <Link to={t.link}>
                  <button className={needsAccept || t.type === 'QC_REQUEST' ? '' : 'primary'}>Ekrana Git →</button>
                </Link>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
