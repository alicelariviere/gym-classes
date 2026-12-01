import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { startFeedback } from './feedback';
import { registerSW } from 'virtual:pwa-register';

/**
 * The Android app adds its Glasgow Club bridge to each page it loads from the
 * network. A service worker answers from its own cache instead, so the page
 * arrives without the bridge and the app behaves like the website (it opens
 * Glasgow Club's site). So inside the Android app there's no service worker:
 * remove any left from before, and reload once to get the bridge back.
 */
const inAndroidApp = /; wv\)/.test(navigator.userAgent);

if (inAndroidApp) {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(async (registrations) => {
      if (!registrations.length) return;
      await Promise.all(registrations.map((r) => r.unregister()));
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if (!sessionStorage.getItem('gym-sw-removed')) {
        sessionStorage.setItem('gym-sw-removed', '1');
        location.reload();
      }
    });
  }
} else {
  // On the web: install the offline copy, and reload into a new version as soon as one is published.
  registerSW({
    immediate: true,
    onRegisteredSW(_url, reg) {
      if (!reg) return;
      // An installed web app resumed from the background never re-checks on its own.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    },
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The feedback pencil, now only with ?feedback=on.
startFeedback();
