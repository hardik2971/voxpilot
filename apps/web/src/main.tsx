import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { AuthProvider } from './lib/auth';
import { BrandingProvider } from './lib/branding';
import { I18nProvider } from './lib/i18n';
import { ConfirmProvider } from './components/ui';
import App from './App';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err: any) => (err?.status && err.status < 500 ? false : count < 2),
      refetchOnWindowFocus: false,
      staleTime: 10_000,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <BrandingProvider>
            <I18nProvider>
              <ConfirmProvider>
                <App />
                <Toaster position="top-right" richColors closeButton toastOptions={{ style: { fontFamily: 'Inter Variable, sans-serif' } }} />
              </ConfirmProvider>
            </I18nProvider>
          </BrandingProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
