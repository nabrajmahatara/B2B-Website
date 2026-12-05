import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { subdomainFromHost } from '@platform/shared';
import { ROOT_DOMAIN } from './api';
import { PlatformHome } from './PlatformHome';
import { Storefront } from './Storefront';
import './index.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });
const subdomain = subdomainFromHost(location.hostname, ROOT_DOMAIN);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>{subdomain ? <Storefront /> : <PlatformHome />}</BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
