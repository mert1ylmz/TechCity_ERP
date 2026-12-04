import { FormEvent, useEffect, useRef, useState } from 'react';

export interface ScanFeedback {
  tone: 'ok' | 'warn' | 'error';
  text: string;
}

/**
 * Barkod okuyucu dostu okutma kutusu: Enter ile gönderir, kutuyu temizler ve odakta tutar.
 */
export function ScanBox({
  id,
  label,
  placeholder = 'ERP seri etiketini okutun ve Enter’a basın',
  disabled,
  pending,
  feedback,
  onScan,
}: {
  id: string;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  pending?: boolean;
  feedback?: ScanFeedback | null;
  onScan: (code: string) => void;
}) {
  const [value, setValue] = useState('');
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!pending && !disabled) ref.current?.focus();
  }, [pending, disabled, feedback]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const code = value.trim();
    if (!code || disabled) return;
    onScan(code);
    setValue('');
  };

  return (
    <form onSubmit={submit} className="scan-box">
      <label htmlFor={id}>{label}</label>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          ref={ref}
          id={id}
          autoComplete="off"
          inputMode="text"
          placeholder={placeholder}
          disabled={disabled}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          style={{ flex: 1, fontSize: 15 }}
        />
        <button type="submit" className="primary" disabled={disabled || pending || !value.trim()}>
          Okut
        </button>
      </div>
      {feedback && (
        <div className={`scan-feedback ${feedback.tone}`} role="status" aria-live="polite">
          {feedback.text}
        </div>
      )}
    </form>
  );
}
