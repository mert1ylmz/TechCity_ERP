import { useEffect, useMemo, useRef, useState } from 'react';
import { CategoryNode } from '../types';
import { buildCategorySelectOptions } from './CategoryPath';

function foldTr(s: string): string {
  return s
    .toLocaleLowerCase('tr-TR')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');
}

function filterAndRankCategoryOptions(
  options: { id: string; label: string }[],
  rawQuery: string,
  limit = 100,
): { id: string; label: string }[] {
  const q = rawQuery.trim().toLocaleLowerCase('tr-TR');
  if (!q) return options.slice(0, limit);

  const qFold = foldTr(q);
  const tokens = q.split(/[\s>›/]+/).filter(Boolean);
  const tokensFold = qFold.split(/[\s>›/]+/).filter(Boolean);

  const scored: { opt: { id: string; label: string }; score: number }[] = [];
  for (const opt of options) {
    const hay = opt.label.toLocaleLowerCase('tr-TR');
    const hayFold = foldTr(opt.label);
    const matchesAll =
      tokens.every((t) => hay.includes(t)) || tokensFold.every((t) => hayFold.includes(t));
    if (!matchesAll) continue;

    // En son dal (leaf) eşleşmelerini en üste çıkar
    const parts = opt.label.split('›').map((p) => p.trim());
    const leaf = (parts[parts.length - 1] ?? '').toLocaleLowerCase('tr-TR');
    const leafFold = foldTr(leaf);

    let score = 1;
    if (leaf === q || leafFold === qFold) {
      score = 5;
    } else if (
      leaf.startsWith(q) ||
      leafFold.startsWith(qFold) ||
      leaf.split(/\s+/).some((w) => w.startsWith(q)) ||
      leafFold.split(/\s+/).some((w) => w.startsWith(qFold))
    ) {
      score = 4;
    } else if (tokens.every((t) => leaf.includes(t)) || tokensFold.every((t) => leafFold.includes(t))) {
      score = 3;
    } else if (tokens.some((t) => leaf.includes(t)) || tokensFold.some((t) => leafFold.includes(t))) {
      score = 2;
    }

    scored.push({ opt, score });
  }

  scored.sort((a, b) => b.score - a.score || a.opt.label.length - b.opt.label.length);
  return scored.slice(0, limit).map((s) => s.opt);
}

interface SearchableCategorySelectProps {
  categories: CategoryNode[];
  value: string;
  onChange: (categoryId: string) => void;
  disabled?: boolean;
  inlineLabel?: string;
  compact?: boolean;
}

export function SearchableCategorySelect({
  categories,
  value,
  onChange,
  disabled = false,
  inlineLabel,
  compact = false,
}: SearchableCategorySelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const options = useMemo(() => buildCategorySelectOptions(categories), [categories]);
  const selectedLabel = useMemo(
    () => options.find((o) => o.id === value)?.label ?? inlineLabel ?? 'Kategori seçin',
    [options, value, inlineLabel],
  );

  const filtered = useMemo(() => filterAndRankCategoryOptions(options, query), [options, query]);

  useEffect(() => {
    if (!open) return;
    setTimeout(() => inputRef.current?.focus(), 0);
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleSelect = (id: string) => {
    setOpen(false);
    setQuery('');
    if (id !== value) onChange(id);
  };

  return (
    <div
      ref={containerRef}
      style={{ position: 'relative', display: compact ? 'inline-block' : 'block', width: compact ? 'auto' : '100%' }}
    >
      {compact ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          title="Kategoriyi değiştirmek için tıklayın"
          style={{
            background: 'var(--surface-subtle, rgba(148,163,184,0.12))',
            border: '1px solid var(--border)',
            borderRadius: 6,
            padding: '2px 8px',
            fontSize: 'inherit',
            color: 'inherit',
            cursor: disabled ? 'default' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
        >
          <span>{selectedLabel}</span>
          {!disabled && <span style={{ fontSize: 10, opacity: 0.7 }}>▾</span>}
        </button>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          style={{
            width: '100%',
            textAlign: 'left',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            padding: '7px 10px',
            border: '1px solid var(--border)',
            borderRadius: 6,
            background: 'var(--input-bg, var(--card))',
            color: 'var(--text)',
            cursor: disabled ? 'not-allowed' : 'pointer',
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selectedLabel}</span>
          <span style={{ fontSize: 11, opacity: 0.7 }}>▾</span>
        </button>
      )}

      {open && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            zIndex: 1200,
            minWidth: compact ? 360 : '100%',
            maxWidth: 'min(480px, 90vw)',
            background: 'var(--card, #fff)',
            border: '1px solid var(--border-strong, var(--border))',
            borderRadius: 8,
            boxShadow: '0 10px 28px rgba(0,0,0,0.18)',
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Kategori ara (harf yazın)…"
            style={{ width: '100%', padding: '6px 8px', fontSize: 13 }}
          />
          <div style={{ maxHeight: 260, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
            {filtered.length === 0 ? (
              <div className="muted" style={{ padding: '8px 6px', fontSize: 12.5 }}>
                Eşleşen kategori bulunamadı.
              </div>
            ) : (
              filtered.map((opt) => {
                const isSelected = opt.id === value;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelect(opt.id)}
                    style={{
                      textAlign: 'left',
                      padding: '6px 8px',
                      borderRadius: 5,
                      border: 'none',
                      background: isSelected ? 'var(--primary-soft, #dbeafe)' : 'transparent',
                      color: isSelected ? 'var(--primary, #1d4ed8)' : 'var(--text)',
                      fontWeight: isSelected ? 600 : 400,
                      fontSize: 12.5,
                      cursor: 'pointer',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface SearchableCategoryPathInputProps {
  categories: CategoryNode[];
  value: string;
  onChange: (nextPathStr: string) => void;
  placeholder?: string;
}

/**
 * Excel içe aktarım önizlemesindeki "Kategori Yolu" alanı için aranabilir combobox:
 * Odaklanıldığında veya her harf yazıldığında kategori ağacını filtreler; listeden seçilebilir veya serbest yol yazılabilir.
 */
export function SearchableCategoryPathInput({
  categories,
  value,
  onChange,
  placeholder = 'Kategori ara veya › ile ayırarak yazın…',
}: SearchableCategoryPathInputProps) {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  const options = useMemo(() => buildCategorySelectOptions(categories), [categories]);

  const filtered = useMemo(() => filterAndRankCategoryOptions(options, filterText), [options, filterText]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} style={{ position: 'relative', width: '100%' }}>
      <input
        value={value}
        placeholder={placeholder}
        onFocus={() => {
          setFilterText('');
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          const next = e.target.value;
          setFilterText(next);
          setOpen(true);
          onChange(next);
        }}
      />
      {open && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            zIndex: 1300,
            background: 'var(--card, #fff)',
            border: '1px solid var(--border-strong, var(--border))',
            borderRadius: 8,
            boxShadow: '0 10px 28px rgba(0,0,0,0.18)',
            padding: 6,
            maxHeight: 240,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {filtered.length === 0 ? (
            <div className="muted" style={{ padding: '6px 8px', fontSize: 12 }}>
              Mevcut kategorilerde eşleşme yok — yazdığınız yol yeni kategori olarak oluşturulacaktır.
            </div>
          ) : (
            filtered.map((opt) => {
              const isSelected = opt.label === value;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChange(opt.label);
                    setFilterText('');
                    setOpen(false);
                  }}
                  style={{
                    textAlign: 'left',
                    padding: '6px 8px',
                    borderRadius: 5,
                    border: 'none',
                    background: isSelected ? 'var(--primary-soft, #dbeafe)' : 'transparent',
                    color: isSelected ? 'var(--primary, #1d4ed8)' : 'var(--text)',
                    fontWeight: isSelected ? 600 : 400,
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
