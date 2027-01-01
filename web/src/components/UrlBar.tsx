import { useRef, type FormEvent } from 'react';
import { IconX } from './Icons';

export type InputMode = 'extract' | 'direct';

interface UrlBarProps {
  url: string;
  inputMode: InputMode;
  isLoading: boolean;
  fromExtension: boolean;
  onChangeUrl: (value: string) => void;
  onChangeMode: (mode: InputMode) => void;
  onAnalyze: () => void;
  onClear: () => void;
}

export function UrlBar({
  url,
  inputMode,
  isLoading,
  fromExtension,
  onChangeUrl,
  onChangeMode,
  onAnalyze,
  onClear,
}: UrlBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim() || isLoading) return;
    onAnalyze();
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        onChangeUrl(text.trim());
        inputRef.current?.focus();
      }
    } catch {
      inputRef.current?.focus();
    }
  };

  return (
    <section className="command-section" aria-label="Media URL input">
      <div className="underline-tabs" role="tablist" aria-label="Analysis mode">
        <button
          type="button"
          role="tab"
          aria-selected={inputMode === 'extract'}
          className={`underline-tab ${inputMode === 'extract' ? 'active' : ''}`}
          onClick={() => onChangeMode('extract')}
        >
          Video
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={inputMode === 'direct'}
          className={`underline-tab ${inputMode === 'direct' ? 'active' : ''}`}
          onClick={() => onChangeMode('direct')}
        >
          Direct Link
        </button>
      </div>

      <form className="command-form" onSubmit={handleSubmit}>
        <div className="command-well">
          <div className="command-field">
            <label htmlFor="media-url-input" className="sr-only">
              {inputMode === 'extract'
                ? 'Paste video or playlist URL'
                : 'Paste direct media file URL'}
            </label>
            <input
              ref={inputRef}
              id="media-url-input"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              className="command-input"
              placeholder={
                inputMode === 'extract'
                  ? 'Paste a video or playlist link'
                  : 'Paste a direct media file URL'
              }
              value={url}
              onChange={(e) => onChangeUrl(e.target.value)}
            />

            <div className="command-inline-actions">
              {url ? (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    onClear();
                    inputRef.current?.focus();
                  }}
                  aria-label="Clear URL"
                  title="Clear"
                >
                  <IconX size={16} />
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-text btn-sm"
                  onClick={() => void handlePaste()}
                  aria-label="Paste URL from clipboard"
                >
                  Paste
                </button>
              )}
            </div>
          </div>

          <button
            type="submit"
            id="analyze-url-btn"
            className="btn btn-primary command-submit"
            disabled={!url.trim() || isLoading}
          >
            {isLoading ? (
              <>
                <span className="spinner" aria-hidden="true" />
                Analyzing…
              </>
            ) : (
              'Analyze'
            )}
          </button>
        </div>
      </form>

      {fromExtension && (
        <p className="extension-hint" role="status">
          Imported from browser extension
        </p>
      )}
    </section>
  );
}
