import { useEffect, useMemo, useState } from 'react';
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
import { IconFilm, IconX } from './Icons';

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
  const [cookiesText, setCookiesText] = useState<string>(
    cookiesAllowed && !isCloudMode ? defaultCookies : ''
  );
  const [showAllFormats, setShowAllFormats] = useState(false);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [probe.thumbnail]);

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
    () =>
      (probe.formats || []).find(
        (f) => f.format_id === (selectedFormatId || resolvedPresetFormatId)
      ) ?? null,
    [probe.formats, selectedFormatId, resolvedPresetFormatId]
  );
  const selectedIsVideoOnly = Boolean(
    selectedFormatObj &&
      (selectedFormatObj.has_video ??
        (Boolean(selectedFormatObj.vcodec) && selectedFormatObj.vcodec !== 'none')) &&
      !(
        selectedFormatObj.has_audio ??
        (Boolean(selectedFormatObj.acodec) && selectedFormatObj.acodec !== 'none')
      )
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

  const metaItems: string[] = [platformLabel];
  if (uploader) metaItems.push(uploader);
  if (durationVal != null && durationVal > 0) metaItems.push(formatDuration(durationVal));
  if (probe.is_live) metaItems.push('Live');
  if (probe.is_playlist && playlistCount != null) metaItems.push(`${playlistCount} items`);

  return (
    <section className="result-section" aria-label="Format and quality selector">
      {/* Media Metadata Header */}
      <div className="picker-head">
        <div className="thumb-wrap">
          {probe.thumbnail && !imgError ? (
            <img
              src={probe.thumbnail}
              alt={probe.title || 'Media thumbnail'}
              className="thumb-img"
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setImgError(true)}
            />
          ) : (
            <div className="thumb-fallback">
              <IconFilm size={28} />
            </div>
          )}
        </div>

        <div className="result-heading-block">
          <div className="result-title-row">
            <h2 className="result-title">{probe.title || 'Untitled Media'}</h2>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="Close format picker"
            >
              <IconX size={18} />
            </button>
          </div>

          <p className="inline-meta tabular">
            {metaItems.map((item, i) => (
              <span key={`${item}-${i}`}>
                {i > 0 && (
                  <span className="meta-dot" aria-hidden="true">
                    ·
                  </span>
                )}
                <span className={i === 0 ? 'meta-key' : ''}>{item}</span>
              </span>
            ))}
          </p>
        </div>
      </div>

      {/* Playlist Disambiguation */}
      {showPlaylistDisambiguation && (
        <div className="playlist-strip" role="group" aria-label="Playlist download scope">
          <div>
            <p className="playlist-strip-title">
              {probe.video_in_playlist
                ? 'Video inside a playlist'
                : `Playlist${probe.playlist_title ? ` — ${probe.playlist_title}` : ''}`}
            </p>
            <p className="playlist-strip-note">
              Current server downloads the single target URL only.
            </p>
          </div>
          <div className="playlist-options">
            <button
              type="button"
              className={`btn btn-sm ${playlistMode === 'single' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setPlaylistMode('single')}
              aria-pressed={playlistMode === 'single'}
            >
              Single Video
            </button>
            <button
              type="button"
              className={`btn btn-sm ${playlistMode === 'playlist' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setPlaylistMode('playlist')}
              aria-pressed={playlistMode === 'playlist'}
            >
              Entire Playlist{playlistCount != null ? ` (${playlistCount})` : ''}
            </button>
          </div>
        </div>
      )}

      {/* Preset Underline Filter Tabs */}
      <div className="picker-controls-bar">
        <div className="underline-tabs underline-tabs-flush" role="group" aria-label="Quality presets">
          {QUALITY_PRESETS.map((preset) => {
            const active = selectedPreset === preset.id && !selectedFormatId;
            return (
              <button
                key={preset.id}
                type="button"
                className={`underline-tab ${active ? 'active' : ''}`}
                onClick={() => handleSelectPreset(preset.id)}
                aria-pressed={active}
                title={preset.shortDesc}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {(probe.formats || []).length > 0 && (
          <button
            type="button"
            className="btn btn-text btn-sm"
            onClick={() => setShowAllFormats((prev) => !prev)}
          >
            {showAllFormats ? 'Filter by preset' : `All formats (${probe.formats?.length ?? 0})`}
          </button>
        )}
      </div>

      {/* Open Flat Formats Table */}
      {(probe.formats || []).length > 0 && (
        <div className="format-scroll">
          <table className="format-table">
            <thead>
              <tr>
                <th className="col-radio">
                  <span className="sr-only">Select</span>
                </th>
                <th>Quality</th>
                <th>Format</th>
                <th>Codec</th>
                <th>Detail</th>
                <th className="col-right">Size</th>
              </tr>
            </thead>
            <tbody>
              {displayedFormats.length === 0 ? (
                <tr>
                  <td colSpan={6} className="format-empty-cell">
                    No exact rows match this preset. Click Download for automatic best match.
                  </td>
                </tr>
              ) : (
                displayedFormats.map((fmt) => {
                  const isSelected = selectedFormatId === fmt.format_id;
                  const vCodec = normalizeVideoCodec(fmt.vcodec);
                  const aCodec = normalizeAudioCodec(fmt.acodec);
                  const hdr = isHdrFormat(fmt);
                  const estSize = getEstimatedSize(fmt);

                  const detailParts: string[] = [];
                  if (hdr) detailParts.push('HDR');
                  if (fmt.fps != null && fmt.fps > 30) detailParts.push(`${Math.round(fmt.fps)}fps`);
                  if (!vCodec) {
                    const audioKbps = fmt.abr ?? fmt.tbr ?? fmt.tbr_kbps;
                    if (audioKbps != null && audioKbps > 0) {
                      detailParts.push(`${Math.round(audioKbps)} kbps`);
                    }
                  } else {
                    const tbrVal = fmt.tbr ?? fmt.tbr_kbps;
                    if (tbrVal != null && tbrVal > 0) {
                      detailParts.push(
                        tbrVal >= 1000
                          ? `${(tbrVal / 1000).toFixed(1)} Mbps`
                          : `${Math.round(tbrVal)} kbps`
                      );
                    }
                  }

                  const codecLabel = [vCodec, aCodec].filter(Boolean).join(' · ') || '—';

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
                      <td className="col-radio">
                        <input
                          type="radio"
                          name="selected-format"
                          className="format-radio"
                          checked={isSelected}
                          onChange={() => setSelectedFormatId(fmt.format_id)}
                          aria-label={`Select format ${fmt.format_id} ${formatResolutionLabel(fmt)}`}
                        />
                      </td>
                      <td className="tabular format-quality-cell">
                        {formatResolutionLabel(fmt)}
                        {fmt.format_note && !vCodec && (
                          <span className="format-note-inline">{fmt.format_note}</span>
                        )}
                      </td>
                      <td className="mono format-ext-cell">{fmt.ext.toUpperCase()}</td>
                      <td className="text-secondary">{codecLabel}</td>
                      <td className="tabular text-muted">
                        {detailParts.length > 0 ? detailParts.join(' · ') : '—'}
                      </td>
                      <td className="tabular col-right text-secondary">
                        {estSize ? formatBytes(estSize) : '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Subtitles & Selected Output */}
      <div className="picker-options-row">
        <div className="underline-field">
          <label htmlFor="subtitle-select" className="field-label">
            Subtitles
          </label>
          <select
            id="subtitle-select"
            className="underline-select"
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
              Subtitles detected; muxing is unavailable on this server.
            </span>
          )}
        </div>

        <div className="underline-field">
          <span className="field-label">Selected Output</span>
          <div className="underline-readonly tabular">
            {selectedFormatId
              ? `Format #${selectedFormatId}`
              : resolvedPresetFormatId
                ? `${QUALITY_PRESETS.find((p) => p.id === selectedPreset)?.label} (#${resolvedPresetFormatId})`
                : `${QUALITY_PRESETS.find((p) => p.id === selectedPreset)?.label} · Auto-merge`}
          </div>
        </div>
      </div>

      {/* Optional Cookies Disclosure */}
      <details className="cookies-disclosure">
        <summary>
          <span>Optional Cookies</span>
          <span className="cookies-summary-meta">
            {canUseCookies ? 'Local companion only' : 'Disabled in Cloud'}
          </span>
        </summary>
        <div className="cookies-body">
          {canUseCookies ? (
            <>
              <p className="field-hint">
                Netscape format only, sent directly to your Local Companion and never stored
                remotely.
              </p>
              <textarea
                className="tonal-textarea"
                placeholder="# Netscape HTTP Cookie File&#10;.example.com	TRUE	/	TRUE	..."
                value={cookiesText}
                onChange={(e) => setCookiesText(e.target.value)}
                aria-label="Netscape cookies.txt content for this download"
              />
            </>
          ) : (
            <p className="field-hint">
              Cookies are disabled in Cloud mode. Switch to Local Companion (127.0.0.1:8787) in
              Settings to use local cookies.
            </p>
          )}
        </div>
      </details>

      {/* Action Footer */}
      <div className="picker-footer">
        <p className="picker-footer-summary">
          {selectedFormatId || resolvedPresetFormatId
            ? `Format ${selectedFormatId || resolvedPresetFormatId}${
                selectedIsVideoOnly ? ' · Video only (no audio track)' : ''
              }`
            : 'Best matching video and audio streams.'}
        </p>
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
          ) : showPlaylistDisambiguation && playlistMode === 'playlist' ? (
            'Download Playlist'
          ) : (
            'Download'
          )}
        </button>
      </div>
    </section>
  );
}
