import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

// Shown in the footer (AppFooter.tsx). package.json is the one place the
// version is written; the build time is stamped on every build.
const { version } = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'));

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  const backendTarget = env.VITE_BACKEND_URL || 'http://127.0.0.1:2501';
  return {
    plugins: [react(), tailwindcss()],
    define: {
      __APP_VERSION__: JSON.stringify(version),
      __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    optimizeDeps: {
      // These are only ever imported inside DatePicker.tsx, which is
      // lazy-loaded per-route — so Vite's initial cold-start scan misses
      // them and only discovers them once a page using the date picker
      // first renders. That triggers a mid-session re-optimization, which
      // reshuffles the optimizer's internal shared-chunk filenames and
      // leaves the page holding references to chunks that no longer exist
      // ("The file does not exist at .../chunk-XXXX.js"). Listing them here
      // forces them into the initial scan so that never happens.
      include: [
        '@mui/material',
        '@mui/material/styles',
        '@mui/x-date-pickers/LocalizationProvider',
        '@mui/x-date-pickers/AdapterDateFns',
        '@mui/x-date-pickers/DateCalendar',
        '@mui/x-date-pickers/PickersDay',
      ],
    },
    server: {
      host: '0.0.0.0',
      port: 2500,
      strictPort: true,
      // Domains nginx forwards to this dev server (Vite rejects any other Host).
      allowedHosts: ['bridge.3core21.com', 'www.bridge.3core21.com'],
      proxy: {
        '/api': {
          target: backendTarget,
          changeOrigin: true,
          secure: false,
          // Pass the browser's address on as X-Forwarded-For — without it
          // the backend sees every request as coming from this proxy (::1),
          // and the audit log records that instead of the real client IP.
          xfwd: true,
        },
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
