export interface SwUpdateHandlers {
  onUpdateAvailable: (applyUpdate: () => void) => void;
}

/**
 * Registers `/sw.js` in production/supported contexts without ever auto-skipWaiting.
 * Exposes `applyUpdate()` which posts `{ type: 'SKIP_WAITING' }` to the waiting worker.
 */
export function registerServiceWorker(handlers: SwUpdateHandlers): () => void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return () => {};
  }

  // Only register SW on HTTPS or production build (avoid interfering with Vite dev HMR)
  if (import.meta.env.DEV) {
    return () => {};
  }

  let registrationRef: ServiceWorkerRegistration | null = null;
  let refreshing = false;
  const hadController = Boolean(navigator.serviceWorker.controller);

  const onControllerChange = () => {
    // Only reload when replacing an existing controller (update), never on first-ever claim()
    if (!hadController || refreshing) return;
    refreshing = true;
    window.location.reload();
  };

  navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

  const notifyWaiting = (worker: ServiceWorker | null) => {
    if (!worker) return;
    handlers.onUpdateAvailable(() => {
      worker.postMessage({ type: 'SKIP_WAITING' });
    });
  };

  const onLoad = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        registrationRef = reg;
        if (reg.waiting && navigator.serviceWorker.controller) {
          notifyWaiting(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              notifyWaiting(installing);
            }
          });
        });
      })
      .catch(() => {
        // Silent failure if SW is blocked by browser privacy settings
      });
  };

  if (document.readyState === 'complete') {
    onLoad();
  } else {
    window.addEventListener('load', onLoad, { once: true });
  }

  // Periodically check for updates when window regains focus
  const onFocus = () => {
    registrationRef?.update().catch(() => {});
  };
  window.addEventListener('focus', onFocus);

  return () => {
    navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    window.removeEventListener('focus', onFocus);
  };
}
