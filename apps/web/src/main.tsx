import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { TabErrorBoundary } from './components/TabErrorBoundary';
import { UiFeedbackProvider } from './context/UiFeedbackContext';
import './styles.css';

// Sekmeler arasında geçiş yaparken her sekmenin anında (0ms) önbellekten
// açılması ve arkada gereksiz istek fırtınası kopmaması için optimize edilmiş QueryClient.
const qc = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false, // Sekme veya pencere odağında arkada toplu yeniden çekmeyi engeller
      refetchIntervalInBackground: false, // Tarayıcı sekmesi gizliyken sunucuya arka plan polling yapmaz
      staleTime: 60_000, // 60 saniye boyunca veriler taze kabul edilir; sekme geçişi anında gerçekleşir
      gcTime: 10 * 60_000, // 10 dakika bellek önbelleğinde tutulur
    },
  },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <UiFeedbackProvider>
          <TabErrorBoundary>
            <App />
          </TabErrorBoundary>
        </UiFeedbackProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
