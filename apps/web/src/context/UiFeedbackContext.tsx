import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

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

export interface PromptOptions {
  title?: string;
  message: string;
  placeholder?: string;
  defaultValue?: string;
  minLength?: number;
  required?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface UiFeedbackContextValue {
  toast: (message: string, type?: ToastType) => void;
  confirm: (options: ConfirmOptions | string) => Promise<boolean>;
  prompt: (options: PromptOptions | string, defaultValue?: string) => Promise<string | null>;
}

const UiFeedbackContext = createContext<UiFeedbackContextValue | null>(null);

export function UiFeedbackProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const recentToastRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });

  const [confirmState, setConfirmState] = useState<{
    options: ConfirmOptions;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const [promptState, setPromptState] = useState<{
    options: PromptOptions;
    resolve: (val: string | null) => void;
  } | null>(null);
  const [promptValue, setPromptValue] = useState('');
  const [promptError, setPromptError] = useState('');

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, type: ToastType = 'info') => {
      const clean = message.trim();
      if (!clean) return;
      const now = Date.now();
      if (recentToastRef.current.text === clean && now - recentToastRef.current.at < 2500) {
        return;
      }
      recentToastRef.current = { text: clean, at: now };
      const id = `${now}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, type, message: clean }]);
      window.setTimeout(() => removeToast(id), type === 'error' ? 5500 : 4000);
    },
    [removeToast],
  );

  // Sayfalardaki mevcut .error ve .success mesajlarını otomatik olarak sağ üst Toast bildirimine yansıtır
  useEffect(() => {
    const seenWeak = new WeakMap<Element, string>();
    const observer = new MutationObserver(() => {
      const activePanel = document.querySelector('.tab-workspace-panel.active') ?? document.body;
      const nodes = activePanel.querySelectorAll('.error, .success');
      nodes.forEach((el) => {
        const text = (el.textContent ?? '').trim();
        if (!text) return;
        if (seenWeak.get(el) === text) return;
        seenWeak.set(el, text);
        const isErr = el.classList.contains('error');
        toast(text, isErr ? 'error' : 'success');
      });
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [toast]);

  const confirm = useCallback((raw: ConfirmOptions | string): Promise<boolean> => {
    const options: ConfirmOptions = typeof raw === 'string' ? { message: raw } : raw;
    return new Promise<boolean>((resolve) => {
      setConfirmState({ options, resolve });
    });
  }, []);

  const prompt = useCallback((raw: PromptOptions | string, defaultValue = ''): Promise<string | null> => {
    const options: PromptOptions =
      typeof raw === 'string' ? { message: raw, defaultValue } : { defaultValue, ...raw };
    return new Promise<string | null>((resolve) => {
      setPromptValue(options.defaultValue ?? '');
      setPromptError('');
      setPromptState({ options, resolve });
    });
  }, []);

  const closeConfirm = (result: boolean) => {
    if (!confirmState) return;
    const { resolve } = confirmState;
    setConfirmState(null);
    resolve(result);
  };

  const submitPrompt = (e: React.FormEvent) => {
    e.preventDefault();
    if (!promptState) return;
    const trimmed = promptValue.trim();
    const minLen = promptState.options.minLength ?? (promptState.options.required ? 1 : 0);
    if (minLen > 0 && trimmed.length < minLen) {
      setPromptError(`Lütfen en az ${minLen} karakter girin.`);
      return;
    }
    const { resolve } = promptState;
    setPromptState(null);
    resolve(promptValue);
  };

  const cancelPrompt = () => {
    if (!promptState) return;
    const { resolve } = promptState;
    setPromptState(null);
    resolve(null);
  };

  // Açık onay veya metin giriş modalında Escape ile kapatma
  useEffect(() => {
    if (!confirmState && !promptState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (promptState) {
        const { resolve } = promptState;
        setPromptState(null);
        resolve(null);
      } else if (confirmState) {
        const { resolve } = confirmState;
        setConfirmState(null);
        resolve(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmState, promptState]);

  return (
    <UiFeedbackContext.Provider value={{ toast, confirm, prompt }}>
      {children}

      {/* Sağ Üst Yüzen Toast Bildirim Yığını */}
      {toasts.length > 0 && (
        <div className="erp-toast-container" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`erp-toast erp-toast-${t.type}`}>
              <span className="erp-toast-icon">
                {t.type === 'success' ? '✓' : t.type === 'error' ? '⚠️' : 'ℹ️'}
              </span>
              <div className="erp-toast-message">{t.message}</div>
              <button
                type="button"
                className="erp-toast-close"
                onClick={() => removeToast(t.id)}
                aria-label="Bildirimi kapat"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Kurumsal Onay (Confirm) Modalı */}
      {confirmState && (
        <div className="modal-backdrop" onClick={() => closeConfirm(false)}>
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 460 }}
            role="dialog"
            aria-modal="true"
          >
            <div className="modal-header">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {confirmState.options.title ?? (confirmState.options.danger ? '⚠️ İşlemi Onaylayın' : 'Onay Gerekiyor')}
              </h3>
              <button
                type="button"
                className="btn-icon"
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}
                onClick={() => closeConfirm(false)}
              >
                ✕
              </button>
            </div>
            <div
              style={{
                marginTop: 12,
                marginBottom: 20,
                fontSize: 13.5,
                lineHeight: 1.55,
                color: 'var(--text)',
                whiteSpace: 'pre-line',
              }}
            >
              {confirmState.options.message}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => closeConfirm(false)}>
                {confirmState.options.cancelLabel ?? 'Vazgeç'}
              </button>
              <button
                type="button"
                autoFocus
                className={confirmState.options.danger ? 'danger' : 'primary'}
                style={
                  confirmState.options.danger
                    ? { background: 'var(--danger)', color: '#fff', borderColor: 'var(--danger)' }
                    : undefined
                }
                onClick={() => closeConfirm(true)}
              >
                {confirmState.options.confirmLabel ?? 'Onayla'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Kurumsal Metin Giriş (Prompt) Modalı */}
      {promptState && (
        <div className="modal-backdrop" onClick={cancelPrompt}>
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 480 }}
            role="dialog"
            aria-modal="true"
          >
            <div className="modal-header">
              <h3 style={{ margin: 0, fontSize: 16 }}>{promptState.options.title ?? 'Açıklama / Neden Girin'}</h3>
              <button
                type="button"
                className="btn-icon"
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}
                onClick={cancelPrompt}
              >
                ✕
              </button>
            </div>
            <form onSubmit={submitPrompt} style={{ marginTop: 12 }}>
              <div
                style={{
                  marginBottom: 10,
                  fontSize: 13.5,
                  lineHeight: 1.5,
                  color: 'var(--text)',
                  whiteSpace: 'pre-line',
                }}
              >
                {promptState.options.message}
              </div>
              <textarea
                autoFocus
                rows={3}
                value={promptValue}
                onChange={(e) => {
                  setPromptValue(e.target.value);
                  if (promptError) setPromptError('');
                }}
                placeholder={promptState.options.placeholder ?? 'Açıklamanızı buraya yazın…'}
                style={{ width: '100%', fontSize: 13.5, padding: '8px 10px', resize: 'vertical' }}
              />
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginTop: 4,
                  marginBottom: 14,
                  fontSize: 12,
                }}
              >
                <span style={{ color: 'var(--danger)' }}>{promptError}</span>
                {promptState.options.minLength ? (
                  <span className="muted">
                    {promptValue.trim().length} / en az {promptState.options.minLength} karakter
                  </span>
                ) : null}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" onClick={cancelPrompt}>
                  {promptState.options.cancelLabel ?? 'Vazgeç'}
                </button>
                <button
                  type="submit"
                  className={promptState.options.danger ? 'danger' : 'primary'}
                  style={
                    promptState.options.danger
                      ? { background: 'var(--danger)', color: '#fff', borderColor: 'var(--danger)' }
                      : undefined
                  }
                >
                  {promptState.options.confirmLabel ?? 'Kaydet & Gönder'}
                </button>
              </div>
            </form>
          </div>
        </div>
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
