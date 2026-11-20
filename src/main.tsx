import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns';
import { GlobalDateProvider } from './state/GlobalDateContext';
import { installFetchLoadingBar } from './lib/loadingBar';

import { ErrorBoundary, reloadForChunkError } from './components/ui/ErrorBoundary';

installFetchLoadingBar();

// Vite fires this when a lazy chunk's preload fails (e.g. a stale tab after a
// deploy). Reload once to pick up the current build; if that already happened
// in the last 30 s, let the error reach the ErrorBoundary screen instead.
window.addEventListener('vite:preloadError', (event) => {
  if (reloadForChunkError()) event.preventDefault();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary fullScreen>
      <LocalizationProvider dateAdapter={AdapterDateFns}>
        <GlobalDateProvider>
          <App />
        </GlobalDateProvider>
      </LocalizationProvider>
    </ErrorBoundary>
  </StrictMode>,
);
