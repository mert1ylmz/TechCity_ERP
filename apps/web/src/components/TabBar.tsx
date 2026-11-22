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

  return (
    <div className="erp-tab-bar" role="tablist" aria-label="Açık Sayfa Sekmeleri">
      <div className="erp-tab-list" ref={listRef}>
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              className={`erp-tab-item ${isActive ? 'active' : ''}`}
              onClick={() => switchToTab(tab.id)}
              onAuxClick={(e) => handleAuxClick(e, tab.id, tab.closable)}
              title={`${tab.title} (${tab.path})`}
            >
              <span className="erp-tab-icon" aria-hidden="true">
                {tab.icon}
              </span>
              <span className="erp-tab-title">{tab.title}</span>
              {tab.closable ? (
                <span
                  role="button"
                  tabIndex={0}
                  className="erp-tab-close"
                  aria-label={`${tab.title} sekmesini kapat`}
                  title="Kapat (Alt+W / Orta Tuş)"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.stopPropagation();
                      closeTab(tab.id);
                    }
                  }}
                >
                  ✕
                </span>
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
