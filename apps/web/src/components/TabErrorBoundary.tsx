import React from 'react';

interface TabErrorBoundaryProps {
  children: React.ReactNode;
  tabTitle?: string;
}

interface TabErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class TabErrorBoundary extends React.Component<TabErrorBoundaryProps, TabErrorBoundaryState> {
  constructor(props: TabErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): TabErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Beklenmeyen bir arayüz hatası oluştu.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[TabErrorBoundary]', this.props.tabTitle ?? 'App', error, info);
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="card" role="alert" style={{ maxWidth: 560, margin: '32px auto' }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>
            {this.props.tabTitle ? `"${this.props.tabTitle}" sekmesi yüklenemedi` : 'Uygulama ekranı yüklenemedi'}
          </h2>
          <p className="muted" style={{ margin: '0 0 14px', fontSize: 13 }}>
            {this.state.errorMessage}
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="primary" onClick={this.handleReset}>
              Sekmeyi Yenile
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
