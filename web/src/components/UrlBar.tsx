import { useRef, type FormEvent } from 'react';
import { IconClipboard, IconFilm, IconLink, IconSearch, IconX, IconZap } from './Icons';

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
    <section className="glass-panel panel-pad" aria-label="Media URL input">
      <div className="mode-tabs" role="tablist" aria-label="Analysis mode">
        <button
          type="button"
          role="tab"
          aria-selected={inputMode === 'extract'}
          className={`mode-tab ${inputMode === 'extract' ? 'active' : ''}`}
          onClick={() => onChangeMode('extract')}
        >
          <IconFilm size={14} />
          Video / Audio / Playlist
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={inputMode === 'direct'}
          className={`mode-tab ${inputMode === 'direct' ? 'active' : ''}`}
          onClick={() => onChangeMode('direct')}
        >
          <IconZap size={14} />
          Direct Link
        </button>
      </div>

      <form className="url-form" onSubmit={handleSubmit}>
        <div className="url-input-wrap">
          <span className="url-input-icon">
            <IconLink size={17} />
          </span>
          <label htmlFor="media-url-input" className="sr-only">
            {inputMode === 'extract' ? 'Paste video or playlist URL' : 'Paste direct media file URL'}
          </label>
          <input
            ref={inputRef}
            id="media-url-input"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            className="url-input"
            placeholder={
              inputMode === 'extract'
                ? 'Paste a public video, audio, or playlist URL…'
                : 'Paste a direct .mp4, .webm, .mkv, .mp3, or .m4a link…'
            }
            value={url}
            onChange={(e) => onChangeUrl(e.target.value)}
          />

          <div className="url-inline-actions">
            {url ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                onClick={() => {
                  onClear();
                  inputRef.current?.focus();
                }}
                aria-label="Clear URL"
                title="Clear"
              >
                <IconX size={15} />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void handlePaste()}
                aria-label="Paste URL from clipboard"
              >
                <IconClipboard size={15} />
                Paste
              </button>
            )}
          </div>
        </div>

        <button
          type="submit"
          id="analyze-url-btn"
          className="btn btn-primary btn-lg"
          disabled={!url.trim() || isLoading}
        >
          {isLoading ? (
            <>
              <span className="spinner" aria-hidden="true" />
              Analyzing…
            </>
          ) : (
            <>
              <IconSearch size={17} />
              Analyze
            </>
          )}
        </button>
      </form>

      <div className="url-meta-row">
        <span>
          {inputMode === 'extract'
            ? 'Inspect formats, codecs (AV1/VP9/H.264/Opus/AAC), HDR, FPS, and subtitles before saving.'
            : 'Probe direct file headers and stream natively via short-lived download ticket (no JS Blob buffering).'}
        </span>
        {fromExtension && (
          <span className="extension-hint" role="status">
            Imported from Chrome Extension (URL fragment cleared)
          </span>
        )}
      </div>
    </section>
  );
}
