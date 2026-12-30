/**
 * Exact 5-State PWA Install / Uninstall State Machine
 *
 * States:
 *  - 'standalone': Running inside the installed app window.
 *  - 'installed-detected': Running in browser tab, OS reports related web app installed.
 *  - 'prompt-ready': Deferred `beforeinstallprompt` event is captured and ready.
 *  - 'manual-ios': iOS/iPadOS Safari where programmatic install prompt is unavailable.
 *  - 'hidden': Not installable / already dismissed / unsupported browser.
 *
 * Design invariant: NO sticky localStorage or sessionStorage "installed" flag!
 * If the user uninstalls the PWA and re-opens the site, re-checking display-mode
 * and `navigator.getInstalledRelatedApps()` clears stale UI automatically.
 */

export type InstallState =
  | 'standalone'
  | 'installed-detected'
  | 'prompt-ready'
  | 'manual-ios'
  | 'hidden';

export interface InstallSignals {
  isStandalone: boolean;
  isInstalledRelatedApp: boolean;
  justInstalled: boolean;
  hasDeferredPrompt: boolean;
  isIosSafari: boolean;
}

export interface RelatedAppEntry {
  platform?: string;
  url?: string;
  id?: string;
}

export interface InstallSnapshot {
  state: InstallState;
  canPrompt: boolean;
  supportsHtmlInstallElement: boolean;
  promptOutcome: 'accepted' | 'dismissed' | null;
}

/**
 * Pure deterministic state resolver (unit-testable with zero DOM dependencies).
 */
export function deriveInstallState(signals: InstallSignals): InstallState {
  if (signals.isStandalone) return 'standalone';
  if (signals.isInstalledRelatedApp || signals.justInstalled) return 'installed-detected';
  if (signals.hasDeferredPrompt) return 'prompt-ready';
  if (signals.isIosSafari) return 'manual-ios';
  return 'hidden';
}

/**
 * Detect whether the user agent is iOS/iPadOS Safari (excluding third-party iOS browsers
 * or desktop Chrome/Edge).
 */
export function detectIosSafari(userAgent: string, maxTouchPoints = 0): boolean {
  const ua = userAgent || '';
  const isIosDevice =
    /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  if (!isIosDevice) return false;
  const isSafariEngine = /Safari/i.test(ua);
  const isExcluded = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);
  return isSafariEngine && !isExcluded;
}

/**
 * Match entries from `navigator.getInstalledRelatedApps()` against our PWA origin/id.
 */
export function matchesRelatedWebApp(
  apps: RelatedAppEntry[],
  currentOrigin: string,
  expectedId = '/'
): boolean {
  if (!Array.isArray(apps) || apps.length === 0) return false;
  return apps.some((app) => {
    const platform = (app.platform || '').toLowerCase();
    if (platform !== 'webapp') return false;
    if (app.id && app.id === expectedId) return true;
    if (app.url) {
      try {
        const parsed = new URL(app.url, currentOrigin);
        if (parsed.origin === currentOrigin) return true;
        if (parsed.pathname.endsWith('/manifest.webmanifest') && parsed.hostname.includes('universal-videodownloader')) {
          return true;
        }
      } catch {
        return false;
      }
    }
    return false;
  });
}

/**
 * Progressive feature detection for the experimental `<install>` / `HTMLInstallElement`.
 */
export function supportsHtmlInstallElement(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    if ('HTMLInstallElement' in window) return true;
    const probe = document.createElement('install');
    return 'install' in probe;
  } catch {
    return false;
  }
}

export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const modes = [
    '(display-mode: standalone)',
    '(display-mode: window-controls-overlay)',
    '(display-mode: minimal-ui)',
  ];
  const matchedMedia =
    typeof window.matchMedia === 'function' &&
    modes.some((query) => window.matchMedia(query).matches);
  const navStandalone = Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return matchedMedia || navStandalone;
}

interface DeferredPromptLike extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type Listener = (snapshot: InstallSnapshot) => void;

export class InstallStateController {
  private deferredPrompt: DeferredPromptLike | null = null;
  private isInstalledRelatedApp = false;
  private justInstalled = false;
  private promptOutcome: 'accepted' | 'dismissed' | null = null;
  private listeners = new Set<Listener>();
  private cleanupFns: Array<() => void> = [];
  private started = false;

  getSnapshot(): InstallSnapshot {
    const signals: InstallSignals = {
      isStandalone: isRunningStandalone(),
      isInstalledRelatedApp: this.isInstalledRelatedApp,
      justInstalled: this.justInstalled,
      hasDeferredPrompt: this.deferredPrompt !== null,
      isIosSafari:
        typeof navigator !== 'undefined'
          ? detectIosSafari(navigator.userAgent, navigator.maxTouchPoints || 0)
          : false,
    };
    const state = deriveInstallState(signals);
    return {
      state,
      canPrompt: state === 'prompt-ready' && this.deferredPrompt !== null,
      supportsHtmlInstallElement: supportsHtmlInstallElement(),
      promptOutcome: this.promptOutcome,
    };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  async recheckInstalledState(): Promise<void> {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & {
      getInstalledRelatedApps?: () => Promise<RelatedAppEntry[]>;
    };
    if (typeof nav.getInstalledRelatedApps === 'function') {
      try {
        const apps = await nav.getInstalledRelatedApps();
        const detected = matchesRelatedWebApp(apps, window.location.origin, '/');
        this.isInstalledRelatedApp = detected;
        // Clear transient in-memory installed flag if OS reports the app is no longer installed
        if (!detected) {
          this.justInstalled = false;
        }
      } catch {
        // Keep current non-persistent state if API rejects
      }
    }
    this.emit();
  }

  async promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    if (!this.deferredPrompt) return 'unavailable';
    const event = this.deferredPrompt;
    // Clear reference immediately since a deferred prompt can only be used once
    this.deferredPrompt = null;
    try {
      await event.prompt();
      const choice = await event.userChoice;
      this.promptOutcome = choice.outcome;
      if (choice.outcome === 'accepted') {
        this.justInstalled = true;
      }
      this.emit();
      return choice.outcome;
    } catch {
      this.emit();
      return 'unavailable';
    }
  }

  start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;

    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      this.deferredPrompt = event as DeferredPromptLike;
      // Receiving beforeinstallprompt proves the app is not currently installed
      this.justInstalled = false;
      this.isInstalledRelatedApp = false;
      this.emit();
    };

    const onAppInstalled = () => {
      this.deferredPrompt = null;
      this.justInstalled = true;
      this.promptOutcome = 'accepted';
      this.emit();
    };

    const onFocus = () => {
      void this.recheckInstalledState();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void this.recheckInstalledState();
      }
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);

    this.cleanupFns.push(
      () => window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt),
      () => window.removeEventListener('appinstalled', onAppInstalled),
      () => window.removeEventListener('focus', onFocus),
      () => document.removeEventListener('visibilitychange', onVisibilityChange)
    );

    if (typeof window.matchMedia === 'function') {
      const mqlStandalone = window.matchMedia('(display-mode: standalone)');
      const mqlWco = window.matchMedia('(display-mode: window-controls-overlay)');
      const mqlMinimal = window.matchMedia('(display-mode: minimal-ui)');
      const onChange = () => this.emit();
      for (const mql of [mqlStandalone, mqlWco, mqlMinimal]) {
        if (typeof mql.addEventListener === 'function') {
          mql.addEventListener('change', onChange);
          this.cleanupFns.push(() => mql.removeEventListener('change', onChange));
        }
      }
    }

    void this.recheckInstalledState();
  }

  destroy(): void {
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];
    this.listeners.clear();
    this.started = false;
  }
}

export const installController = new InstallStateController();
