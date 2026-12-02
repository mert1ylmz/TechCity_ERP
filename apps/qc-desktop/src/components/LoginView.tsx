import React, { useState } from 'react';
import { api, AuthMe, checkApiHealth, getApiBaseUrl, isValidApiUrl, setApiBaseUrl, setToken } from '../api';
import { IconAlert, IconCheck, IconEye, IconEyeOff, IconServer } from './Icons';

interface LoginViewProps {
  onSuccess: (user: AuthMe) => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const [apiUrl, setApiUrl] = useState(getApiBaseUrl());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showServerSettings, setShowServerSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleTestConnection = async () => {
    setTestingConn(true);
    setConnResult(null);
    const res = await checkApiHealth(apiUrl);
    setTestingConn(false);
    if (res.ok) {
      setConnResult({ ok: true, text: `Sunucu erişilebilir (${res.latencyMs ?? 0} ms)` });
    } else {
      setConnResult({ ok: false, text: res.error || 'Bağlantı başarısız' });
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!isValidApiUrl(apiUrl)) {
      setShowServerSettings(true);
      setError('Sunucu API adresi geçersiz. Adres http:// veya https:// ile başlamalıdır.');
      return;
    }

    setBusy(true);
    try {
      setApiBaseUrl(apiUrl);
      const res = await api<{ accessToken: string; refreshToken?: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password }),
      });
      setToken(res.accessToken, res.refreshToken ?? null);
      const user = await api<AuthMe>('/auth/me');
      onSuccess(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Oturum açılamadı');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={handleLogin}>
        <div className="login-header">
          <div className="brand-mark">TC</div>
          <div>
            <h1 className="login-title">Tech City ERP</h1>
            <div className="login-sub">Kalite Kontrol Masaüstü İstasyonu</div>
          </div>
        </div>

        {error && (
          <div className="error" role="alert" style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <IconAlert size={16} />
            <span>{error}</span>
          </div>
        )}

        <div className="field">
          <label htmlFor="qc-login-email">Kurumsal E-posta</label>
          <input
            id="qc-login-email"
            type="email"
            autoFocus
            autoComplete="username"
            placeholder="ad.soyad@techcity.local"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>

        <div className="field">
          <label htmlFor="qc-login-password">Parola</label>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <input
              id="qc-login-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              style={{ paddingRight: 44 }}
            />
            <button
              type="button"
              className="btn-icon"
              aria-pressed={showPassword}
              aria-label={showPassword ? 'Parolayı gizle' : 'Parolayı göster'}
              onClick={() => setShowPassword((v) => !v)}
              style={{ position: 'absolute', right: 4 }}
            >
              {showPassword ? <IconEyeOff size={16} /> : <IconEye size={16} />}
            </button>
          </div>
        </div>

        {showServerSettings && (
          <div className="sub-card" style={{ marginBottom: 14, padding: 12 }}>
            <div className="field" style={{ marginBottom: 8 }}>
              <label htmlFor="qc-login-api-url">Sunucu API Adresi</label>
              <input
                id="qc-login-api-url"
                className="mono"
                value={apiUrl}
                onChange={(e) => {
                  setApiUrl(e.target.value);
                  setConnResult(null);
                }}
                placeholder="http://localhost:3000/api"
                required
              />
            </div>
            <div className="toolbar" style={{ justifyContent: 'space-between' }}>
              <button
                type="button"
                className="sm secondary"
                disabled={testingConn}
                onClick={() => void handleTestConnection()}
              >
                <IconServer size={14} />
                <span>{testingConn ? 'Test ediliyor…' : 'Bağlantıyı Test Et'}</span>
              </button>
              {connResult && (
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: connResult.ok ? 'var(--ok)' : 'var(--danger)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  {connResult.ok ? <IconCheck size={14} /> : <IconAlert size={14} />}
                  <span>{connResult.text}</span>
                </span>
              )}
            </div>
          </div>
        )}

        <button type="submit" className="btn primary" style={{ width: '100%' }} disabled={busy}>
          {busy ? 'Doğrulanıyor…' : 'Oturum Aç'}
        </button>

        <div className="login-footer">
          <span className="mono" style={{ fontSize: 11.5 }}>{apiUrl}</span>
          <button
            type="button"
            className="sm secondary"
            onClick={() => setShowServerSettings((v) => !v)}
          >
            <IconServer size={13} />
            <span>{showServerSettings ? 'Sunucu Ayarını Gizle' : 'Sunucu Ayarı'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
