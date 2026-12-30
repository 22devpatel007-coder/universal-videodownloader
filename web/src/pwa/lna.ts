/**
 * Chrome Local Network Access (LNA) Helpers
 *
 * Never auto-probes http://127.0.0.1:8787 on load unless permission is already 'granted'.
 * Queries `loopback-network` first, then falls back to `local-network-access`.
 * Attaches `targetAddressSpace: 'loopback'` on loopback fetch calls safely.
 */

export type LnaPermissionState = 'granted' | 'prompt' | 'denied' | 'unsupported';

export interface LnaStatus {
  state: LnaPermissionState;
  descriptorName: string | null;
}

export type LoopbackRequestInit = RequestInit & {
  targetAddressSpace?: 'loopback' | 'local' | 'public';
};

export function isLoopbackUrl(urlString: string): boolean {
  try {
    const url = new URL(urlString, window.location.origin);
    return (
      url.hostname === '127.0.0.1' ||
      url.hostname === 'localhost' ||
      url.hostname === '[::1]' ||
      url.hostname === '::1'
    );
  } catch {
    return false;
  }
}

export function isSameOriginUrl(urlString: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const url = new URL(urlString, window.location.origin);
    return url.origin === window.location.origin;
  } catch {
    return false;
  }
}

export async function queryLnaPermission(): Promise<LnaStatus> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.permissions ||
    typeof navigator.permissions.query !== 'function'
  ) {
    return { state: 'unsupported', descriptorName: null };
  }

  const candidateNames = ['loopback-network', 'local-network-access'];
  for (const name of candidateNames) {
    try {
      const status = await navigator.permissions.query({ name: name as PermissionName });
      const state: LnaPermissionState =
        status.state === 'granted' || status.state === 'denied' || status.state === 'prompt'
          ? status.state
          : 'unsupported';
      return { state, descriptorName: name };
    } catch {
      // Browser does not recognize this descriptor name; try next fallback
    }
  }

  return { state: 'unsupported', descriptorName: null };
}

/**
 * Wrapper around `fetch` that safely sets `targetAddressSpace: 'loopback'`
 * when making cross-origin loopback requests (e.g. from Cloudflare Pages HTTPS to 127.0.0.1:8787).
 */
export function lnaFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const needsLoopbackAttr = isLoopbackUrl(input) && !isSameOriginUrl(input);
  if (!needsLoopbackAttr) {
    return fetch(input, init);
  }

  const loopbackInit: LoopbackRequestInit = {
    ...init,
    targetAddressSpace: 'loopback',
  };
  return fetch(input, loopbackInit);
}
