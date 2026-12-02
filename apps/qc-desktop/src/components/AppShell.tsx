import React from 'react';
import { AuthMe } from '../api';
import { initials, TabKey } from '../qcTypes';
import {
  IconInbox,
  IconLogout,
  IconPrinter,
  IconRefresh,
  IconReturn,
  IconScan,
  IconSend,
} from './Icons';

interface AppShellProps {
  me: AuthMe;
  tab: TabKey;
  onTabChange: (next: TabKey) => void;
  counts: Record<TabKey, number>;
  compactMode: boolean;
  onToggleCompact: () => void;
  apiOnline: boolean | null;
  printerReady: boolean;
  printerName: string;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenPrinterSettings: () => void;
  onLogout: () => void;
  children: React.ReactNode;
}

const SECTION_META: Record<TabKey, { title: string; subtitle: string }> = {
  handover: {
    title: 'Depocudan Teslim Al',
    subtitle: 'Depo personelinin zimmetlediği ürünlerin tamamının ERP serisini okutarak teslim alın.',
  },
  inspect: {
    title: 'KK Muayene İstasyonu',
    subtitle: 'ERP seri okutma, parça şeması incelemesi, 3 adımlı karar ağacı, derece ve 50×30 mm etiket baskısı.',
  },
  release: {
    title: 'Depocuya Teslim Et',
    subtitle: 'Muayenesi tamamlanan ürünleri seri okutarak veya seçerek depoya çıkış fişine ekleyin.',
  },
  eod_return: {
    title: 'Gün Sonu Kalan Ürün İadesi',
    subtitle: 'Gün sonunda kontrolü tamamlanmayan ve elinizde kalan cihazları depoya geri teslim edin.',
  },
};

export function AppShell({
  me,
  tab,
  onTabChange,
  counts,
  compactMode,
  onToggleCompact,
  apiOnline,
  printerReady,
  printerName,
  refreshing,
  onRefresh,
  onOpenPrinterSettings,
  onLogout,
  children,
}: AppShellProps) {
  const navItems: Array<{ key: TabKey; label: string; shortcut: string; icon: React.ReactNode }> = [
    { key: 'handover', label: '1. Depocudan Teslim Al', shortcut: 'Alt+1', icon: <IconInbox size={16} /> },
    { key: 'inspect', label: '2. KK Muayene', shortcut: 'Alt+2', icon: <IconScan size={16} /> },
    { key: 'release', label: '3. Depocuya Teslim Et', shortcut: 'Alt+3', icon: <IconSend size={16} /> },
    { key: 'eod_return', label: '4. Gün Sonu İade', shortcut: 'Alt+4', icon: <IconReturn size={16} /> },
  ];

  return (
    <div className="layout">
      <aside className="sidebar" aria-label="Ana iş akışı menüsü">
        <div className="brand-bar">
          <div className="brand-mark">TC</div>
          <div>
            <div className="brand-title">Tech City</div>
            <div className="brand-sub">KK Masaüstü İstasyonu</div>
          </div>
        </div>

        <div className="nav-section">Kalite Kontrol Akışı</div>
        <nav className="nav">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-current={tab === item.key ? 'page' : undefined}
              className={`nav-item ${tab === item.key ? 'active' : ''}`}
              onClick={() => onTabChange(item.key)}
            >
              {item.icon}
              <span className="nav-item-label">{item.label}</span>
              <span className="nav-badge">{counts[item.key]}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-shortcuts" aria-label="Klavye kısayolları">
          <div className="shortcut-row">
            <span>Seri alanına odaklan</span>
            <span className="kbd">F2 / Ctrl+K</span>
          </div>
          <div className="shortcut-row">
            <span>Sekme geçişi</span>
            <span className="kbd">Alt+1..4</span>
          </div>
        </div>

        <div className="sidebar-footer">
          <div className="user-card">
            <div className="user-avatar" aria-hidden="true">
              {initials(me.fullName)}
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="user-name">{me.fullName}</div>
              <div className="user-role">{me.roles.join(', ') || 'KK Personeli'}</div>
            </div>
          </div>
          <button type="button" className="btn-sidebar" onClick={onLogout}>
            <IconLogout size={15} />
            <span>Güvenli Çıkış</span>
          </button>
        </div>
      </aside>

      <div className="content-shell">
        <header className="topbar">
          <div className="topbar-title-wrap">
            <h1 className="topbar-heading">{SECTION_META[tab].title}</h1>
            <div className="topbar-sub">{SECTION_META[tab].subtitle}</div>
          </div>

          <div className="topbar-actions">
            <span
              className={`status-pill ${apiOnline === false ? 'danger' : apiOnline ? 'ok' : ''}`}
              title="Merkez ERP Sunucu Bağlantı Durumu"
            >
              <span className="status-dot" />
              <span>{apiOnline === false ? 'API Çevrimdışı' : apiOnline ? 'API Bağlı' : 'API Kontrol'}</span>
            </span>

            <button
              type="button"
              className={`status-pill ${printerReady ? 'ok' : 'warn'}`}
              onClick={onOpenPrinterSettings}
              title="Doğrudan USB etiket yazıcısı ayarlarını aç"
              style={{ cursor: 'pointer' }}
            >
              <IconPrinter size={14} />
              <span>{printerReady ? `USB: ${printerName}` : 'Yazıcı Önizleme'}</span>
            </button>

            <button
              type="button"
              className="btn sm secondary"
              aria-pressed={compactMode}
              onClick={onToggleCompact}
              title="Görünüm yoğunluğunu değiştir (Rahat / Kompakt)"
            >
              {compactMode ? 'Kompakt' : 'Rahat'}
            </button>

            <button type="button" className="btn sm" onClick={onRefresh} disabled={refreshing}>
              <IconRefresh size={14} />
              <span>{refreshing ? 'Yenileniyor…' : 'Yenile'}</span>
            </button>
          </div>
        </header>

        <main className="main">{children}</main>
      </div>
    </div>
  );
}
