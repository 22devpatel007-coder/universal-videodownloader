import type { FormatOption, PresetId } from '../api/types.js';

export function formatBytes(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  const decimals = exp === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[exp]}`;
}

export function formatSpeed(bps?: number | null): string {
  if (bps == null || !Number.isFinite(bps) || bps <= 0) return '—';
  return `${formatBytes(bps)}/s`;
}

export function formatDuration(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatEta(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 1) return '<1s';
  const total = Math.round(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export interface HashPayload {
  url: string | null;
  source: string | null;
}

/**
 * Parse `#url=<encoded>&source=extension` safely from a location.hash string.
 * Only accepts http:// or https:// URLs.
 */
export function parseHashPayload(hash: string): HashPayload {
  const cleaned = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!cleaned) return { url: null, source: null };

  const params = new URLSearchParams(cleaned);
  const rawUrl = params.get('url');
  const source = params.get('source');

  if (!rawUrl) return { url: null, source };

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return { url: parsed.toString(), source };
    }
  } catch {
    return { url: null, source };
  }
  return { url: null, source };
}

export function isValidHttpUrl(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const DIRECT_MEDIA_EXTENSIONS = new Set([
  'mp4',
  'webm',
  'mkv',
  'mov',
  'm4v',
  'avi',
  'flv',
  'ogv',
  'mp3',
  'm4a',
  'aac',
  'opus',
  'ogg',
  'flac',
  'wav',
]);

export function looksLikeDirectMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    const pathname = parsed.pathname.toLowerCase();
    const dot = pathname.lastIndexOf('.');
    if (dot === -1) return false;
    const ext = pathname.slice(dot + 1);
    return DIRECT_MEDIA_EXTENSIONS.has(ext);
  } catch {
    return false;
  }
}

export function normalizeVideoCodec(codec?: string | null): string | null {
  if (!codec || codec === 'none') return null;
  const c = codec.toLowerCase();
  if (c.startsWith('av01') || c.includes('av1')) return 'AV1';
  if (c.startsWith('vp09') || c.startsWith('vp9')) return 'VP9';
  if (c.startsWith('vp08') || c.startsWith('vp8')) return 'VP8';
  if (c.startsWith('avc1') || c.includes('h264') || c.includes('x264')) return 'H.264';
  if (c.startsWith('hev1') || c.startsWith('hvc1') || c.includes('h265') || c.includes('hevc')) return 'HEVC';
  return codec.split('.')[0].toUpperCase();
}

export function normalizeAudioCodec(codec?: string | null): string | null {
  if (!codec || codec === 'none') return null;
  const c = codec.toLowerCase();
  if (c.includes('opus')) return 'Opus';
  if (c.startsWith('mp4a') || c.includes('aac')) return 'AAC';
  if (c.includes('vorbis')) return 'Vorbis';
  if (c.includes('flac')) return 'FLAC';
  if (c.includes('mp3')) return 'MP3';
  if (c.includes('ec-3') || c.includes('eac3')) return 'EAC3';
  if (c.includes('ac-3') || c.includes('ac3')) return 'AC3';
  return codec.split('.')[0].toUpperCase();
}

export function isHdrFormat(fmt: FormatOption): boolean {
  const dr = (fmt.dynamic_range || '').toUpperCase();
  const note = (fmt.format_note || '').toUpperCase();
  return dr.includes('HDR') || dr.includes('DV') || dr.includes('HLG') || note.includes('HDR');
}

export function formatResolutionLabel(fmt: FormatOption): string {
  if (fmt.height && fmt.height > 0) {
    if (fmt.height >= 2160) return '4K (2160p)';
    if (fmt.height >= 1440) return '1440p';
    return `${fmt.height}p`;
  }
  if (fmt.resolution && fmt.resolution !== 'audio only') {
    return fmt.resolution;
  }
  const hasVideo = fmt.has_video ?? (Boolean(fmt.vcodec) && fmt.vcodec !== 'none');
  return hasVideo ? 'Video' : 'Audio';
}

export function getEstimatedSize(fmt: FormatOption): number | null {
  if (typeof fmt.filesize === 'number' && fmt.filesize > 0) return fmt.filesize;
  if (typeof fmt.filesize_approx === 'number' && fmt.filesize_approx > 0) return fmt.filesize_approx;
  return null;
}

export function filterFormatsByPreset(formats: FormatOption[], preset: PresetId): FormatOption[] {
  const isVideo = (f: FormatOption) => f.has_video ?? (Boolean(f.vcodec) && f.vcodec !== 'none');
  const isAudio = (f: FormatOption) => f.has_audio ?? (Boolean(f.acodec) && f.acodec !== 'none');

  if (preset === 'audio') {
    return formats
      .filter((f) => !isVideo(f) && isAudio(f))
      .sort((a, b) => (b.abr ?? b.tbr ?? b.tbr_kbps ?? 0) - (a.abr ?? a.tbr ?? a.tbr_kbps ?? 0));
  }

  const maxMap: Record<Exclude<PresetId, 'audio'>, number | null> = {
    best: null,
    '4k': 2160,
    '1440p': 1440,
    '1080p': 1080,
    '720p': 720,
    '480p': 480,
    '360p': 360,
  };
  const maxHeight = maxMap[preset];

  return formats
    .filter((f) => {
      if (!isVideo(f)) return false;
      if (maxHeight == null) return true;
      return f.height == null || f.height <= maxHeight;
    })
    .sort((a, b) => {
      const hDiff = (b.height || 0) - (a.height || 0);
      if (hDiff !== 0) return hDiff;
      const fpsDiff = (b.fps || 0) - (a.fps || 0);
      if (fpsDiff !== 0) return fpsDiff;
      return (b.tbr ?? b.tbr_kbps ?? b.vbr ?? 0) - (a.tbr ?? a.tbr_kbps ?? a.vbr ?? 0);
    });
}

/**
 * Picks a valid single format_id for a height-capped video preset.
 * Prefers a muxed video+audio stream so `-f <id>` retains audio on the backend.
 * Leaves `best` and `audio` undefined so the backend uses `bv*+ba/b` / `bestaudio/best`.
 */
export function resolvePresetFormatId(formats: FormatOption[], preset: PresetId): string | undefined {
  if (preset === 'best' || preset === 'audio') return undefined;
  const candidates = filterFormatsByPreset(formats, preset);
  if (candidates.length === 0) return undefined;
  const hasAudio = (f: FormatOption) => f.has_audio ?? (Boolean(f.acodec) && f.acodec !== 'none');
  const muxed = candidates.find(hasAudio);
  return (muxed ?? candidates[0]).format_id || undefined;
}
