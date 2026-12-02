import { FormEvent, useState } from 'react';
import { api, tokens } from '../api';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '../demo-accounts';

export function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const executeLogin = async (loginEmail: string, loginPass: string) => {
    setBusy(true);
    setError('');
    try {
      const d = await api<{ accessToken: string; refreshToken: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail, password: loginPass }),
      });
      tokens.set(d.accessToken, d.refreshToken);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    executeLogin(email, password);
  };

  const quickLogin = (demoEmail: string) => {
    setEmail(demoEmail);
    setPassword(DEMO_PASSWORD);
    executeLogin(demoEmail, DEMO_PASSWORD);
  };

  return (
    <div className="login-page">
      <div className="login-layout-container">
        <form className="login-card" onSubmit={submit}>
          <div className="login-header">
            <div className="brand-mark">TC</div>
            <div>
              <div className="login-title">Tech City ERP</div>
              <div className="login-sub">Kurumsal Operasyon ve Pazaryeri Yönetimi</div>
            </div>
          </div>
          {error && <div className="error">{error}</div>}
          <div className="field">
            <label htmlFor="email">Kurumsal E-posta</label>
            <input
              id="email"
              type="email"
              placeholder="ad.soyad@techcity.local"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
              required
            />
          </div>
          <div className="field">
            <label htmlFor="pw">Parola</label>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <input
                id="pw"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                style={{ paddingRight: 64 }}
              />
              <button
                type="button"
                aria-pressed={showPassword}
                aria-label={showPassword ? 'Parolayı gizle' : 'Parolayı göster'}
                onClick={() => setShowPassword((v) => !v)}
                style={{
                  position: 'absolute',
                  right: 6,
                  padding: '3px 8px',
                  fontSize: 11.5,
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  background: 'var(--surface-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                {showPassword ? 'Gizle' : 'Göster'}
              </button>
            </div>
          </div>
          <button className="primary" disabled={busy} style={{ width: '100%', padding: '9px 14px' }}>
            {busy ? 'Doğrulanıyor…' : 'Oturum Aç'}
          </button>
          <div className="login-footer">
            Standart Parola: <code style={{ color: 'var(--text)', background: 'var(--surface-subtle)', padding: '2px 6px', borderRadius: 4 }}>TechCity.2026!</code>
          </div>
        </form>

        {/* Demo Test Kullanıcıları Hızlı Giriş Paneli */}
        <div className="demo-login-panel">
          <div className="demo-login-header">
            <div className="demo-login-title">
              <span>🧪 Test &amp; Doğrulama: Tek Tıkla Demo Girişi</span>
            </div>
            <div className="demo-login-sub">
              ERP süreçlerini paralel test edebilmeniz için aşağıdaki rollere şifre yazmadan tek tıkla giriş yapabilirsiniz.
            </div>
          </div>

          <div className="demo-accounts-grid">
            {DEMO_ACCOUNTS.map((acc) => (
              <button
                key={acc.email}
                type="button"
                className="demo-account-card"
                onClick={() => quickLogin(acc.email)}
                disabled={busy}
              >
                <div className="demo-account-top">
                  <span
                    className="demo-role-badge"
                    style={{ backgroundColor: `${acc.color}15`, color: acc.color, borderColor: `${acc.color}40` }}
                  >
                    {acc.icon} {acc.badge}
                  </span>
                  <span className="demo-account-email">{acc.email}</span>
                </div>
                <div className="demo-account-name">{acc.name}</div>
                <div className="demo-account-desc">{acc.desc}</div>
              </button>
            ))}
          </div>

          <div className="demo-login-tip">
            💡 <strong>Çoklu Sekme İpucu:</strong> Tarayıcınızda 5 ayrı sekme açıp her birinde farklı bir role tek tıkla giriş yapabilirsiniz. Her sekmenin oturumu izole kalır ve sekme başlığında ilgili rolün ismi yer alır.
          </div>
        </div>
      </div>
    </div>
  );
}
