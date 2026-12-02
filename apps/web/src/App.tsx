import { useEffect, useState } from 'react';
import { NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, tokens } from './api';
import { KeepAliveWorkspace } from './components/KeepAliveWorkspace';
import { TabBar } from './components/TabBar';
import { UniversalScanModal } from './components/UniversalScanModal';
import { Modal } from './components/Modal';
import { TabProvider, useTabs } from './context/TabContext';
import { useUiFeedback } from './context/UiFeedbackContext';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from './demo-accounts';
import { Login } from './pages/Login';
import { PhysicalStore } from './pages/PhysicalStore';

export interface Me {
  id: string;
  email: string;
  fullName: string;
  roles?: string[];
  permissions: string[];
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join('') || 'TC'
  );
}

function AppShell({ me, logout }: { me: Me; logout: () => void }) {
  const { activeTab } = useTabs();
  const { toast } = useUiFeedback();
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [showPersonaModal, setShowPersonaModal] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [compactMode, setCompactMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('tc_ui_density') === 'compact';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.dataset.density = compactMode ? 'compact' : 'comfortable';
    try {
      localStorage.setItem('tc_ui_density', compactMode ? 'compact' : 'comfortable');
    } catch {
      // sessiz geç
    }
  }, [compactMode]);
  const [showScanModal, setShowScanModal] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showPersonaModal) {
        setShowPersonaModal(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowScanModal(true);
      } else if (e.key === 'F2') {
        e.preventDefault();
        setShowScanModal(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showPersonaModal]);

  const perms = me.permissions;
  const has = (p: string) => perms.includes(p);
  const isStoreOnlyUser =
    has('store.read') &&
    !has('user.manage') &&
    !has('warehouse.manage') &&
    !has('catalog.read') &&
    !has('receiving.read') &&
    !has('qc.read') &&
    !has('marketplace.read') &&
    !has('batch.assign');

  useEffect(() => {
    if (isStoreOnlyUser && location.pathname !== '/fiziksel-magaza') {
      navigate('/fiziksel-magaza', { replace: true });
    }
  }, [isStoreOnlyUser, location.pathname, navigate]);

  const tasksQ = useQuery({
    queryKey: ['my-tasks'],
    queryFn: () => api<{ id: string }[]>('/workflow/tasks'),
    refetchInterval: 60_000,
    enabled: !isStoreOnlyUser,
  });

  const isManager = has('user.manage') || has('batch.assign');
  const taskCount = tasksQ.data?.length ?? 0;
  const pageName = isStoreOnlyUser ? 'Fiziksel Mağaza' : activeTab?.title ?? 'Görevlerim';

  const primaryRole = me.roles?.[0] || 'Kullanıcı';
  const activeDemo = DEMO_ACCOUNTS.find((a) => a.email === me.email || a.role === primaryRole);
  const roleTag = activeDemo ? `${activeDemo.icon} ${activeDemo.badge}` : primaryRole;

  // Tarayıcı sekme başlığı: 5 sekme açıldığında her sekmenin kim olduğunu anında belli eder
  useEffect(() => {
    document.title = `[${roleTag}] ${pageName} · Tech City ERP`;
  }, [roleTag, pageName]);

  const switchPersona = async (demoEmail: string) => {
    setSwitching(true);
    try {
      const d = await api<{ accessToken: string; refreshToken: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: demoEmail, password: DEMO_PASSWORD }),
      });
      tokens.set(d.accessToken, d.refreshToken);
      qc.clear();
      window.location.reload();
    } catch (err) {
      toast('Kullanıcı değiştirilemedi: ' + (err as Error).message, 'error');
      setSwitching(false);
    }
  };

  return (
    <div className="layout">
      {mobileNavOpen && <div className="sidebar-backdrop" onClick={() => setMobileNavOpen(false)} />}
      <aside
        className={`sidebar${mobileNavOpen ? ' open' : ''}`}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a')) {
            setMobileNavOpen(false);
          }
        }}
      >
        <div className="brand-bar">
          <div className="brand-mark">TC</div>
          <div style={{ flex: 1 }}>
            <div className="brand-title">Tech City</div>
            <div className="brand-sub">Kurumsal ERP</div>
          </div>
          <button
            type="button"
            className="btn-sidebar-close"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Menüyü kapat"
          >
            ✕
          </button>
        </div>

        {!isStoreOnlyUser && (
          <nav className="nav" style={{ paddingTop: 10 }}>
            <NavLink to="/gorevlerim" style={{ display: 'flex', alignItems: 'center' }}>
              <span>Görevlerim</span>
              {taskCount > 0 && <span className="nav-badge">{taskCount}</span>}
            </NavLink>
          </nav>
        )}

        {(has('catalog.read') || has('catalog.write')) && (
          <>
            <div className="nav-section">Katalog &amp; Satın Alma</div>
            <nav className="nav">
              {has('catalog.read') && <NavLink to="/urunler">Ürün Kataloğu</NavLink>}
              {has('catalog.read') && <NavLink to="/alternatif-kodlar">Alternatif Kodlar (TCH-ALT)</NavLink>}
              {has('catalog.read') && <NavLink to="/markalar">Markalar</NavLink>}
              {has('catalog.write') && <NavLink to="/excel-aktarim">Excel İçe Aktarım</NavLink>}
              {(has('batch.assign') || has('catalog.write') || has('goods_receipt.write') || has('user.manage')) && (
                <NavLink to="/siparis-durumlari">Sipariş Durumları</NavLink>
              )}
              {(has('batch.assign') || has('catalog.write') || has('goods_receipt.write') || has('user.manage')) && (
                <NavLink to="/alim-partileri">Alım Partileri</NavLink>
              )}
            </nav>
          </>
        )}

        {(has('preaccept.write') || has('goods_receipt.write') || has('receiving.read') || isManager) && (
          <>
            <div className="nav-section">Kabul &amp; Envanter</div>
            <nav className="nav">
              {(has('preaccept.write') || isManager) && <NavLink to="/on-kabul">Dış Kabul</NavLink>}
              {(has('goods_receipt.write') || isManager) && <NavLink to="/mal-kabul">İç Kabul</NavLink>}
              {has('receiving.read') && <NavLink to="/cihazlar">Ürünler ve Seri No</NavLink>}
            </nav>
          </>
        )}

        {(has('qc.read') ||
          has('qc.write') ||
          has('qc.manage') ||
          has('warehouse.handover') ||
          has('service.read') ||
          has('warehouse.manage') ||
          has('goods_receipt.write')) && (
          <>
            <div className="nav-section">Kalite &amp; Depo</div>
            <nav className="nav">
              {(has('qc.read') || has('qc.write') || has('qc.manage') || has('warehouse.handover')) && (
              <>
                <NavLink to="/kalite-kontrol">Kalite Kontrol</NavLink>
                <NavLink to="/kk-personel-takip">KK Personel Takip</NavLink>
              </>
              )}
              {has('service.read') && <NavLink to="/teknik-servis">Teknik Servis</NavLink>}
              {(has('warehouse.manage') || has('warehouse.handover') || has('goods_receipt.write')) && (
                <NavLink to="/depolar">Depolar &amp; Raflar</NavLink>
              )}
            </nav>
          </>
        )}

        {(has('marketplace.read') ||
          has('marketplace.manage') ||
          has('store.read') ||
          has('store.manage') ||
          has('store.sell') ||
          has('warehouse.manage') ||
          has('user.manage')) && (
          <>
            <div className="nav-section">Satış Kanalları</div>
            <nav className="nav">
              {(has('store.read') || has('store.manage') || has('store.sell') || has('warehouse.manage') || has('user.manage')) && (
                <NavLink to="/fiziksel-magaza">Fiziksel Mağaza</NavLink>
              )}
              {(has('marketplace.read') || has('marketplace.manage') || has('user.manage')) && (
                <NavLink to="/pazaryeri">Pazaryeri Entegrasyonu</NavLink>
              )}
            </nav>
          </>
        )}

        {(has('user.manage') || has('document.read')) && (
          <>
            <div className="nav-section">Yönetim</div>
            <nav className="nav">
              <NavLink to="/yonetim">Yönetim Paneli</NavLink>
            </nav>
          </>
        )}

        <div className="sidebar-footer">
          <div className="user-card">
            <div className="user-avatar">{initials(me.fullName)}</div>
            <div>
              <div className="user-name">{me.fullName}</div>
              <div className="user-email">{me.email}</div>
            </div>
          </div>
          <button className="btn-sidebar" onClick={logout}>
            Güvenli Çıkış
          </button>
        </div>
      </aside>

      <div className="content-shell">
        <header className="topbar">
          <div className="topbar-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="btn-hamburger"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label="Menüyü aç"
            >
              ☰
            </button>
            <span>
              <span className="hide-on-xs">Tech City ERP / </span>
              <strong>{pageName}</strong>
            </span>
          </div>
          <div className="topbar-meta">
            {/* 3 Seviyeli Barkod / Alternatif Kod / ERP Seri Sorgulayıcı */}
            <button
              type="button"
              className="btn-topbar-action"
              onClick={() => setShowScanModal(true)}
              title="TCH-ALT / EAN / ERP Seri 3 Seviyeli Sorgula (Kısayol: F2 veya Ctrl+K)"
            >
              🔍 <span className="hide-on-xs">Barkod / </span>Sorgula
            </button>

            {/* Kompakt / Rahat Görünüm Yoğunluğu */}
            <button
              type="button"
              className="btn-topbar-action hide-on-xs"
              aria-pressed={compactMode}
              onClick={() => setCompactMode((v) => !v)}
              title="Tablo ve kart yoğunluğunu değiştir (Kompakt modda tek ekranda ~%30 daha fazla satır görünür)"
            >
              {compactMode ? '▤ Kompakt' : '☰ Rahat'}
            </button>

            {/* Manuel Yenile Butonu (Diğer sekmelerdeki değişiklikleri çekmek için) */}
            <button
              type="button"
              className="btn-topbar-action"
              onClick={() => qc.invalidateQueries()}
              title="Tüm verileri PostgreSQL'den anında yeniden yükle"
            >
              🔄 <span className="hide-on-xs">Yenile</span>
            </button>

            {/* Hızlı Demo Persona Değiştirici */}
            <button
              type="button"
              className="persona-pill"
              onClick={() => setShowPersonaModal(true)}
              title="Kullanıcı / Rol Değiştirmek için tıklayın"
              style={{
                borderColor: activeDemo ? activeDemo.color : 'var(--border)',
              }}
            >
              <span className="persona-icon">{activeDemo?.icon || '👤'}</span>
              <span className="persona-name">{me.fullName}</span>
              <span className="persona-badge" style={{ color: activeDemo?.color || 'var(--accent)' }}>
                ({activeDemo?.badge || primaryRole})
              </span>
              <span className="persona-switch-arrow">▾</span>
            </button>

            <span className="env-pill">Yerel Sunucu</span>
          </div>
        </header>

        {/* Çoklu Görev ve Sekmeli Çalışma Alanı Çubuğu */}
        {!isStoreOnlyUser && <TabBar />}

        <main className="main">
          {isStoreOnlyUser ? <PhysicalStore me={me} /> : <KeepAliveWorkspace me={me} />}
        </main>
      </div>

      {showScanModal && <UniversalScanModal onClose={() => setShowScanModal(false)} />}

      {/* Demo Rol Değiştirici Modalı */}
      {showPersonaModal && (
        <Modal
          onClose={() => setShowPersonaModal(false)}
          title="🧪 Hızlı Rol Değiştirici"
          maxWidth={580}
          closeButtonLabel="Rol değiştiriciyi kapat"
        >
          <p style={{ margin: '8px 0 16px', fontSize: 13, color: 'var(--muted)' }}>
            Bu sekmedeki aktif oturumu başka bir test rolüne anında aktarın. (Açık olan diğer tarayıcı sekmeleriniz izole kalır).
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {DEMO_ACCOUNTS.map((acc) => {
              const isCurrent = acc.email === me.email;
              return (
                <button
                  key={acc.email}
                  type="button"
                  className="persona-select-card"
                  style={{
                    borderLeft: `4px solid ${acc.color}`,
                    backgroundColor: isCurrent ? '#f8fafc' : '#fff',
                    opacity: isCurrent ? 0.75 : 1,
                    cursor: isCurrent ? 'default' : 'pointer',
                  }}
                  onClick={() => !isCurrent && switchPersona(acc.email)}
                  disabled={isCurrent || switching}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                    <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)' }}>
                      {acc.icon} {acc.name}
                    </span>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: 4,
                        backgroundColor: `${acc.color}15`,
                        color: acc.color,
                      }}
                    >
                      {acc.badge} {isCurrent && '· (Aktif)'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', textAlign: 'left' }}>{acc.desc}</div>
                </button>
              );
            })}
          </div>
        </Modal>
      )}
    </div>
  );
}

export function App() {
  const [authed, setAuthed] = useState(!!tokens.access);
  const nav = useNavigate();
  const qc = useQueryClient();

  useEffect(() => {
    const h = () => {
      setAuthed(false);
      qc.clear();
      nav('/giris');
    };
    window.addEventListener('tc-logout', h);
    return () => window.removeEventListener('tc-logout', h);
  }, [nav, qc]);

  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/auth/me'), enabled: authed });

  const logout = async () => {
    if (tokens.refresh) {
      await api('/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken: tokens.refresh }) }).catch(() => {});
    }
    tokens.clear();
    window.dispatchEvent(new Event('tc-logout'));
  };

  if (!authed) {
    return (
      <Routes>
        <Route path="*" element={<Login onDone={() => { setAuthed(true); nav('/gorevlerim'); }} />} />
      </Routes>
    );
  }
  if (!me.data) return <div className="main muted">Oturum yükleniyor…</div>;

  return (
    <TabProvider>
      <AppShell me={me.data} logout={logout} />
    </TabProvider>
  );
}
