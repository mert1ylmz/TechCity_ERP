import React from 'react';

interface BulkActionBarProps {
  selectedCount: number;
  entityLabel?: string;
  onClear: () => void;
  children: React.ReactNode;
}

export function BulkActionBar({
  selectedCount,
  entityLabel = 'kayıt',
  onClear,
  children,
}: BulkActionBarProps) {
  if (selectedCount <= 0) return null;

  return (
    <div className="bulk-action-bar" role="region" aria-label="Toplu İşlem Çubuğu">
      <div className="bulk-count">
        <span>
          {selectedCount} {entityLabel} seçildi
        </span>
        <button
          type="button"
          className="sm"
          onClick={onClear}
          style={{
            background: 'rgba(255, 255, 255, 0.12)',
            color: '#fff',
            borderColor: 'rgba(255, 255, 255, 0.25)',
          }}
        >
          Seçimi Temizle
        </button>
      </div>
      <div className="bulk-actions">{children}</div>
    </div>
  );
}
