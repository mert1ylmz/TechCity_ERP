import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { Modal } from '../components/Modal';
import { IconAlert, IconCheck, IconClose, IconInfo } from '../components/Icons';

export type ToastType = 'success' | 'error' | 'info';

export interface ToastItem {
  id: string;
  type: ToastType;
  message: string;
}

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface UiFeedbackContextValue {
  toast: (message: string, type?: ToastType) => void;
  confirm: (options: ConfirmOptions | string) => Promise<boolean>;
}

const UiFeedbackContext = createContext<UiFeedbackContextValue | null>(null);

export function UiFeedbackProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const recentToastRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const [confirmState, setConfirmState] = useState<{
    options: ConfirmOptions;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, type: ToastType = 'info') => {
      const clean = message.trim();
      if (!clean) return;
      const now = Date.now();
      if (recentToastRef.current.text === clean && now - recentToastRef.current.at < 2200) {
        return;
      }
      recentToastRef.current = { text: clean, at: now };
      const id = `${now}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, type, message: clean }]);
      window.setTimeout(() => removeToast(id), type === 'error' ? 5500 : 4000);
    },
    [removeToast],
  );

  const confirm = useCallback((raw: ConfirmOptions | string): Promise<boolean> => {
    const options: ConfirmOptions = typeof raw === 'string' ? { message: raw } : raw;
    return new Promise<boolean>((resolve) => {
      setConfirmState({ options, resolve });
    });
  }, []);

  const closeConfirm = (result: boolean) => {
    if (!confirmState) return;
    const { resolve } = confirmState;
    setConfirmState(null);
    resolve(result);
  };

  return (
    <UiFeedbackContext.Provider value={{ toast, confirm }}>
      {children}

      {toasts.length > 0 && (
        <div className="erp-toast-container" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`erp-toast erp-toast-${t.type}`}>
              <span className="erp-toast-icon">
                {t.type === 'success' ? (
                  <IconCheck size={16} />
                ) : t.type === 'error' ? (
                  <IconAlert size={16} />
                ) : (
                  <IconInfo size={16} />
                )}
              </span>
              <div className="erp-toast-message">{t.message}</div>
              <button
                type="button"
                className="erp-toast-close"
                onClick={() => removeToast(t.id)}
                aria-label="Bildirimi kapat"
              >
                <IconClose size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {confirmState && (
        <Modal
          onClose={() => closeConfirm(false)}
          title={confirmState.options.title ?? (confirmState.options.danger ? 'İşlemi Onaylayın' : 'Onay Gerekiyor')}
          maxWidth={450}
          closeButtonLabel="Onay penceresini kapat"
        >
          <p className="confirm-message">{confirmState.options.message}</p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={() => closeConfirm(false)}>
              {confirmState.options.cancelLabel ?? 'Vazgeç'}
            </button>
            <button
              type="button"
              autoFocus
              className={confirmState.options.danger ? 'btn danger' : 'btn primary'}
              onClick={() => closeConfirm(true)}
            >
              {confirmState.options.confirmLabel ?? 'Onayla'}
            </button>
          </div>
        </Modal>
      )}
    </UiFeedbackContext.Provider>
  );
}

export function useUiFeedback(): UiFeedbackContextValue {
  const ctx = useContext(UiFeedbackContext);
  if (!ctx) {
    throw new Error('useUiFeedback must be used within UiFeedbackProvider');
  }
  return ctx;
}
