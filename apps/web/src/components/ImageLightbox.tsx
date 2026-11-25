import { useEffect } from 'react';

export function ImageLightbox({
  src,
  alt,
  onClose,
}: {
  src: string | null;
  alt?: string;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, onClose]);

  if (!src) return null;

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(15, 23, 42, 0.82)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        gap: 12,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          maxWidth: '90vw',
          maxHeight: '85vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <img
          src={src}
          alt={alt || 'Ürün görseli'}
          style={{
            maxWidth: '88vw',
            maxHeight: '78vh',
            objectFit: 'contain',
            background: '#fff',
            borderRadius: 10,
            padding: 8,
            boxShadow: '0 20px 50px rgba(0, 0, 0, 0.45)',
          }}
        />
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            color: '#f8fafc',
            fontSize: 13,
            flexWrap: 'wrap',
            justifyContent: 'center',
          }}
        >
          {alt && <span style={{ fontWeight: 500 }}>{alt}</span>}
          <a
            href={src}
            target="_blank"
            rel="noreferrer"
            style={{ color: '#93c5fd', textDecoration: 'underline' }}
          >
            Yeni Sekmede Aç ↗
          </a>
          <button
            type="button"
            className="sm"
            onClick={onClose}
            style={{ background: '#fff', color: '#0f172a', border: 'none', fontWeight: 600 }}
          >
            ✕ Kapat
          </button>
        </div>
      </div>
    </div>
  );
}
