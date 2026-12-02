import React, { useRef } from 'react';
import { useTabs } from '../context/TabContext';

export function TabBar() {
  const { tabs, activeTabId, switchToTab, closeTab, closeOtherTabs, closeAllTabs } = useTabs();
  const listRef = useRef<HTMLDivElement>(null);

  const closableTabs = tabs.filter((t) => t.closable);

  const handleAuxClick = (e: React.MouseEvent, tabId: string, closable: boolean) => {
    // Fare orta tuşu (tekerlek) ile tıklandığında sekmeyi kapat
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
                title={`${tab.title} (${tab.path})`}
              >
                <span className="erp-tab-icon" aria-hidden="true">
                  {tab.icon}
                </span>
                <span className="erp-tab-title">{tab.title}</span>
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
