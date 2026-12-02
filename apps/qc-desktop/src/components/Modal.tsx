import React, { useEffect, useId, useRef } from 'react';
import { IconClose } from './Icons';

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
  closeDisabled?: boolean;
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
  closeButtonLabel = 'Pencereyi kapat',
  showCloseButton = true,
  closeDisabled = false,
  children,
}: ModalProps) {
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeDisabledRef = useRef(closeDisabled);
  closeDisabledRef.current = closeDisabled;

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
        if (!closeDisabledRef.current) {
          onCloseRef.current();
        }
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
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!closeDisabled) onClose();
      }}
    >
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
            <div className="modal-title-group">
              {title !== undefined && (
                <h2 id={titleId} className="modal-title">
                  {title}
                </h2>
              )}
              {subtitle && <div className="modal-subtitle">{subtitle}</div>}
            </div>
            {showCloseButton && (
              <button
                type="button"
                className="btn-icon"
                aria-label={closeButtonLabel}
                disabled={closeDisabled}
                onClick={onClose}
              >
                <IconClose size={18} />
              </button>
            )}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
