/**
 * Persistent non-PII device identity helper used strictly to prevent claiming
 * the 1-month free trial multiple times across secondary accounts on the same device.
 *
 * Multi-layer persistence (never blocks multi-account sign-in — only defaults 2nd+ accounts to FREE):
 * 1. localStorage + IndexedDB mirrored random UUID token (`X-Device-Id`)
 * 2. SHA-256 digest of stable non-PII hardware/browser signals (`X-Device-Signals`)
 * 3. Server-issued HttpOnly signed cookie (`pg_did`) handled automatically via `credentials: 'same-origin'`
 */

const DEVICE_TOKEN_STORAGE_KEY = 'pg_device_token_v1';
const IDB_NAME = 'polyglot_device_store_v1';
const IDB_STORE = 'kv';
const IDB_KEY = 'device_token';

let cachedToken: string | null = null;
let cachedSignalHash: string | null = null;

function generateSecureDeviceToken(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `pgd_${crypto.randomUUID().replace(/-/g, '')}`;
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `pgd_${hex}`;
    }
  } catch {
    // Fallback below
  }
  return `pgd_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
}

function isValidToken(val: unknown): val is string {
  return typeof val === 'string' && /^[a-zA-Z0-9_-]{16,96}$/.test(val.trim());
}

function readTokenFromLocalStorage(): string | null {
  try {
    const v = localStorage.getItem(DEVICE_TOKEN_STORAGE_KEY);
    return isValidToken(v) ? v.trim() : null;
  } catch {
    return null;
  }
}

function writeTokenToLocalStorage(token: string): void {
  try {
    localStorage.setItem(DEVICE_TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function readTokenFromIndexedDB(): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        } catch {}
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(IDB_STORE, 'readonly');
          const getReq = tx.objectStore(IDB_STORE).get(IDB_KEY);
          getReq.onsuccess = () => {
            const val = getReq.result;
            db.close();
            resolve(isValidToken(val) ? val.trim() : null);
          };
          getReq.onerror = () => {
            db.close();
            resolve(null);
          };
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function writeTokenToIndexedDB(token: string): Promise<void> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve();
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        } catch {}
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(token, IDB_KEY);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
        } catch {
          resolve();
        }
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function getOrCreatePersistentDeviceToken(): Promise<string> {
  if (cachedToken) return cachedToken;

  const [lsToken, idbToken] = await Promise.all([
    Promise.resolve(readTokenFromLocalStorage()),
    readTokenFromIndexedDB(),
  ]);

  const token = lsToken || idbToken || generateSecureDeviceToken();
  cachedToken = token;

  if (lsToken !== token) {
    writeTokenToLocalStorage(token);
  }
  if (idbToken !== token) {
    void writeTokenToIndexedDB(token);
  }
  return token;
}

function getWebGLRendererInfo(): string {
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return '';
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      const vendor = String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || '');
      const renderer = String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '');
      return `${vendor}|${renderer}`.slice(0, 160);
    }
    return String(gl.getParameter(gl.RENDERER) || '').slice(0, 120);
  } catch {
    return '';
  }
}

async function sha256HexClient(input: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const data = new TextEncoder().encode(input);
      const hashBuf = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback simple deterministic hash below
  }
  let h1 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h1 ^= input.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return `fnv_${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

async function getBrowserSignalDigest(): Promise<string> {
  if (cachedSignalHash) return cachedSignalHash;

  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const scr = typeof window !== 'undefined' && window.screen
      ? `${window.screen.width}x${window.screen.height}x${window.screen.colorDepth}@${Math.round((window.devicePixelRatio || 1) * 100)}`
      : '';
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    const platform = String((nav as any)?.userAgentData?.platform || nav?.platform || '');
    const cores = String(nav?.hardwareConcurrency || '');
    const mem = String((nav as any)?.deviceMemory || '');
    const touch = String(nav?.maxTouchPoints ?? '');
    const lang = String(nav?.language || '');
    const gpu = typeof document !== 'undefined' ? getWebGLRendererInfo() : '';

    const rawSignals = [tz, scr, platform, cores, mem, touch, lang, gpu].join('||');
    cachedSignalHash = await sha256HexClient(rawSignals);
    return cachedSignalHash;
  } catch {
    return '';
  }
}

/**
 * Returns non-PII headers to send alongside authenticated `/api/billing/me` calls.
 */
export async function getDeviceIdentityHeaders(): Promise<Record<string, string>> {
  if (typeof window === 'undefined') return {};
  const [token, signalDigest] = await Promise.all([
    getOrCreatePersistentDeviceToken(),
    getBrowserSignalDigest(),
  ]);
  const headers: Record<string, string> = {};
  if (token) headers['X-Device-Id'] = token;
  if (signalDigest) headers['X-Device-Signals'] = signalDigest;
  return headers;
}
