import React from 'react';
import { IconAlert, IconRefresh } from './Icons';

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="login-page">
        <div className="login-card" role="alert">
          <div className="login-header">
            <div className="brand-mark">TC</div>
            <div>
              <div className="login-title">Tech City Kalite Kontrol</div>
              <div className="login-sub">Beklenmeyen Arayüz Hatası</div>
            </div>
          </div>
          <div className="error" style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <IconAlert size={18} />
            <div>
              <strong>İstasyon ekranı beklenmedik bir hata ile karşılaştı.</strong>
              <div style={{ marginTop: 4, fontSize: 12.5 }}>{this.state.error.message}</div>
            </div>
          </div>
          <button
            type="button"
            className="btn primary"
            style={{ width: '100%' }}
            onClick={() => window.location.reload()}
          >
            <IconRefresh size={16} />
            <span>İstasyonu Yeniden Başlat</span>
          </button>
        </div>
      </div>
    );
  }
}
