import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, tokens } from './api';
import { Login } from './pages/Login';
import { ProductList } from './pages/ProductList';
import { ProductDetail } from './pages/ProductDetail';
import { CatalogImport } from './pages/CatalogImport';
import { PurchaseBatches } from './pages/PurchaseBatches';

export interface Me { id: string; email: string; fullName: string; permissions: string[] }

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

export function App() {
  const [authed, setAuthed] = useState(!!tokens.access);
  const nav = useNavigate();
  const loc = useLocation();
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

  if (!authed) {
    return (
      <Routes>
        <Route path="*" element={<Login onDone={() => { setAuthed(true); nav('/urunler'); }} />} />
      </Routes>
    );
  }
  if (!me.data) return <div className="main muted">Oturum yükleniyor…</div>;

  const logout = async () => {
    if (tokens.refresh) {
      await api('/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken: tokens.refresh }) }).catch(() => {});
    }
    tokens.clear();
    window.dispatchEvent(new Event('tc-logout'));
  };

  let pageName = 'Ürün Kataloğu';
  if (loc.pathname.startsWith('/urunler/')) pageName = 'Ürün Detayı';
  else if (loc.pathname.startsWith('/excel-aktarim')) pageName = 'Excel / CSV İçe Aktarım';
  else if (loc.pathname.startsWith('/alim-partileri')) pageName = 'Alım Partileri';

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand-bar">
          <div className="brand-mark">TC</div>
          <div>
            <div className="brand-title">Tech City</div>
            <div className="brand-sub">Kurumsal ERP</div>
          </div>
        </div>

        <div className="nav-section">Katalog &amp; Giriş</div>
        <nav className="nav">
          <NavLink to="/urunler">Ürün Kataloğu</NavLink>
          {me.data.permissions.includes('catalog.write') && (
            <NavLink to="/excel-aktarim">Excel İçe Aktarım</NavLink>
          )}
          <NavLink to="/alim-partileri">Alım Partileri</NavLink>
        </nav>

        <div className="sidebar-footer">
          <div className="user-card">
            <div className="user-avatar">{initials(me.data.fullName)}</div>
            <div>
              <div className="user-name">{me.data.fullName}</div>
              <div className="user-email">{me.data.email}</div>
            </div>
          </div>
          <button className="btn-sidebar" onClick={logout}>
            Güvenli Çıkış
          </button>
        </div>
      </aside>

      <div className="content-shell">
        <header className="topbar">
          <div className="topbar-title">
            Tech City ERP / <strong>{pageName}</strong>
          </div>
          <div className="topbar-meta">
            <span className="env-pill">On-Premise</span>
          </div>
        </header>

        <main className="main">
          <Routes>
            <Route path="/urunler" element={<ProductList me={me.data} />} />
            <Route path="/urunler/:id" element={<ProductDetail me={me.data} />} />
            <Route path="/excel-aktarim" element={<CatalogImport />} />
            <Route path="/alim-partileri" element={<PurchaseBatches />} />
            <Route path="*" element={<Navigate to="/urunler" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
