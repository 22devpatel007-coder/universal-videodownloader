import { useEffect, useRef, useState } from 'react';
import { installController, type InstallSnapshot } from '../pwa/installStateMachine';
import { IconCheck, IconDownload, IconShare, IconSmartphone, IconX } from './Icons';

export function InstallButton() {
  const [snapshot, setSnapshot] = useState<InstallSnapshot>(() =>
    installController.getSnapshot()
  );
  const [showIosGuide, setShowIosGuide] = useState(false);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    installController.start();
    const unsubscribe = installController.subscribe(setSnapshot);
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!showIosGuide) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    closeBtnRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowIosGuide(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [showIosGuide]);

  // State 1: Running inside installed standalone app — hide install control
  if (snapshot.state === 'standalone') {
    return null;
  }

  // State 5: Browser cannot install or prompt already dismissed — render nothing
  if (snapshot.state === 'hidden') {
    return null;
  }

  // State 2: Browser tab, OS reports related web app installed
  if (snapshot.state === 'installed-detected') {
    return (
      <span
        className="installed-pill"
        title="App is installed on this device"
        aria-label="Universal Video Downloader is installed"
      >
        <IconCheck size={14} />
        Installed
      </span>
    );
  }

  // State 3: Deferred beforeinstallprompt event captured
  if (snapshot.state === 'prompt-ready') {
    return (
      <button
        type="button"
        id="install-pwa-btn"
        className="btn btn-accent-soft btn-sm"
        onClick={() => {
          void installController.promptInstall();
        }}
        data-install-element-supported={snapshot.supportsHtmlInstallElement ? 'true' : 'false'}
      >
        <IconDownload size={15} />
        Install App
      </button>
    );
  }

  // State 4: iOS / iPadOS Safari manual Add to Home Screen guide
  return (
    <>
      <button
        type="button"
        id="install-ios-btn"
        className="btn btn-secondary btn-sm"
        onClick={() => setShowIosGuide(true)}
      >
        <IconSmartphone size={15} />
        Add to Home
      </button>

      {showIosGuide && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ios-install-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowIosGuide(false);
          }}
        >
          <div className="modal-panel modal-panel-sm">
            <div className="modal-header">
              <h2 id="ios-install-title" className="modal-title">
                Install on iPhone / iPad
              </h2>
              <button
                ref={closeBtnRef}
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                onClick={() => setShowIosGuide(false)}
                aria-label="Close install instructions"
              >
                <IconX size={18} />
              </button>
            </div>
            <div className="modal-body">
              <p className="banner-desc modal-intro">
                Safari does not show an automatic install prompt. You can add Universal Video
                Downloader directly to your Home Screen in 3 quick steps:
              </p>
              <ol className="step-list">
                <li>
                  Tap the{' '}
                  <strong className="text-primary inline-icon-label">
                    <IconShare size={14} />
                    Share
                  </strong>{' '}
                  button in Safari’s toolbar.
                </li>
                <li>
                  Scroll down and select{' '}
                  <strong className="text-primary">Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong className="text-primary">Add</strong> in the top corner. It will
                  launch as a clean standalone app.
                </li>
              </ol>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowIosGuide(false)}
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
