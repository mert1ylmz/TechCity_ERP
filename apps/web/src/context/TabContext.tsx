import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';
import { useUiFeedback } from './UiFeedbackContext';

export interface TabItem {
  id: string; // Benzersiz kimlik (örn. '/urunler/123' veya '/excel-aktarim')
  path: string; // Pathname
  search?: string; // Query string (opsiyonel)
  title: string; // Kullanıcı dostu sekme başlığı
  icon: string; // Sekme ikonu / simgesi
  closable: boolean; // false ise 'Görevlerim' gibi sabit sekmedir
  lastActiveAt: number; // En son aktif olma zamanı (LRU yönetimi için)
}

export interface RecentTabEntry {
  id: string;
  path: string;
  search?: string;
  title: string;
  icon: string;
  closedAt: number;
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
  { pattern: '/fiziksel-magaza', title: 'Fiziksel Mağaza', icon: '🏪', closable: true },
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
  recentTabs: RecentTabEntry[];
  dirtyTabs: Record<string, boolean>;
  activeTabId: string;
  activeTab: TabItem | undefined;
  switchToTab: (tabId: string) => void;
  closeTab: (tabId: string) => void;
  closeOtherTabs: (tabId: string) => void;
  closeAllTabs: () => void;
  setTabTitle: (tabId: string, newTitle: string) => void;
  setTabDirty: (tabId: string, dirty: boolean) => void;
  reopenRecentTab: (entry: RecentTabEntry) => void;
}

const TabContext = createContext<TabContextType | null>(null);

export const TabItemContext = createContext<{
  tabId: string;
  isActive: boolean;
  path: string;
  setTitle: (title: string) => void;
  setDirty: (dirty: boolean) => void;
}>({
  tabId: '',
  isActive: true,
  path: '',
  setTitle: () => {},
  setDirty: () => {},
});

export const useTabItem = () => useContext(TabItemContext);

export const useTabs = () => {
  const ctx = useContext(TabContext);
  if (!ctx) throw new Error('useTabs TabProvider içinde kullanılmalıdır');
  return ctx;
};

const STORAGE_KEY = 'tc_erp_tabs_v1';
const RECENT_STORAGE_KEY = 'tc_erp_recent_tabs_v1';
const MAX_TABS = 10; // Bellek optimizasyonu: en fazla 10 açık sekme
const MAX_RECENT_TABS = 8;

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
    const hasPinned = parsed.some((t) => t.id === '/gorevlerim');
    return hasPinned ? parsed : [PINNED_DEFAULT_TAB, ...parsed];
  } catch {
    return [PINNED_DEFAULT_TAB];
  }
}

function loadRecentTabs(): RecentTabEntry[] {
  try {
    const raw = sessionStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentTabEntry[];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT_TABS) : [];
  } catch {
    return [];
  }
}

export function TabProvider({ children }: { children: React.ReactNode }) {
  const loc = useLocation();
  const nav = useNavigate();
  const { confirm } = useUiFeedback();
  const [tabs, setTabs] = useState<TabItem[]>(loadStoredTabs);
  const [recentTabs, setRecentTabs] = useState<RecentTabEntry[]>(loadRecentTabs);
  const [dirtyTabs, setDirtyTabs] = useState<Record<string, boolean>>({});
  const [activeTabId, setActiveTabId] = useState<string>(loc.pathname || '/gorevlerim');

  const pushRecentTabs = useCallback((closedItems: TabItem[]) => {
    const closables = closedItems.filter((t) => t.closable);
    if (closables.length === 0) return;
    setRecentTabs((prev) => {
      const now = Date.now();
      const incoming: RecentTabEntry[] = closables.map((t) => ({
        id: t.id,
        path: t.path,
        search: t.search,
        title: t.title,
        icon: t.icon,
        closedAt: now,
      }));
      const incomingIds = new Set(incoming.map((x) => x.id));
      const merged = [...incoming, ...prev.filter((x) => !incomingIds.has(x.id))].slice(0, MAX_RECENT_TABS);
      try {
        sessionStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(merged));
      } catch {
        // sessiz geç
      }
      return merged;
    });
  }, []);

  // Tarayıcı kapatma / yenileme koruması (herhangi bir sekmede kaydedilmemiş değişiklik varsa)
  useEffect(() => {
    const hasDirty = Object.values(dirtyTabs).some(Boolean);
    if (!hasDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirtyTabs]);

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
        nextTabs = prev.map((t, idx) =>
          idx === existingIdx
            ? { ...t, lastActiveAt: Date.now(), search: loc.search }
            : t,
        );
      } else {
        let baseTabs = prev;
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

  const switchToTab = useCallback(
    (tabId: string) => {
      const target = tabs.find((t) => t.id === tabId);
      if (!target) return;
      setActiveTabId(tabId);
      nav(target.path + (target.search || ''));
    },
    [tabs, nav],
  );

  const setTabDirty = useCallback((tabId: string, dirty: boolean) => {
    setDirtyTabs((prev) => {
      if (!!prev[tabId] === dirty) return prev;
      const next = { ...prev };
      if (dirty) next[tabId] = true;
      else delete next[tabId];
      return next;
    });
  }, []);

  const closeTab = useCallback(
    async (tabId: string) => {
      const target = tabs.find((t) => t.id === tabId);
      if (!target || !target.closable) return;

      if (dirtyTabs[tabId]) {
        const ok = await confirm({
          title: 'Kaydedilmemiş Değişiklikler',
          message: `"${target.title}" sekmesinde kaydedilmemiş değişiklikler var. Sekmeyi kapatmak istediğinizden emin misiniz?`,
          confirmLabel: 'Yine de Kapat',
          cancelLabel: 'Sekmede Kal',
          danger: true,
        });
        if (!ok) return;
      }

      const targetIdx = tabs.findIndex((t) => t.id === tabId);
      const nextTabs = tabs.filter((t) => t.id !== tabId);
      setTabs(nextTabs);
      setTabDirty(tabId, false);
      pushRecentTabs([target]);

      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(nextTabs));
      } catch {
        // sessiz geç
      }

      if (activeTabId === tabId) {
        const fallbackIdx = Math.max(0, targetIdx - 1);
        const fallbackTab = nextTabs[fallbackIdx] || PINNED_DEFAULT_TAB;
        setActiveTabId(fallbackTab.id);
        nav(fallbackTab.path + (fallbackTab.search || ''));
      }
    },
    [tabs, dirtyTabs, confirm, setTabDirty, pushRecentTabs, activeTabId, nav],
  );

  const closeOtherTabs = useCallback(
    async (tabId: string) => {
      const closing = tabs.filter((t) => t.closable && t.id !== tabId);
      const dirtyClosing = closing.filter((t) => dirtyTabs[t.id]);
      if (dirtyClosing.length > 0) {
        const ok = await confirm({
          title: 'Kaydedilmemiş Değişiklikler',
          message: `${dirtyClosing.length} sekmede kaydedilmemiş değişiklikler var. Diğer sekmeleri kapatmak istediğinizden emin misiniz?`,
          confirmLabel: 'Yine de Kapat',
          cancelLabel: 'Vazgeç',
          danger: true,
        });
        if (!ok) return;
      }

      const nextTabs = tabs.filter((t) => !t.closable || t.id === tabId);
      setTabs(nextTabs);
      closing.forEach((t) => setTabDirty(t.id, false));
      pushRecentTabs(closing);

      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(nextTabs));
      } catch {
        // sessiz geç
      }
      switchToTab(tabId);
    },
    [tabs, dirtyTabs, confirm, setTabDirty, pushRecentTabs, switchToTab],
  );

  const closeAllTabs = useCallback(async () => {
    const closing = tabs.filter((t) => t.closable);
    const dirtyClosing = closing.filter((t) => dirtyTabs[t.id]);
    if (dirtyClosing.length > 0) {
      const ok = await confirm({
        title: 'Kaydedilmemiş Değişiklikler',
        message: `${dirtyClosing.length} sekmede kaydedilmemiş değişiklikler var. Tüm sekmeleri kapatmak istediğinizden emin misiniz?`,
        confirmLabel: 'Tümünü Kapat',
        cancelLabel: 'Vazgeç',
        danger: true,
      });
      if (!ok) return;
    }

    const nextTabs = tabs.filter((t) => !t.closable);
    setTabs(nextTabs);
    closing.forEach((t) => setTabDirty(t.id, false));
    pushRecentTabs(closing);

    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(nextTabs));
    } catch {
      // sessiz geç
    }
    const pinned = nextTabs[0] || PINNED_DEFAULT_TAB;
    setActiveTabId(pinned.id);
    nav(pinned.path);
  }, [tabs, dirtyTabs, confirm, setTabDirty, pushRecentTabs, nav]);

  const setTabTitle = useCallback((tabId: string, newTitle: string) => {
    const clean = newTitle.trim();
    if (!clean) return;
    setTabs((prev) => {
      let changed = false;
      const next = prev.map((t) => {
        if (t.id === tabId && t.title !== clean) {
          changed = true;
          return { ...t, title: clean };
        }
        return t;
      });
      if (!changed) return prev;
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // sessiz geç
      }
      return next;
    });
  }, []);

  const reopenRecentTab = useCallback(
    (entry: RecentTabEntry) => {
      setRecentTabs((prev) => {
        const next = prev.filter((x) => x.id !== entry.id);
        try {
          sessionStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // sessiz geç
        }
        return next;
      });
      nav(entry.path + (entry.search || ''));
    },
    [nav],
  );

  // Klavye kısayolları dinleyicisi (Alt+W ile sekme kapat, Alt+PageUp/Down ile sekme değiştir)
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        void closeTab(activeTabId);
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
  }, [activeTabId, tabs, closeTab, switchToTab]);

  const activeTab = useMemo(() => tabs.find((t) => t.id === activeTabId), [tabs, activeTabId]);

  return (
    <TabContext.Provider
      value={{
        tabs,
        recentTabs,
        dirtyTabs,
        activeTabId,
        activeTab,
        switchToTab,
        closeTab,
        closeOtherTabs,
        closeAllTabs,
        setTabTitle,
        setTabDirty,
        reopenRecentTab,
      }}
    >
      {children}
    </TabContext.Provider>
  );
}
