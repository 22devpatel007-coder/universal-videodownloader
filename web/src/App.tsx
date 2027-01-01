import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiClientError,
  DEFAULT_LOCAL_URL,
  cancelJob,
  createJob,
  deleteJob,
  exchangePairingCode,
  getCapabilities,
  getHealth,
  getPairStatus,
  listJobs,
  pauseJob,
  probeDirectLink,
  probeMedia,
  requestDirectTicket,
  requestDownloadTicket,
  resumeJob,
  subscribeJobEvents,
  triggerNativeDownload,
} from './api/client';
import {
  isJobStatusActive,
  type BackendConfig,
  type CapabilitiesResponse,
  type CreateJobRequest,
  type DirectProbeResponse,
  type ErrorActionKind,
  type JobRecord,
  type ProbeResponse,
} from './api/types';
import { CompanionBanner } from './components/CompanionBanner';
import { DirectLinkPanel } from './components/DirectLinkPanel';
import { ErrorBanner, type AppErrorState } from './components/ErrorBanner';
import { Footer } from './components/Footer';
import { FormatPicker } from './components/FormatPicker';
import { Header } from './components/Header';
import { JobList } from './components/JobList';
import { SettingsModal } from './components/SettingsModal';
import { UpdateToast } from './components/UpdateToast';
import { UrlBar, type InputMode } from './components/UrlBar';
import { queryLnaPermission, type LnaPermissionState } from './pwa/lna';
import { registerServiceWorker } from './pwa/swRegister';
import { isValidHttpUrl, looksLikeDirectMediaUrl, parseHashPayload } from './utils/format';

const STORAGE_CONFIG_KEY = 'uvd_backend_config_v1';
const STORAGE_TOKEN_KEY = 'uvd_companion_token_optin_v1';

function loadInitialConfig(): BackendConfig {
  const defaultConfig: BackendConfig = {
    mode: 'local',
    baseUrl: DEFAULT_LOCAL_URL,
    token: '',
    rememberToken: false,
  };

  if (typeof window === 'undefined') return defaultConfig;

  try {
    const raw = window.localStorage.getItem(STORAGE_CONFIG_KEY);
    const saved = raw ? (JSON.parse(raw) as Partial<BackendConfig>) : {};
    const rememberToken = Boolean(saved.rememberToken);
    const token = rememberToken ? window.localStorage.getItem(STORAGE_TOKEN_KEY) || '' : '';

    return {
      mode: saved.mode === 'cloud' || saved.mode === 'custom' ? saved.mode : 'local',
      baseUrl: typeof saved.baseUrl === 'string' ? saved.baseUrl : DEFAULT_LOCAL_URL,
      token,
      rememberToken,
    };
  } catch {
    return defaultConfig;
  }
}

function isJobActive(job: JobRecord): boolean {
  return isJobStatusActive(job.status);
}

export function App() {
  const [config, setConfig] = useState<BackendConfig>(loadInitialConfig);
  const [capabilities, setCapabilities] = useState<CapabilitiesResponse | null>(null);
  const [defaultCookies, setDefaultCookies] = useState(''); // Strictly in-memory only!

  const [lnaState, setLnaState] = useState<LnaPermissionState>('unsupported');
  const [connectionState, setConnectionState] = useState<
    'connected' | 'unpaired' | 'offline' | 'idle'
  >('idle');
  const [isProbingConnection, setIsProbingConnection] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);

  const [url, setUrl] = useState('');
  const [inputMode, setInputMode] = useState<InputMode>('extract');
  const [fromExtension, setFromExtension] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [probeResult, setProbeResult] = useState<ProbeResponse | null>(null);
  const [directProbeResult, setDirectProbeResult] = useState<DirectProbeResponse | null>(null);
  const [isQueueing, setIsQueueing] = useState(false);
  const [isRequestingDirectTicket, setIsRequestingDirectTicket] = useState(false);

  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [busyJobs, setBusyJobs] = useState<Record<string, string>>({});
  const [error, setError] = useState<AppErrorState | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [swUpdateApply, setSwUpdateApply] = useState<(() => void) | null>(null);

  const sseUnsubsRef = useRef<Map<string, () => void>>(new Map());

  const persistConfig = useCallback((next: BackendConfig) => {
    setConfig(next);
    try {
      window.localStorage.setItem(
        STORAGE_CONFIG_KEY,
        JSON.stringify({
          mode: next.mode,
          baseUrl: next.baseUrl,
          rememberToken: next.rememberToken,
        })
      );
      if (next.rememberToken && next.token) {
        window.localStorage.setItem(STORAGE_TOKEN_KEY, next.token);
      } else {
        window.localStorage.removeItem(STORAGE_TOKEN_KEY);
      }
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, []);

  const reportError = useCallback((err: unknown) => {
    if (err instanceof ApiClientError) {
      setError({ code: err.code, message: err.message, hint: err.hint });
      if (err.code === 'PAIRING_REQUIRED' || err.code === 'UNAUTHORIZED') {
        setConnectionState('unpaired');
      }
      return;
    }
    if (err instanceof Error) {
      setError({ code: 'INTERNAL_ERROR', message: err.message });
      return;
    }
    setError({ code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' });
  }, []);

  const refreshJobs = useCallback(
    async (cfg: BackendConfig) => {
      try {
        const items = await listJobs(cfg);
        setJobs(items);
      } catch {
        // Silent background queue refresh failure
      }
    },
    []
  );

  const connectAndInspect = useCallback(
    async (cfg: BackendConfig, silentOnFail = false) => {
      setIsProbingConnection(true);
      try {
        const health = await getHealth(cfg);
        let caps: CapabilitiesResponse | null = null;
        try {
          caps = await getCapabilities(cfg);
          setCapabilities(caps);
        } catch (capErr) {
          if (
            capErr instanceof ApiClientError &&
            (capErr.code === 'PAIRING_REQUIRED' || capErr.code === 'UNAUTHORIZED')
          ) {
            setConnectionState('unpaired');
            return;
          }
        }

        const needsPairing = Boolean(
          caps?.require_pairing ?? caps?.pairing_required ?? health.pairing_required
        );
        if (needsPairing) {
          try {
            const pairStatus = await getPairStatus(cfg);
            if (!pairStatus.paired) {
              setConnectionState('unpaired');
              return;
            }
          } catch (pairErr) {
            if (
              pairErr instanceof ApiClientError &&
              (pairErr.code === 'PAIRING_REQUIRED' || pairErr.code === 'UNAUTHORIZED')
            ) {
              setConnectionState('unpaired');
              return;
            }
          }
        }

        setConnectionState('connected');
        setError(null);
        await refreshJobs(cfg);
      } catch (err) {
        setConnectionState('offline');
        // Refresh LNA status in case browser denied permission after user click
        const status = await queryLnaPermission();
        setLnaState(status.state);
        if (!silentOnFail) {
          if (status.state === 'denied') {
            setError({ code: 'LNA_DENIED' });
          } else {
            reportError(err);
          }
        }
      } finally {
        setIsProbingConnection(false);
      }
    },
    [refreshJobs, reportError]
  );

  // Register Service Worker with controlled update prompt
  useEffect(() => {
    const cleanup = registerServiceWorker({
      onUpdateAvailable: (apply) => {
        setSwUpdateApply(() => apply);
      },
    });
    return cleanup;
  }, []);

  // Read `#url=<encoded>&source=extension` hash fragment and immediately clear it
  useEffect(() => {
    const consumeHash = () => {
      const payload = parseHashPayload(window.location.hash);
      if (payload.url) {
        setUrl(payload.url);
        setFromExtension(payload.source === 'extension');
        if (looksLikeDirectMediaUrl(payload.url)) {
          setInputMode('direct');
        } else {
          setInputMode('extract');
        }
        window.history.replaceState(
          null,
          '',
          window.location.pathname + window.location.search
        );
      }
    };

    consumeHash();
    window.addEventListener('hashchange', consumeHash);
    return () => window.removeEventListener('hashchange', consumeHash);
  }, []);

  // Query LNA permission on mount; NEVER auto-probe 127.0.0.1 unless permission is 'granted'
  useEffect(() => {
    let active = true;
    void (async () => {
      const status = await queryLnaPermission();
      if (!active) return;
      setLnaState(status.state);

      if (config.mode === 'local') {
        if (status.state === 'granted') {
          await connectAndInspect(config, true);
        }
      } else {
        await connectAndInspect(config, true);
      }
    })();
    return () => {
      active = false;
    };
    // Intentionally run on initial mount only; explicit changes re-connect via handlers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Manage live fetch-based SSE streams for active jobs (header-based token auth!)
  useEffect(() => {
    const subs = sseUnsubsRef.current;
    const activeIds = new Set(jobs.filter(isJobActive).map((j) => j.id));

    // Close subscriptions for jobs that are no longer active
    for (const [id, unsub] of subs.entries()) {
      if (!activeIds.has(id)) {
        unsub();
        subs.delete(id);
      }
    }

    // Open subscriptions for newly active jobs
    for (const id of activeIds) {
      if (subs.has(id)) continue;
      const unsub = subscribeJobEvents(config, id, {
        onUpdate: (patch) => {
          setJobs((prev) =>
            prev.map((item) => (item.id === id ? { ...item, ...patch, id } : item))
          );
        },
        onDone: () => {
          subs.delete(id);
          void refreshJobs(config);
        },
        onError: () => {
          subs.delete(id);
        },
      });
      subs.set(id, unsub);
    }
  }, [jobs, config, refreshJobs]);

  // Tear down all SSE streams on unmount
  useEffect(() => {
    const subs = sseUnsubsRef.current;
    return () => {
      for (const unsub of subs.values()) {
        unsub();
      }
      subs.clear();
    };
  }, []);

  const handleAnalyze = async () => {
    const trimmed = url.trim();
    if (!isValidHttpUrl(trimmed)) {
      setError({ code: 'INVALID_URL' });
      return;
    }

    setError(null);
    setProbeResult(null);
    setDirectProbeResult(null);
    setIsAnalyzing(true);

    try {
      if (inputMode === 'direct') {
        const result = await probeDirectLink(config, trimmed);
        setDirectProbeResult(result);
      } else {
        const result = await probeMedia(config, {
          url: trimmed,
          cookies_file_content:
            config.mode !== 'cloud' &&
            (capabilities?.allow_cookies ?? capabilities?.cookies_allowed ?? true) &&
            defaultCookies.trim()
              ? defaultCookies.trim()
              : undefined,
        });
        setProbeResult(result);
      }
      setConnectionState('connected');
    } catch (err) {
      reportError(err);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleStartDownload = async (req: CreateJobRequest) => {
    setError(null);
    setIsQueueing(true);
    try {
      const created = await createJob(config, req);
      setJobs((prev) => [created, ...prev.filter((j) => j.id !== created.id)]);
      setProbeResult(null);
      setConnectionState('connected');
    } catch (err) {
      reportError(err);
    } finally {
      setIsQueueing(false);
    }
  };

  const handleDirectDownload = async (filenameOverride?: string) => {
    if (!directProbeResult) return;
    setError(null);
    setIsRequestingDirectTicket(true);
    try {
      const ticket = await requestDirectTicket(
        config,
        directProbeResult.final_url || directProbeResult.url,
        filenameOverride || directProbeResult.filename
      );
      triggerNativeDownload(ticket.download_url, ticket.filename || filenameOverride);
    } catch (err) {
      reportError(err);
    } finally {
      setIsRequestingDirectTicket(false);
    }
  };

  const withJobAction = async (id: string, action: string, fn: () => Promise<void>) => {
    setBusyJobs((prev) => ({ ...prev, [id]: action }));
    try {
      await fn();
    } catch (err) {
      reportError(err);
    } finally {
      setBusyJobs((prev) => {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
    }
  };

  const handlePause = (id: string) => {
    void withJobAction(id, 'pause', async () => {
      const updated = await pauseJob(config, id);
      setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...updated } : j)));
    });
  };

  const handleResume = (id: string) => {
    void withJobAction(id, 'resume', async () => {
      const updated = await resumeJob(config, id);
      setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...updated } : j)));
    });
  };

  const handleCancel = (id: string) => {
    void withJobAction(id, 'cancel', async () => {
      const updated = await cancelJob(config, id);
      setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...updated } : j)));
    });
  };

  const handleDelete = (id: string) => {
    void withJobAction(id, 'delete', async () => {
      await deleteJob(config, id);
      setJobs((prev) => prev.filter((j) => j.id !== id));
    });
  };

  const handleSaveFile = (id: string) => {
    void withJobAction(id, 'save', async () => {
      const ticket = await requestDownloadTicket(config, id);
      triggerNativeDownload(ticket.download_url, ticket.filename);
    });
  };

  const handlePairCode = async (code: string) => {
    setPairingBusy(true);
    setError(null);
    try {
      const paired = await exchangePairingCode(config, code);
      const next: BackendConfig = { ...config, token: paired.token };
      persistConfig(next);
      await connectAndInspect(next, false);
    } catch (err) {
      reportError(err);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleErrorAction = (action: ErrorActionKind) => {
    if (action === 'open-settings' || action === 'pair') {
      setSettingsOpen(true);
    } else if (action === 'enable-local') {
      const next: BackendConfig = { ...config, mode: 'local', baseUrl: DEFAULT_LOCAL_URL };
      persistConfig(next);
      setError(null);
      void connectAndInspect(next, false);
    } else if (action === 'retry') {
      setError(null);
      if (url.trim()) {
        void handleAnalyze();
      } else {
        void connectAndInspect(config, false);
      }
    }
  };

  const handleSaveSettings = (next: BackendConfig) => {
    persistConfig(next);
    setError(null);
    setConnectionState('idle');
    void connectAndInspect(next, false);
  };

  return (
    <div className="app-shell">
      <Header
        mode={config.mode}
        connectionState={connectionState}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="main-content">
        <div className="hero">
          <div className="hero-top">
            <h1 className="hero-title">Save public media, cleanly.</h1>
            <ul className="hero-caps" aria-label="Supported formats and modes">
              <li>MP4</li>
              <li>MKV</li>
              <li>AV1</li>
              <li>Opus</li>
              <li>Direct</li>
            </ul>
          </div>
          <p className="hero-subtitle">
            Ad-free, private, installable PWA for authorized non-DRM videos, audio, playlists, and
            direct links — powered by your local companion or self-hosted server.
          </p>
        </div>

        <CompanionBanner
          lnaState={lnaState}
          connectionState={connectionState}
          isLocalMode={config.mode === 'local'}
          isProbing={isProbingConnection}
          pairingBusy={pairingBusy}
          onConnectLocal={() => void connectAndInspect(config, false)}
          onPairCode={handlePairCode}
          onOpenSettings={() => setSettingsOpen(true)}
          onSwitchToCloud={() => {
            const next: BackendConfig = { ...config, mode: 'cloud', baseUrl: '' };
            persistConfig(next);
            setError(null);
            void connectAndInspect(next, false);
          }}
        />

        {error && (
          <ErrorBanner
            error={error}
            onAction={handleErrorAction}
            onDismiss={() => setError(null)}
          />
        )}

        <UrlBar
          url={url}
          inputMode={inputMode}
          isLoading={isAnalyzing}
          fromExtension={fromExtension}
          onChangeUrl={(v) => {
            setUrl(v);
            setFromExtension(false);
          }}
          onChangeMode={(mode) => {
            setInputMode(mode);
            setError(null);
            setProbeResult(null);
            setDirectProbeResult(null);
          }}
          onAnalyze={() => void handleAnalyze()}
          onClear={() => {
            setUrl('');
            setFromExtension(false);
            setProbeResult(null);
            setDirectProbeResult(null);
            setError(null);
          }}
        />

        {probeResult && (
          <FormatPicker
            probe={probeResult}
            cookiesAllowed={
              capabilities?.allow_cookies ?? capabilities?.cookies_allowed ?? config.mode !== 'cloud'
            }
            isCloudMode={config.mode === 'cloud'}
            defaultCookies={defaultCookies}
            isSubmitting={isQueueing}
            onDownload={(req) => void handleStartDownload(req)}
            onClose={() => setProbeResult(null)}
          />
        )}

        {directProbeResult && (
          <DirectLinkPanel
            probe={directProbeResult}
            isRequestingTicket={isRequestingDirectTicket}
            onDownload={(filename) => void handleDirectDownload(filename)}
            onClose={() => setDirectProbeResult(null)}
          />
        )}

        <JobList
          jobs={jobs}
          busyJobs={busyJobs}
          onRefresh={() => void refreshJobs(config)}
          onPause={handlePause}
          onResume={handleResume}
          onCancel={handleCancel}
          onDelete={handleDelete}
          onSaveFile={handleSaveFile}
        />
      </main>

      <Footer />

      {settingsOpen && (
        <SettingsModal
          config={config}
          defaultCookies={defaultCookies}
          capabilities={capabilities}
          onSaveConfig={handleSaveSettings}
          onSaveDefaultCookies={setDefaultCookies}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {swUpdateApply && (
        <UpdateToast
          onApply={() => {
            swUpdateApply();
            setSwUpdateApply(null);
          }}
          onDismiss={() => setSwUpdateApply(null)}
        />
      )}
    </div>
  );
}
export default App;
