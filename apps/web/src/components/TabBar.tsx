import React, { useEffect, useRef, useState } from 'react';
import { useTabs } from '../context/TabContext';

export function TabBar() {
  const {
    tabs,
    recentTabs,
    dirtyTabs,
    activeTabId,
    switchToTab,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    reopenRecentTab,
  } = useTabs();
  const listRef = useRef<HTMLDivElement>(null);
  const recentRef = useRef<HTMLDivElement>(null);
  const [recentOpen, setRecentOpen] = useState(false);

  const closableTabs = tabs.filter((t) => t.closable);

  useEffect(() => {
    if (!recentOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (recentRef.current && !recentRef.current.contains(e.target as Node)) {
        setRecentOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRecentOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [recentOpen]);

  const handleAuxClick = (e: React.MouseEvent, tabId: string, closable: boolean) => {
    if (e.button === 1 && closable) {
      e.preventDefault();
      closeTab(tabId);
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, index: number) => {
    let targetIndex: number | null = null;
    if (e.key === 'ArrowRight') {
      targetIndex = (index + 1) % tabs.length;
    } else if (e.key === 'ArrowLeft') {
      targetIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (e.key === 'Home') {
      targetIndex = 0;
    } else if (e.key === 'End') {
      targetIndex = tabs.length - 1;
    }

    if (targetIndex !== null) {
      e.preventDefault();
      const targetTab = tabs[targetIndex];
      if (targetTab) {
        switchToTab(targetTab.id);
        const tabButtons = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
        tabButtons?.[targetIndex]?.focus();
      }
    }
  };

  return (
    <div className="erp-tab-bar">
      <div className="erp-tab-list" ref={listRef} role="tablist" aria-label="Açık Sayfa Sekmeleri">
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTabId;
          const isDirty = !!dirtyTabs[tab.id];
          return (
            <div
              key={tab.id}
              className={`erp-tab-item ${isActive ? 'active' : ''}`}
              onAuxClick={(e) => handleAuxClick(e, tab.id, tab.closable)}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                className="erp-tab-trigger"
                onClick={() => switchToTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
                title={`${tab.title}${isDirty ? ' · Kaydedilmemiş değişiklikler var' : ''} (${tab.path})`}
              >
                <span className="erp-tab-icon" aria-hidden="true">
                  {tab.icon}
                </span>
                <span className="erp-tab-title">{tab.title}</span>
                {isDirty && (
                  <span
                    className="erp-tab-dirty-dot"
                    title="Kaydedilmemiş değişiklikler var"
                    aria-label="Kaydedilmemiş değişiklikler"
                  />
                )}
              </button>
              {tab.closable ? (
                <button
                  type="button"
                  className="erp-tab-close"
                  aria-label={`${tab.title} sekmesini kapat`}
                  title="Kapat (Alt+W / Orta Tuş)"
                  onClick={() => closeTab(tab.id)}
                >
                  ✕
                </button>
              ) : (
                <span className="erp-tab-pinned-dot" title="Sabit Sekme" aria-hidden="true" />
              )}
            </div>
          );
        })}
      </div>

      <div className="erp-tab-actions">
        {recentTabs.length > 0 && (
          <div className="erp-recent-wrap" ref={recentRef}>
            <button
              type="button"
              className="erp-tab-btn-action"
              aria-expanded={recentOpen}
              aria-haspopup="menu"
              onClick={() => setRecentOpen((v) => !v)}
              title="Son kapatılan sekmeleri hızlıca yeniden aç"
            >
              Son Çalışılanlar ({recentTabs.length})
            </button>
            {recentOpen && (
              <div className="erp-recent-menu" role="menu" aria-label="Son Çalışılan Sekmeler">
                <div className="erp-recent-menu-header">Son Kapatılan Sekmeler</div>
                {recentTabs.map((item) => (
                  <button
                    key={`${item.id}-${item.closedAt}`}
                    type="button"
                    role="menuitem"
                    className="erp-recent-item"
                    onClick={() => {
                      setRecentOpen(false);
                      reopenRecentTab(item);
                    }}
                  >
                    <span aria-hidden="true">{item.icon}</span>
                    <span className="erp-recent-item-title">{item.title}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <span className="erp-tab-badge" title="Açık sekme sayısı / maksimum sınır">
          {tabs.length} / 10
        </span>

        {closableTabs.length > 1 && (
          <button
            type="button"
            className="erp-tab-btn-action"
            onClick={() => closeOtherTabs(activeTabId)}
            title="Aktif sekme dışındaki tüm sekmeleri kapat"
          >
            Diğerlerini Kapat
          </button>
        )}

        {closableTabs.length > 0 && (
          <button
            type="button"
            className="erp-tab-btn-action"
            onClick={closeAllTabs}
            title="Tüm sekmeleri kapat ve Görevlerime dön"
          >
            Tümünü Kapat
          </button>
        )}
      </div>
    </div>
  );
}
