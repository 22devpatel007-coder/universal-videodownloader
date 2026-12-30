import { useMemo, useState } from 'react';
import {
  QUALITY_PRESETS,
  type CreateJobRequest,
  type PlaylistChoice,
  type PresetId,
  type ProbeResponse,
} from '../api/types';
import {
  filterFormatsByPreset,
  formatBytes,
  formatDuration,
  formatResolutionLabel,
  getEstimatedSize,
  isHdrFormat,
  normalizeAudioCodec,
  normalizeVideoCodec,
  resolvePresetFormatId,
} from '../utils/format';
import { IconCookie, IconDownload, IconFilm, IconList, IconX } from './Icons';

interface FormatPickerProps {
  probe: ProbeResponse;
  cookiesAllowed: boolean;
  isCloudMode: boolean;
  defaultCookies: string;
  isSubmitting: boolean;
  onDownload: (request: CreateJobRequest) => void;
  onClose: () => void;
}

export function FormatPicker({
  probe,
  cookiesAllowed,
  isCloudMode,
  defaultCookies,
  isSubmitting,
  onDownload,
  onClose,
}: FormatPickerProps) {
  const [selectedPreset, setSelectedPreset] = useState<PresetId>('best');
  const [selectedFormatId, setSelectedFormatId] = useState<string>('');
  const [subtitleLang, setSubtitleLang] = useState<string>('');
  const [playlistMode, setPlaylistMode] = useState<PlaylistChoice>(
    probe.video_in_playlist ? 'single' : probe.is_playlist ? 'playlist' : 'single'
  );
  const [cookiesText, setCookiesText] = useState<string>(cookiesAllowed && !isCloudMode ? defaultCookies : '');
  const [showAllFormats, setShowAllFormats] = useState(false);

  const showPlaylistDisambiguation = Boolean(probe.is_playlist || probe.video_in_playlist);
  const filteredFormats = useMemo(
    () => filterFormatsByPreset(probe.formats || [], selectedPreset),
    [probe.formats, selectedPreset]
  );

  const displayedFormats = showAllFormats ? probe.formats || [] : filteredFormats;
  const resolvedPresetFormatId = useMemo(
    () => (selectedFormatId ? undefined : resolvePresetFormatId(probe.formats || [], selectedPreset)),
    [probe.formats, selectedFormatId, selectedPreset]
  );
  const selectedFormatObj = useMemo(
    () => (probe.formats || []).find((f) => f.format_id === (selectedFormatId || resolvedPresetFormatId)) ?? null,
    [probe.formats, selectedFormatId, resolvedPresetFormatId]
  );
  const selectedIsVideoOnly = Boolean(
    selectedFormatObj &&
      (selectedFormatObj.has_video ?? (Boolean(selectedFormatObj.vcodec) && selectedFormatObj.vcodec !== 'none')) &&
      !(selectedFormatObj.has_audio ?? (Boolean(selectedFormatObj.acodec) && selectedFormatObj.acodec !== 'none'))
  );

  const allSubtitles = useMemo(() => {
    const manual = (probe.subtitles || []).map((s) => ({
      ...s,
      is_auto: Boolean(s.is_auto ?? s.auto_generated),
    }));
    const auto = (probe.auto_subtitles || []).map((s) => ({ ...s, is_auto: true }));
    const seen = new Set<string>();
    const out = [];
    for (const s of [...manual, ...auto]) {
      const key = `${s.lang}:${s.is_auto ? 'auto' : 'manual'}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(s);
      }
    }
    return out;
  }, [probe.subtitles, probe.auto_subtitles]);

  const handleSelectPreset = (preset: PresetId) => {
    setSelectedPreset(preset);
    setSelectedFormatId('');
  };

  const handleStartDownload = () => {
    const effectiveFormatId = selectedFormatId || resolvedPresetFormatId;
    const req: CreateJobRequest = {
      url: probe.webpage_url || probe.canonical_url || probe.url,
      preset: effectiveFormatId ? undefined : selectedPreset,
      format_id: effectiveFormatId || undefined,
      subtitle_lang: subtitleLang || null,
      playlist_mode: showPlaylistDisambiguation ? playlistMode : 'single',
      filename_hint: probe.title || null,
    };

    if (cookiesAllowed && !isCloudMode && cookiesText.trim()) {
      req.cookies_file_content = cookiesText.trim();
      req.cookies_txt = cookiesText.trim();
    }

    onDownload(req);
  };

  const canUseCookies = cookiesAllowed && !isCloudMode;
  const uploader = probe.uploader || probe.channel;
  const platformLabel = probe.platform || probe.extractor || 'Web Media';
  const durationVal = probe.duration ?? probe.duration_secs;
  const playlistCount =
    probe.playlist_count ??
    probe.playlist_entries?.length ??
    probe.entries?.length ??
    null;

  return (
    <section className="glass-panel picker-card" aria-label="Format and quality selector">
      {/* Media Metadata Header */}
      <div className="media-header">
        <div className="thumb-wrap">
          {probe.thumbnail ? (
            <img
              src={probe.thumbnail}
              alt={probe.title || 'Media thumbnail'}
              className="thumb-img"
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="thumb-fallback">
              <IconFilm size={32} />
            </div>
          )}
          {durationVal != null && durationVal > 0 && (
            <span className="thumb-duration tabular">{formatDuration(durationVal)}</span>
          )}
        </div>

        <div className="media-meta">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', alignItems: 'flex-start' }}>
            <h2 className="media-title">{probe.title || 'Untitled Media'}</h2>
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon"
              onClick={onClose}
              aria-label="Close format picker"
            >
              <IconX size={16} />
            </button>
          </div>

          <div className="media-byline">
            <span className="badge badge-teal">{platformLabel}</span>
            {uploader && <span>{uploader}</span>}
            {probe.is_live && <span className="badge badge-rose">LIVE</span>}
            {probe.is_playlist && playlistCount != null && (
              <span className="badge badge-sky">
                <IconList size={12} /> {playlistCount} items
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Playlist Disambiguation Banner */}
      {showPlaylistDisambiguation && (
        <div className="playlist-choice-banner" role="group" aria-label="Playlist download scope">
          <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)' }}>
            {probe.video_in_playlist
              ? 'This link points to a video inside a playlist.'
              : `Playlist detected${probe.playlist_title ? `: ${probe.playlist_title}` : ''}.`}
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
            Note: the current backend downloads the single target URL only; full playlist batch queueing is not yet supported.
          </div>
          <div className="playlist-options">
            <button
              type="button"
              className={`choice-pill ${playlistMode === 'single' ? 'active' : ''}`}
              onClick={() => setPlaylistMode('single')}
              aria-pressed={playlistMode === 'single'}
            >
              Single Video Only
            </button>
            <button
              type="button"
              className={`choice-pill ${playlistMode === 'playlist' ? 'active' : ''}`}
              onClick={() => setPlaylistMode('playlist')}
              aria-pressed={playlistMode === 'playlist'}
            >
              Entire Playlist
              {playlistCount != null ? ` (${playlistCount})` : ''}
            </button>
          </div>
        </div>
      )}

      {/* Body Controls */}
      <div className="picker-body">
        {/* Quick Quality Presets */}
        <div>
          <span className="section-label">Quick Quality Presets</span>
          <div className="preset-grid" role="group" aria-label="Quality presets">
            {QUALITY_PRESETS.map((preset) => {
              const active = selectedPreset === preset.id && !selectedFormatId;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`preset-chip ${active ? 'active' : ''}`}
                  onClick={() => handleSelectPreset(preset.id)}
                  aria-pressed={active}
                >
                  <span className="preset-chip-label">{preset.label}</span>
                  <span className="preset-chip-desc">{preset.shortDesc}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Detailed Formats Table */}
        {(probe.formats || []).length > 0 && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.55rem' }}>
              <span className="section-label" style={{ marginBottom: 0 }}>
                Detailed Formats ({displayedFormats.length})
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowAllFormats((prev) => !prev)}
              >
                {showAllFormats ? 'Filter by Preset' : 'Show All Formats'}
              </button>
            </div>

            <div className="format-table-wrap">
              <div className="format-scroll">
                <table className="format-table">
                  <thead>
                    <tr>
                      <th>Select</th>
                      <th>Quality</th>
                      <th>Container</th>
                      <th>Codecs</th>
                      <th>Details</th>
                      <th>Est. Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedFormats.length === 0 ? (
                      <tr>
                        <td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '1rem' }}>
                          No exact format rows match this preset. Click &ldquo;Download&rdquo; to let the backend pick the best match automatically.
                        </td>
                      </tr>
                    ) : (
                      displayedFormats.map((fmt) => {
                        const isSelected = selectedFormatId === fmt.format_id;
                        const vCodec = normalizeVideoCodec(fmt.vcodec);
                        const aCodec = normalizeAudioCodec(fmt.acodec);
                        const hdr = isHdrFormat(fmt);
                        const estSize = getEstimatedSize(fmt);

                        return (
                          <tr
                            key={fmt.format_id}
                            className={isSelected ? 'selected' : ''}
                            onClick={() =>
                              setSelectedFormatId((prev) =>
                                prev === fmt.format_id ? '' : fmt.format_id
                              )
                            }
                          >
                            <td>
                              <input
                                type="radio"
                                name="selected-format"
                                checked={isSelected}
                                onChange={() => setSelectedFormatId(fmt.format_id)}
                                aria-label={`Select format ${fmt.format_id} ${formatResolutionLabel(fmt)}`}
                                style={{ accentColor: 'var(--accent)' }}
                              />
                            </td>
                            <td className="tabular" style={{ fontWeight: 600 }}>
                              {formatResolutionLabel(fmt)}
                              {fmt.format_note && !vCodec && (
                                <span style={{ color: 'var(--text-muted)', fontWeight: 400, marginLeft: 6 }}>
                                  {fmt.format_note}
                                </span>
                              )}
                            </td>
                            <td>
                              <span className="badge mono">{fmt.ext}</span>
                            </td>
                            <td>
                              <div className="format-badges">
                                {vCodec && <span className="badge badge-teal">{vCodec}</span>}
                                {aCodec && <span className="badge badge-sky">{aCodec}</span>}
                                {!vCodec && !aCodec && <span style={{ color: 'var(--text-faint)' }}>—</span>}
                              </div>
                            </td>
                            <td>
                              <div className="format-badges tabular">
                                {hdr && <span className="badge badge-amber">HDR</span>}
                                {fmt.fps != null && fmt.fps > 30 && (
                                  <span className="badge badge-emerald">{Math.round(fmt.fps)}fps</span>
                                )}
                                {(() => {
                                  if (!vCodec) {
                                    const audioKbps = fmt.abr ?? fmt.tbr ?? fmt.tbr_kbps;
                                    if (audioKbps != null && audioKbps > 0) {
                                      return (
                                        <span style={{ color: 'var(--text-muted)' }}>
                                          {Math.round(audioKbps)} kbps
                                        </span>
                                      );
                                    }
                                    return null;
                                  }
                                  const tbrVal = fmt.tbr ?? fmt.tbr_kbps;
                                  if (tbrVal != null && tbrVal > 0) {
                                    return (
                                      <span style={{ color: 'var(--text-muted)' }}>
                                        {tbrVal >= 1000
                                          ? `${(tbrVal / 1000).toFixed(1)} Mbps`
                                          : `${Math.round(tbrVal)} kbps`}
                                      </span>
                                    );
                                  }
                                  return null;
                                })()}
                              </div>
                            </td>
                            <td className="tabular" style={{ color: 'var(--text-secondary)' }}>
                              {estSize ? formatBytes(estSize) : '—'}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Subtitles & Optional Local-Only Cookies */}
        <div className="picker-options-row">
          <div className="field-group">
            <label htmlFor="subtitle-select" className="field-label">
              Subtitles (Optional)
            </label>
            <select
              id="subtitle-select"
              className="field-select"
              value={subtitleLang}
              onChange={(e) => setSubtitleLang(e.target.value)}
            >
              <option value="">None</option>
              {allSubtitles.map((sub) => (
                <option key={`${sub.lang}-${sub.is_auto ? 'a' : 'm'}`} value={sub.lang}>
                  {sub.name || sub.lang.toUpperCase()}
                  {sub.is_auto ? ' (Auto)' : ''}
                </option>
              ))}
            </select>
            {allSubtitles.length > 0 && (
              <span className="field-hint">
                Note: subtitle embedding is not yet applied by the current backend.
              </span>
            )}
          </div>

          <div className="field-group">
            <span className="field-label">Selected Output</span>
            <div
              className="field-input tabular"
              style={{ display: 'flex', alignItems: 'center', color: 'var(--accent-bright)' }}
            >
              {selectedFormatId
                ? `Custom Format #${selectedFormatId}`
                : resolvedPresetFormatId
                  ? `${QUALITY_PRESETS.find((p) => p.id === selectedPreset)?.label} Preset (#${resolvedPresetFormatId})`
                  : QUALITY_PRESETS.find((p) => p.id === selectedPreset)?.label +
                    ' Preset (Auto-Merge)'}
            </div>
          </div>
        </div>

        <details className="cookies-disclosure">
          <summary>
            <IconCookie size={15} />
            <span>Optional Cookies (Local Companion Only)</span>
            {!canUseCookies && <span className="badge badge-amber">Disabled in Cloud</span>}
          </summary>
          <div className="cookies-body">
            {canUseCookies ? (
              <>
                <div className="warning-box">
                  Only paste Netscape-format cookies exported from your own browser if a public/authorized
                  video requires login or age check. Cookies are sent directly to your Local Companion
                  and are never logged or stored remotely.
                </div>
                <textarea
                  className="field-textarea"
                  placeholder="# Netscape HTTP Cookie File&#10;.example.com	TRUE	/	TRUE	..."
                  value={cookiesText}
                  onChange={(e) => setCookiesText(e.target.value)}
                  aria-label="Netscape cookies.txt content for this download"
                />
              </>
            ) : (
              <div className="warning-box">
                Cookies are strictly disabled in Cloud Demo mode to protect your account credentials.
                Switch to your private Local Companion (127.0.0.1:8787) in Settings to use cookies locally.
              </div>
            )}
          </div>
        </details>

        {/* Action Footer */}
        <div className="picker-footer">
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            {selectedFormatId || resolvedPresetFormatId
              ? `Format ID: ${selectedFormatId || resolvedPresetFormatId}${
                  selectedIsVideoOnly ? ' (video-only stream; no audio track)' : ''
                }`
              : 'Automatically selects the best matching video + audio streams and remuxes cleanly.'}
          </div>
          <button
            type="button"
            id="start-download-btn"
            className="btn btn-primary btn-lg"
            onClick={handleStartDownload}
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <>
                <span className="spinner" aria-hidden="true" />
                Queueing…
              </>
            ) : (
              <>
                <IconDownload size={18} />
                {showPlaylistDisambiguation && playlistMode === 'playlist'
                  ? 'Download Playlist'
                  : 'Download'}
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
