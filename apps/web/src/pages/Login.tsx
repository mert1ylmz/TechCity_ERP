import { FormEvent, useState } from 'react';
import { api, tokens } from '../api';

export function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const d = await api<{ accessToken: string; refreshToken: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      tokens.set(d.accessToken, d.refreshToken);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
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
          <input id="pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        <button className="primary" disabled={busy} style={{ width: '100%', padding: '9px 14px' }}>
          {busy ? 'Doğrulanıyor…' : 'Oturum Aç'}
        </button>
        <div className="login-footer">Yetkili şirket personeli içindir. Tüm işlemler kayıt altındadır.</div>
      </form>
    </div>
  );
}
