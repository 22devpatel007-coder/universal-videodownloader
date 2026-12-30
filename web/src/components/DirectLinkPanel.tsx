import { useState } from 'react';
import type { DirectProbeResponse } from '../api/types';
import { formatBytes } from '../utils/format';
import { IconFileDown, IconX, IconZap } from './Icons';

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

  return (
    <section className="glass-panel picker-card" aria-label="Direct link download details">
      <div className="media-header" style={{ alignItems: 'center' }}>
        <div
          className="brand-mark"
          style={{ width: 52, height: 52, borderRadius: 14, flexShrink: 0 }}
        >
          <IconZap size={24} />
        </div>
        <div className="media-meta">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
            <h2 className="media-title">{probe.filename || 'Direct Media File'}</h2>
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon"
              onClick={onClose}
              aria-label="Close direct link panel"
            >
              <IconX size={16} />
            </button>
          </div>
          <div className="media-byline tabular">
            <span className="badge badge-teal">Direct Stream</span>
            {probe.content_type && <span className="badge mono">{probe.content_type}</span>}
            {probe.content_encoding && probe.content_encoding.toLowerCase() !== 'identity' && (
              <span className="badge mono">{probe.content_encoding}</span>
            )}
            <span>Size: {formatBytes(probe.total_size ?? probe.content_length)}</span>
            {(probe.accept_ranges || probe.supports_resume) && (
              <span className="badge badge-emerald">Resume Supported</span>
            )}
          </div>
        </div>
      </div>

      <div className="picker-body">
        <div className="field-group">
          <label htmlFor="direct-filename-input" className="field-label">
            Save As Filename (Optional)
          </label>
          <input
            id="direct-filename-input"
            type="text"
            className="field-input"
            placeholder="video.mp4"
            value={filename}
            onChange={(e) => setFilename(e.target.value)}
          />
          <span className="field-hint">
            Uses a short-lived ticket from <code className="mono">/api/direct/ticket</code> and triggers
            your browser’s native download manager directly — safe for multi-GB files.
          </span>
        </div>

        <div className="picker-footer">
          <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--text-faint)', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '60%' }}>
            {probe.final_url || probe.url}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-lg"
            onClick={() => onDownload(filename.trim() || undefined)}
            disabled={isRequestingTicket}
          >
            {isRequestingTicket ? (
              <>
                <span className="spinner" aria-hidden="true" />
                Preparing Ticket…
              </>
            ) : (
              <>
                <IconFileDown size={18} />
                Save File
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
