export type BackendMode = 'local' | 'cloud' | 'custom';

export type JobStatus =
  | 'queued'
  | 'preparing'
  | 'downloading'
  | 'remuxing'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export function isJobStatusActive(status: JobStatus): boolean {
  return (
    status === 'queued' ||
    status === 'preparing' ||
    status === 'downloading' ||
    status === 'remuxing'
  );
}

export type PlaylistChoice = 'single' | 'playlist';

export interface BackendConfig {
  mode: BackendMode;
  baseUrl: string;
  token: string;
  rememberToken: boolean;
}

export interface HealthResponse {
  status: string;
  mode?: string;
  version?: string;
  timestamp?: string;
  pairing_required?: boolean;
  cookies_allowed?: boolean;
  uptime_seconds?: number;
}

export interface EngineCapabilities {
  engine_name: string;
  ytdlp_available: boolean;
  ffmpeg_available: boolean;
  deno_available: boolean;
}

export interface CapabilitiesResponse {
  mode: 'local' | 'cloud' | string;
  cookies_allowed?: boolean;
  allow_cookies?: boolean;
  pairing_required?: boolean;
  require_pairing?: boolean;
  allow_local_urls?: boolean;
  direct_downloads?: boolean;
  parallel_range_enabled?: boolean;
  playlist_support?: boolean;
  max_file_size_bytes?: number | null;
  max_file_bytes?: number | null;
  max_concurrent_jobs?: number;
  rate_limit_per_min?: number;
  allowed_origins?: string[];
  disk_free_bytes?: number | null;
  free_disk_bytes?: number | null;
  engine?: EngineCapabilities;
}

export interface PairResponse {
  token: string;
  mode?: string;
  expires_at?: string | null;
}

export interface PairStatusResponse {
  paired: boolean;
  pairing_required?: boolean;
  require_pairing?: boolean;
  locked?: boolean;
  retry_after_secs?: number | null;
  mode?: string;
}

export interface ApiErrorPayload {
  code?: string;
  message?: string;
  detail?: string;
  hint?: string;
  retryable?: boolean;
  retry_after_secs?: number | null;
}

export interface FormatOption {
  format_id: string;
  ext: string;
  resolution?: string | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  vcodec?: string | null;
  acodec?: string | null;
  filesize?: number | null;
  filesize_approx?: number | null;
  tbr?: number | null;
  tbr_kbps?: number | null;
  vbr?: number | null;
  abr?: number | null;
  dynamic_range?: string | null;
  format_note?: string | null;
  has_video?: boolean;
  has_audio?: boolean;
  language?: string | null;
  protocol?: string | null;
}

export interface SubtitleTrack {
  lang: string;
  name?: string;
  ext?: string;
  is_auto?: boolean;
  auto_generated?: boolean;
}

export interface PlaylistEntrySummary {
  index?: number;
  id?: string;
  title?: string;
  url?: string;
  duration?: number | null;
  duration_secs?: number | null;
  uploader?: string | null;
  thumbnail?: string | null;
}

export interface ProbeResponse {
  url: string;
  canonical_url?: string;
  id?: string;
  title: string;
  uploader?: string | null;
  channel?: string | null;
  duration?: number | null;
  duration_secs?: number | null;
  thumbnail?: string | null;
  extractor?: string | null;
  platform?: string | null;
  webpage_url?: string | null;
  is_playlist: boolean;
  video_in_playlist?: boolean;
  playlist_count?: number | null;
  playlist_title?: string | null;
  entries?: PlaylistEntrySummary[];
  playlist_entries?: PlaylistEntrySummary[];
  formats: FormatOption[];
  subtitles?: SubtitleTrack[];
  auto_subtitles?: SubtitleTrack[];
  is_live?: boolean;
  direct_url?: boolean;
  cookies_used?: boolean;
}

export interface DirectProbeRawResponse {
  url?: string;
  final_url?: string;
  filename?: string;
  content_type?: string | null;
  content_encoding?: string | null;
  content_length?: number | null;
  total_size?: number | null;
  accept_ranges?: boolean;
  supports_resume?: boolean;
  etag?: string | null;
  last_modified?: string | null;
  is_media?: boolean;
  status_code?: number;
}

export interface DirectProbeResponse {
  url: string;
  final_url: string;
  content_length: number | null;
  total_size: number | null;
  accept_ranges: boolean;
  supports_resume: boolean;
  filename: string;
  content_type?: string | null;
  content_encoding?: string | null;
  etag?: string | null;
  last_modified?: string | null;
  is_media?: boolean;
  status_code?: number;
}

export function deriveFilenameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      let decoded = last;
      try {
        decoded = decodeURIComponent(last);
      } catch {
        // Keep raw path segment when percent-encoding is malformed
      }
      const cleaned = decoded.trim();
      if (cleaned && cleaned !== '.' && cleaned !== '..') {
        return cleaned;
      }
    }
  } catch {
    // Fall through to safe default
  }
  return 'download.bin';
}

export function normalizeDirectProbeResponse(
  raw: DirectProbeRawResponse,
  requestUrl: string
): DirectProbeResponse {
  const finalUrl = raw.final_url || raw.url || requestUrl;
  const url = raw.url || finalUrl;
  const size =
    typeof raw.total_size === 'number' && Number.isFinite(raw.total_size)
      ? raw.total_size
      : typeof raw.content_length === 'number' && Number.isFinite(raw.content_length)
        ? raw.content_length
        : null;
  const acceptRanges = Boolean(raw.accept_ranges ?? raw.supports_resume);
  const supportsResume = Boolean(raw.supports_resume ?? raw.accept_ranges);
  const filename =
    raw.filename && raw.filename.trim()
      ? raw.filename.trim()
      : deriveFilenameFromUrl(finalUrl);

  return {
    url,
    final_url: finalUrl,
    content_length: size,
    total_size: size,
    accept_ranges: acceptRanges,
    supports_resume: supportsResume,
    filename,
    content_type: raw.content_type ?? null,
    content_encoding: raw.content_encoding ?? null,
    etag: raw.etag ?? null,
    last_modified: raw.last_modified ?? null,
    is_media: raw.is_media,
    status_code: raw.status_code,
  };
}

export interface DirectTicketResponse {
  ticket: string;
  download_url: string;
  stream_url?: string;
  url?: string;
  filename?: string;
  expires_at?: string;
  expires_in_secs?: number;
  remaining_uses?: number;
}

export interface DownloadTicketResponse {
  ticket: string;
  download_url: string;
  url?: string;
  stream_url?: string;
  filename?: string;
  expires_at?: string;
  expires_in_secs?: number;
  remaining_uses?: number;
}

export interface CreateJobRequest {
  url: string;
  format_id?: string;
  preset?: PresetId;
  output_ext?: string;
  subtitle_lang?: string | null;
  playlist_mode?: PlaylistChoice;
  cookies_file_content?: string | null;
  cookies_txt?: string | null;
  cookies_browser?: string | null;
  filename_hint?: string | null;
}

export interface JobRecord {
  id: string;
  url: string;
  engine?: 'media' | 'direct_range' | string;
  title?: string | null;
  thumbnail?: string | null;
  platform?: string | null;
  status: JobStatus;
  progress?: number; // 0..100 (legacy/optional)
  percent?: number | null;
  downloaded_bytes?: number;
  total_bytes?: number | null;
  size_bytes?: number | null;
  speed_bps?: number | null;
  eta_seconds?: number | null;
  eta_secs?: number | null;
  format_id?: string | null;
  audio_only?: boolean;
  container?: string | null;
  content_type?: string | null;
  preset?: string | null;
  filename?: string | null;
  output_ext?: string | null;
  filesize?: number | null;
  error?: ApiErrorPayload | null;
  error_code?: string | null;
  error_message?: string | null;
  error_hint?: string | null;
  playlist_index?: number | null;
  playlist_total?: number | null;
  created_at?: string;
  updated_at?: string;
}

export function extractJobError(
  job: Pick<JobRecord, 'error' | 'error_code' | 'error_message' | 'error_hint'>
): { code?: string; message?: string; hint?: string } | null {
  const code = job.error?.code || job.error_code || undefined;
  const message = job.error?.message || job.error_message || undefined;
  const hint = job.error?.hint || job.error_hint || undefined;
  if (!code && !message && !hint) return null;
  return { code, message, hint };
}

export type PresetId =
  | 'best'
  | '4k'
  | '1440p'
  | '1080p'
  | '720p'
  | '480p'
  | '360p'
  | 'audio';

export interface PresetDefinition {
  id: PresetId;
  label: string;
  shortDesc: string;
  maxHeight: number | null;
  audioOnly: boolean;
}

export const QUALITY_PRESETS: PresetDefinition[] = [
  { id: 'best', label: 'Best', shortDesc: 'Highest available', maxHeight: null, audioOnly: false },
  { id: '4k', label: '4K', shortDesc: '2160p UHD', maxHeight: 2160, audioOnly: false },
  { id: '1440p', label: '1440p', shortDesc: 'QHD', maxHeight: 1440, audioOnly: false },
  { id: '1080p', label: '1080p', shortDesc: 'Full HD', maxHeight: 1080, audioOnly: false },
  { id: '720p', label: '720p', shortDesc: 'HD', maxHeight: 720, audioOnly: false },
  { id: '480p', label: '480p', shortDesc: 'SD', maxHeight: 480, audioOnly: false },
  { id: '360p', label: '360p', shortDesc: 'Data saver', maxHeight: 360, audioOnly: false },
  { id: 'audio', label: 'Audio Only', shortDesc: 'MP3 / M4A / Opus', maxHeight: null, audioOnly: true },
];

export type ErrorActionKind = 'open-settings' | 'pair' | 'enable-local' | 'retry' | 'none';

export interface ErrorInfo {
  title: string;
  description: string;
  hint: string;
  action: ErrorActionKind;
  actionLabel?: string;
}

export const ERROR_CODE_MAP: Record<string, ErrorInfo> = {
  DRM_PROTECTED: {
    title: 'DRM-Protected Stream',
    description: 'This media is protected by Digital Rights Management (Widevine/FairPlay/PlayReady).',
    hint: 'Universal Video Downloader strictly respects DRM and only downloads public, non-DRM media you are authorized to save.',
    action: 'none',
  },
  BOT_CHECK_REQUIRED: {
    title: 'Site Verification Required',
    description: 'The source platform asked for a bot check or interactive sign-in.',
    hint: 'Switch to Local Companion mode and optionally supply your own exported Netscape cookies.txt file from your browser.',
    action: 'open-settings',
    actionLabel: 'Open Settings',
  },
  COOKIES_DISABLED_IN_CLOUD: {
    title: 'Cookies Disabled in Cloud Mode',
    description: 'For your security, personal session cookies are never accepted by Cloud Demo servers.',
    hint: 'Clear the cookies field or switch to your private Local Companion (127.0.0.1:8787) to use cookies locally.',
    action: 'enable-local',
    actionLabel: 'Switch to Local',
  },
  PAIRING_REQUIRED: {
    title: 'Companion Pairing Required',
    description: 'Your Local Companion requires a valid pairing token before processing requests.',
    hint: 'Copy the 6-digit pairing code or token from your companion terminal and pair it in Settings.',
    action: 'pair',
    actionLabel: 'Pair Companion',
  },
  UNAUTHORIZED: {
    title: 'Companion Authorization Required',
    description: 'Missing or invalid companion token.',
    hint: 'Pair this browser using the 6-digit code shown by your Local Companion or update your token in Settings.',
    action: 'pair',
    actionLabel: 'Pair Companion',
  },
  PAIRING_LOCKED: {
    title: 'Pairing Temporarily Locked',
    description: 'Too many failed pairing attempts were detected.',
    hint: 'Wait a moment before trying the 6-digit pairing code again.',
    action: 'retry',
    actionLabel: 'Try Again',
  },
  INVALID_TICKET: {
    title: 'Download Ticket Expired',
    description: 'The short-lived download ticket is invalid, expired, or already used.',
    hint: 'Click Save File again to issue a fresh download ticket.',
    action: 'retry',
    actionLabel: 'Retry',
  },
  DISK_FULL: {
    title: 'Insufficient Disk Space',
    description: 'The backend host ran out of free storage while preparing this download.',
    hint: 'Delete completed/old jobs or free space on your download directory before starting a new download.',
    action: 'none',
  },
  INSUFFICIENT_STORAGE: {
    title: 'Insufficient Disk Space',
    description: 'Not enough free disk space in the backend download directory.',
    hint: 'Delete completed/old jobs or free space on disk before starting a new download.',
    action: 'none',
  },
  FILE_TOO_LARGE: {
    title: 'File Exceeds Server Limit',
    description: 'This media is larger than the backend’s configured MAX_FILE_BYTES limit.',
    hint: 'Choose a lower resolution preset or run your own Local Companion with a higher limit.',
    action: 'none',
  },
  EXTRACTOR_OUTDATED: {
    title: 'Extractor Update Needed',
    description: 'The platform changed its page format and yt-dlp could not extract this media.',
    hint: 'Update yt-dlp on your Local Companion (e.g. `yt-dlp -U` or rebuild Docker image) and try again.',
    action: 'retry',
    actionLabel: 'Retry',
  },
  EXTRACTOR_FAILED: {
    title: 'Extraction Failed',
    description: 'The media engine could not extract metadata from this URL.',
    hint: 'Verify the URL is publicly accessible, or update yt-dlp on your Local Companion.',
    action: 'retry',
    actionLabel: 'Retry',
  },
  ENGINE_UNAVAILABLE: {
    title: 'Media Engine Unavailable',
    description: 'The backend media engine (yt-dlp or ffmpeg) is missing or unavailable.',
    hint: 'Ensure yt-dlp and ffmpeg are installed on your Local Companion host.',
    action: 'open-settings',
    actionLabel: 'Open Settings',
  },
  FFMPEG_FAILED: {
    title: 'Post-Processing Failed',
    description: 'FFmpeg encountered an error while merging or remuxing streams.',
    hint: 'Try choosing a different format/container or verify your local ffmpeg installation.',
    action: 'retry',
    actionLabel: 'Retry',
  },
  AUTH_REQUIRED: {
    title: 'Sign-In Required',
    description: 'This media requires authentication to view.',
    hint: 'Only use Local Companion mode with your own cookies for content you are authorized to access.',
    action: 'open-settings',
    actionLabel: 'Open Settings',
  },
  FORBIDDEN: {
    title: 'Access Forbidden',
    description: 'The server denied permission to perform this request.',
    hint: 'Check your backend policy or verify you are authorized to access this resource.',
    action: 'none',
  },
  MEMBERS_ONLY: {
    title: 'Members-Only Content',
    description: 'This content is restricted to channel members or subscribers.',
    hint: 'Ensure you are authorized to access it and, in Local mode only, provide your own cookies.',
    action: 'none',
  },
  AGE_RESTRICTED: {
    title: 'Age-Restricted Media',
    description: 'This content requires age verification.',
    hint: 'In Local Companion mode, you may supply your own exported Netscape cookies.txt file.',
    action: 'open-settings',
    actionLabel: 'Open Settings',
  },
  PRIVATE_OR_AUTH_REQUIRED: {
    title: 'Private or Sign-In Required',
    description: 'This video is private, age-gated, or restricted to an authenticated account.',
    hint: 'Only use Local Companion mode with your own cookies for content you are authorized to access.',
    action: 'open-settings',
    actionLabel: 'Open Settings',
  },
  VIDEO_UNAVAILABLE: {
    title: 'Video Unavailable',
    description: 'This media has been removed, made private, or is unavailable.',
    hint: 'Check that the link opens cleanly in your browser.',
    action: 'none',
  },
  LIVE_STREAM_UNSUPPORTED: {
    title: 'Live Stream Not Supported',
    description: 'Active live streams cannot be saved as finite files yet.',
    hint: 'Wait until the broadcast ends and the VOD is available, then try again.',
    action: 'none',
  },
  SSRF_BLOCKED: {
    title: 'Address Blocked for Security',
    description: 'Private, loopback, link-local, and cloud metadata IP addresses are blocked.',
    hint: 'Use a public http:// or https:// media URL.',
    action: 'none',
  },
  GEO_BLOCKED: {
    title: 'Region Restricted',
    description: 'This media is not available in the backend server’s region.',
    hint: 'Try using a Local Companion on a network where the content is publicly accessible.',
    action: 'none',
  },
  RATE_LIMITED: {
    title: 'Temporarily Rate-Limited',
    description: 'Too many requests were sent to the source site or backend.',
    hint: 'Wait a moment before retrying your analysis or download.',
    action: 'retry',
    actionLabel: 'Try Again',
  },
  FORMAT_NOT_FOUND: {
    title: 'Format Not Found',
    description: 'The selected format ID is no longer available for this media.',
    hint: 'Re-analyze the URL or choose the "Best" preset.',
    action: 'none',
  },
  FORMAT_UNAVAILABLE: {
    title: 'Requested Format Unavailable',
    description: 'The selected video/audio format could not be fetched or merged.',
    hint: 'Choose "Best" or another resolution preset from the format picker.',
    action: 'none',
  },
  INVALID_REQUEST: {
    title: 'Invalid Request',
    description: 'The request payload or parameters were rejected by the server.',
    hint: 'Check your selected options and URL, then submit again.',
    action: 'none',
  },
  JOB_NOT_FOUND: {
    title: 'Job Not Found',
    description: 'No download job exists with the specified ID.',
    hint: 'Refresh the download queue to sync with the backend.',
    action: 'none',
  },
  JOB_CANCELLED: {
    title: 'Download Cancelled',
    description: 'This download job was cancelled before completion.',
    hint: 'Start a new download if you still need this file.',
    action: 'none',
  },
  CONFLICT: {
    title: 'Action Unavailable',
    description: 'The requested action conflicts with the job’s current state.',
    hint: 'Refresh the queue and try an action valid for the job’s status.',
    action: 'none',
  },
  RANGE_NOT_SATISFIABLE: {
    title: 'Byte Range Unavailable',
    description: 'The requested byte range is outside the available file bounds.',
    hint: 'Start a fresh download from the beginning.',
    action: 'none',
  },
  NOT_FOUND: {
    title: 'Resource Not Found',
    description: 'The requested endpoint or resource could not be found on the backend.',
    hint: 'Verify your Backend URL in Settings matches your companion version.',
    action: 'none',
  },
  TIMEOUT: {
    title: 'Request Timed Out',
    description: 'The backend did not respond before the request timeout elapsed.',
    hint: 'Check that the backend is responsive and try again.',
    action: 'retry',
    actionLabel: 'Retry',
  },
  INTERNAL_ERROR: {
    title: 'Server Error',
    description: 'An unexpected internal error occurred on the backend.',
    hint: 'Check the backend logs and try again in a moment.',
    action: 'retry',
    actionLabel: 'Retry',
  },
  UPSTREAM_TIMEOUT: {
    title: 'Upstream Timeout',
    description: 'The source server took too long to respond.',
    hint: 'Wait a few seconds and retry the request.',
    action: 'retry',
    actionLabel: 'Retry',
  },
  UPSTREAM_HTTP_ERROR: {
    title: 'Upstream Server Error',
    description: 'The source website returned an unexpected HTTP error.',
    hint: 'Retry in a moment or verify the link still works in your browser.',
    action: 'retry',
    actionLabel: 'Retry',
  },
  INVALID_URL: {
    title: 'Invalid URL',
    description: 'Please enter a valid http:// or https:// media link.',
    hint: 'Double-check that the link is complete and does not point to a local/private IP address.',
    action: 'none',
  },
  UNSUPPORTED_URL: {
    title: 'Unsupported Link',
    description: 'This site or URL format is not supported by the media engine.',
    hint: 'Try pasting a direct video/audio link (.mp4, .webm, .mkv, .mp3, .m4a) using Direct Link mode.',
    action: 'none',
  },
  UNSUPPORTED_SITE: {
    title: 'Unsupported Link',
    description: 'This URL is not recognized by the extractor or as a direct media file.',
    hint: 'Try pasting a direct video/audio link (.mp4, .webm, .mkv, .mp3, .m4a) using Direct Link mode.',
    action: 'none',
  },
  LNA_DENIED: {
    title: 'Local Network Access Blocked',
    description: 'Your browser blocked this page from connecting to 127.0.0.1:8787.',
    hint: 'Click the lock/tune icon in your browser address bar → Site settings → allow Local/Loopback Network Access, then reload.',
    action: 'open-settings',
    actionLabel: 'Connection Settings',
  },
  NETWORK_ERROR: {
    title: 'Backend Unreachable',
    description: 'Could not reach the configured companion or server.',
    hint: 'Verify that the Local Companion is running on http://127.0.0.1:8787 or update your Backend URL in Settings.',
    action: 'open-settings',
    actionLabel: 'Open Settings',
  },
};

export function resolveErrorInfo(code?: string | null, fallbackMessage?: string | null, fallbackHint?: string | null): ErrorInfo {
  const normalized = (code || '').toUpperCase().trim();
  const known = ERROR_CODE_MAP[normalized];
  if (known) {
    return {
      ...known,
      description: fallbackMessage || known.description,
      hint: fallbackHint || known.hint,
    };
  }
  return {
    title: normalized ? normalized.replace(/_/g, ' ') : 'Something Went Wrong',
    description: fallbackMessage || 'The request could not be completed.',
    hint: fallbackHint || 'Check your connection settings and try again.',
    action: 'retry',
    actionLabel: 'Retry',
  };
}
