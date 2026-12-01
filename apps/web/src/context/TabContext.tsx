import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';

export interface TabItem {
  id: string; // Benzersiz kimlik (örn. '/urunler/123' veya '/excel-aktarim')
  path: string; // Pathname
  search?: string; // Query string (opsiyonel)
  title: string; // Kullanıcı dostu sekme başlığı
  icon: string; // Sekme ikonu / simgesi
  closable: boolean; // false ise 'Görevlerim' gibi sabit sekmedir
  lastActiveAt: number; // En son aktif olma zamanı (LRU yönetimi için)
}

export interface RouteDefinition {
  pattern: string;
  title: string | ((params: Record<string, string>) => string);
  icon: string;
  closable: boolean;
}

export const ERP_ROUTES: RouteDefinition[] = [
  // Parametreli rotalar spesifik eşleşme için üstte tanımlanır
  { pattern: '/urunler/:id', title: 'Ürün Detayı', icon: '🏷️', closable: true },
  { pattern: '/urunler', title: 'Ürün Kataloğu', icon: '📦', closable: true },
  { pattern: '/alternatif-kodlar', title: 'Alternatif Kodlar (TCH-ALT)', icon: '🔗', closable: true },
  { pattern: '/markalar', title: 'Markalar', icon: '🏢', closable: true },
  { pattern: '/excel-aktarim', title: 'Excel İçe Aktarım', icon: '📊', closable: true },
  { pattern: '/siparis-durumlari', title: 'Sipariş Durumları', icon: '📦', closable: true },
  { pattern: '/alim-partileri/:id', title: 'Parti Detayı', icon: '📋', closable: true },
  { pattern: '/alim-partileri', title: 'Alım Partileri', icon: '📑', closable: true },
  { pattern: '/on-kabul/:tripId', title: 'Dış Kabul Seferi', icon: '🚚', closable: true },
  { pattern: '/on-kabul', title: 'Dış Kabul', icon: '🚚', closable: true },
  { pattern: '/mal-kabul/:tripId', title: 'İç Kabul Seferi', icon: '📥', closable: true },
  { pattern: '/mal-kabul', title: 'İç Kabul', icon: '📥', closable: true },
  { pattern: '/cihazlar', title: 'Ürünler ve Seri No', icon: '🔢', closable: true },
  { pattern: '/kalite-kontrol', title: 'Kalite Kontrol', icon: '🔬', closable: true },
  { pattern: '/kk-personel-takip', title: 'KK Personel Takip', icon: '👥', closable: true },
  { pattern: '/teknik-servis', title: 'Teknik Servis', icon: '🛠️', closable: true },
  { pattern: '/depolar', title: 'Depolar & Raflar', icon: '🏢', closable: true },
  { pattern: '/pazaryeri', title: 'Pazaryeri Entegrasyonu', icon: '🛒', closable: true },
  { pattern: '/yonetim', title: 'Yönetim Paneli', icon: '⚙️', closable: true },
  { pattern: '/gorevlerim', title: 'Görevlerim', icon: '✓', closable: false },
];

export function resolveRoute(pathname: string): { route: RouteDefinition; params: Record<string, string> } | null {
  for (const r of ERP_ROUTES) {
    const match = matchPath({ path: r.pattern, end: true }, pathname);
    if (match) {
      return { route: r, params: match.params as Record<string, string> };
    }
  }
  return null;
}

export interface TabContextType {
  tabs: TabItem[];
  activeTabId: string;
  activeTab: TabItem | undefined;
  switchToTab: (tabId: string) => void;
  closeTab: (tabId: string) => void;
  closeOtherTabs: (tabId: string) => void;
  closeAllTabs: () => void;
  setTabTitle: (tabId: string, newTitle: string) => void;
}

const TabContext = createContext<TabContextType | null>(null);

export const TabItemContext = createContext<{
  tabId: string;
  isActive: boolean;
  path: string;
  setTitle: (title: string) => void;
}>({
  tabId: '',
  isActive: true,
  path: '',
  setTitle: () => {},
});

export const useTabItem = () => useContext(TabItemContext);

export const useTabs = () => {
  const ctx = useContext(TabContext);
  if (!ctx) throw new Error('useTabs TabProvider içinde kullanılmalıdır');
  return ctx;
};

const STORAGE_KEY = 'tc_erp_tabs_v1';
const MAX_TABS = 10; // Bellek optimizasyonu: en fazla 10 açık sekme

const PINNED_DEFAULT_TAB: TabItem = {
  id: '/gorevlerim',
  path: '/gorevlerim',
  title: 'Görevlerim',
  icon: '✓',
  closable: false,
  lastActiveAt: Date.now(),
};

function loadStoredTabs(): TabItem[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [PINNED_DEFAULT_TAB];
    const parsed = JSON.parse(raw) as TabItem[];
    if (!Array.isArray(parsed) || parsed.length === 0) return [PINNED_DEFAULT_TAB];
    // Sabit sekme daima ilk sırada bulunmalıdır
    const hasPinned = parsed.some((t) => t.id === '/gorevlerim');
    return hasPinned ? parsed : [PINNED_DEFAULT_TAB, ...parsed];
  } catch {
    return [PINNED_DEFAULT_TAB];
  }
}

export function TabProvider({ children }: { children: React.ReactNode }) {
  const loc = useLocation();
  const nav = useNavigate();
  const [tabs, setTabs] = useState<TabItem[]>(loadStoredTabs);
  const [activeTabId, setActiveTabId] = useState<string>(loc.pathname || '/gorevlerim');

  // URL değiştikçe sekmeyi aç veya aktif sekme olarak işaretle
  useEffect(() => {
    const currentPath = loc.pathname;
    if (!currentPath || currentPath === '/' || currentPath === '/giris') return;

    const resolved = resolveRoute(currentPath);
    if (!resolved) return;

    const { route, params } = resolved;
    const tabTitle = typeof route.title === 'function' ? route.title(params) : route.title;
    const tabId = currentPath;

    setTabs((prev) => {
      const existingIdx = prev.findIndex((t) => t.id === tabId);
      let nextTabs: TabItem[];

      if (existingIdx !== -1) {
        // Mevcut sekmeyi güncelle ve son aktivite zamanını yenile
        nextTabs = prev.map((t, idx) =>
          idx === existingIdx
            ? { ...t, lastActiveAt: Date.now(), search: loc.search }
            : t,
        );
      } else {
        // Yeni sekme ekle
        let baseTabs = prev;
        // Limit aşıldıysa en eski inaktif kapatılabilir sekmeyi düşür (LRU)
        const closableCount = baseTabs.filter((t) => t.closable).length;
        if (closableCount >= MAX_TABS) {
          const lruTab = [...baseTabs]
            .filter((t) => t.closable && t.id !== tabId)
            .sort((a, b) => a.lastActiveAt - b.lastActiveAt)[0];
          if (lruTab) {
            baseTabs = baseTabs.filter((t) => t.id !== lruTab.id);
          }
        }

        const newTab: TabItem = {
          id: tabId,
          path: currentPath,
          search: loc.search,
          title: tabTitle,
          icon: route.icon,
          closable: route.closable,
          lastActiveAt: Date.now(),
        };
        nextTabs = [...baseTabs, newTab];
      }

      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(nextTabs));
      } catch {
        // sessiz geç
      }
      return nextTabs;
    });

    setActiveTabId(tabId);
  }, [loc.pathname, loc.search]);

  // Sekmeler arasında geçiş
  const switchToTab = (tabId: string) => {
    const target = tabs.find((t) => t.id === tabId);
    if (!target) return;
    setActiveTabId(tabId);
    nav(target.path + (target.search || ''));
  };

  // Tekil sekme kapatma
  const closeTab = (tabId: string) => {
    const target = tabs.find((t) => t.id === tabId);
    if (!target || !target.closable) return;

    const targetIdx = tabs.findIndex((t) => t.id === tabId);
    const nextTabs = tabs.filter((t) => t.id !== tabId);
    setTabs(nextTabs);
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(nextTabs));
    } catch {
      // sessiz geç
    }

    // Kapatılan sekme aktif sekme idiyse en yakın sekmeye geçiş yap
    if (activeTabId === tabId) {
      const fallbackIdx = Math.max(0, targetIdx - 1);
      const fallbackTab = nextTabs[fallbackIdx] || PINNED_DEFAULT_TAB;
      setActiveTabId(fallbackTab.id);
      nav(fallbackTab.path + (fallbackTab.search || ''));
    }
  };

  // Aktif sekme haricindeki tüm diğer sekmeleri kapat
  const closeOtherTabs = (tabId: string) => {
    const nextTabs = tabs.filter((t) => !t.closable || t.id === tabId);
    setTabs(nextTabs);
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(nextTabs));
    } catch {
      // sessiz geç
    }
    switchToTab(tabId);
  };

  // Tüm sekmeleri kapat ve sabit Görevlerim sekmesine dön
  const closeAllTabs = () => {
    const nextTabs = tabs.filter((t) => !t.closable);
    setTabs(nextTabs);
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(nextTabs));
    } catch {
      // sessiz geç
    }
    const pinned = nextTabs[0] || PINNED_DEFAULT_TAB;
    setActiveTabId(pinned.id);
    nav(pinned.path);
  };

  // Dinamik sekme başlığı güncelleme (örneğin ürün adı yüklendiğinde)
  const setTabTitle = (tabId: string, newTitle: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, title: newTitle } : t)),
    );
  };

  // Klavye kısayolları dinleyicisi (Alt+W ile sekme kapat, Alt+PageUp/Down ile sekme değiştir)
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      // Input veya textarea içindeyse sekme kısayollarını engelleme (Alt tuş kombinasyonları hariç)
      if (e.altKey && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        closeTab(activeTabId);
      } else if (e.altKey && (e.key === 'ArrowRight' || e.key === 'PageDown')) {
        e.preventDefault();
        const curIdx = tabs.findIndex((t) => t.id === activeTabId);
        if (curIdx !== -1 && curIdx < tabs.length - 1) {
          switchToTab(tabs[curIdx + 1].id);
        }
      } else if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'PageUp')) {
        e.preventDefault();
        const curIdx = tabs.findIndex((t) => t.id === activeTabId);
        if (curIdx > 0) {
          switchToTab(tabs[curIdx - 1].id);
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [activeTabId, tabs]);

  const activeTab = useMemo(() => tabs.find((t) => t.id === activeTabId), [tabs, activeTabId]);

  return (
    <TabContext.Provider
      value={{
        tabs,
        activeTabId,
        activeTab,
        switchToTab,
        closeTab,
        closeOtherTabs,
        closeAllTabs,
        setTabTitle,
      }}
    >
      {children}
    </TabContext.Provider>
  );
}
