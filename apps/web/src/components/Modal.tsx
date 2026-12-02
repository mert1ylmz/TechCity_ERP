import React, { useEffect, useId, useRef } from 'react';

interface ModalProps {
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  ariaLabel?: string;
  maxWidth?: number | string;
  width?: number | string;
  style?: React.CSSProperties;
  cardClassName?: string;
  closeButtonLabel?: string;
  showCloseButton?: boolean;
  children: React.ReactNode;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function Modal({
  onClose,
  title,
  subtitle,
  ariaLabel,
  maxWidth,
  width,
  style,
  cardClassName = 'modal-card',
  closeButtonLabel = 'Kapat',
  showCloseButton = true,
  children,
}: ModalProps) {
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const container = containerRef.current;
    if (container) {
      const autoFocusEl = container.querySelector<HTMLElement>('[autofocus]');
      if (autoFocusEl) {
        autoFocusEl.focus();
      } else {
        const firstFocusable = container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        if (firstFocusable) {
          firstFocusable.focus();
        } else {
          container.focus();
        }
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && containerRef.current) {
        const focusables = Array.from(
          containerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);

        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, []);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={containerRef}
        className={cardClassName}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={!title ? ariaLabel : undefined}
        tabIndex={-1}
        style={{
          ...(maxWidth !== undefined ? { maxWidth } : {}),
          ...(width !== undefined ? { width } : {}),
          ...style,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {(title !== undefined || showCloseButton) && (
          <div className="modal-header">
            <div>
              {title !== undefined && (
                <h3 id={titleId} style={{ margin: 0, fontSize: 16 }}>
                  {title}
                </h3>
              )}
              {subtitle && (
                <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                  {subtitle}
                </div>
              )}
            </div>
            {showCloseButton && (
              <button
                type="button"
                className="btn-icon"
                aria-label={closeButtonLabel}
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}
                onClick={onClose}
              >
                ✕
              </button>
            )}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
