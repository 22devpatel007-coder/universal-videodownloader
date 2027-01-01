import { useState } from 'react';
import type { DirectProbeResponse } from '../api/types';
import { formatBytes } from '../utils/format';
import { IconX } from './Icons';

interface DirectLinkPanelProps {
  probe: DirectProbeResponse;
  isRequestingTicket: boolean;
  onDownload: (filenameOverride?: string) => void;
  onClose: () => void;
}

export function DirectLinkPanel({
  probe,
  isRequestingTicket,
  onDownload,
  onClose,
}: DirectLinkPanelProps) {
  const [filename, setFilename] = useState(probe.filename || '');

  const metaParts: string[] = ['Direct'];
  if (probe.content_type) metaParts.push(probe.content_type);
  if (probe.content_encoding && probe.content_encoding.toLowerCase() !== 'identity') {
    metaParts.push(probe.content_encoding);
  }
  metaParts.push(formatBytes(probe.total_size ?? probe.content_length));
  if (probe.accept_ranges || probe.supports_resume) {
    metaParts.push('Resumable');
  }

  return (
    <section className="result-section" aria-label="Direct link download details">
      <div className="result-header">
        <div className="result-heading-block">
          <h2 className="result-title">{probe.filename || 'Direct Media File'}</h2>
          <p className="inline-meta tabular">
            {metaParts.map((part, i) => (
              <span key={`${part}-${i}`}>
                {i > 0 && (
                  <span className="meta-dot" aria-hidden="true">
                    ·
                  </span>
                )}
                <span className={i === 0 ? 'meta-key' : ''}>{part}</span>
              </span>
            ))}
          </p>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close direct link panel"
        >
          <IconX size={18} />
        </button>
      </div>

      <div className="direct-form-row">
        <div className="underline-field">
          <label htmlFor="direct-filename-input" className="field-label">
            Filename
          </label>
          <input
            id="direct-filename-input"
            type="text"
            className="underline-input"
            placeholder="video.mp4"
            value={filename}
            onChange={(e) => setFilename(e.target.value)}
          />
        </div>

        <button
          type="button"
          className="btn btn-primary btn-lg direct-save-btn"
          onClick={() => onDownload(filename.trim() || undefined)}
          disabled={isRequestingTicket}
        >
          {isRequestingTicket ? (
            <>
              <span className="spinner" aria-hidden="true" />
              Preparing…
            </>
          ) : (
            'Save File'
          )}
        </button>
      </div>

      <p className="direct-url-preview mono" title={probe.final_url || probe.url}>
        {probe.final_url || probe.url}
      </p>
    </section>
  );
}
