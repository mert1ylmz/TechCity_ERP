const API_URL_KEY = 'qc_desktop_api_url';
const TOKEN_KEY = 'qc_desktop_token';
const REFRESH_TOKEN_KEY = 'qc_desktop_refresh_token';
const DEFAULT_API_URL = 'http://localhost:3000/api';
const DEFAULT_TIMEOUT_MS = 15_000;

let refreshInFlight: Promise<string | null> | null = null;

export function isValidApiUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeApiUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '');
}

export function getApiBaseUrl(): string {
  const stored = localStorage.getItem(API_URL_KEY);
  if (stored && isValidApiUrl(stored)) {
    return normalizeApiUrl(stored);
  }
  return DEFAULT_API_URL;
}

export function setApiBaseUrl(url: string) {
  const normalized = normalizeApiUrl(url);
  if (!isValidApiUrl(normalized)) {
    throw new Error('Geçersiz sunucu adresi. http:// veya https:// ile başlamalıdır.');
  }
  localStorage.setItem(API_URL_KEY, normalized);
}

export function resolveMediaUrl(url: string): string {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')) {
    return url;
  }
  const base = getApiBaseUrl().replace(/\/+$/, '').replace(/\/api$/, '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function setToken(token: string | null, refreshToken?: string | null) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
  if (refreshToken !== undefined) {
    if (refreshToken) {
      localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    } else {
      localStorage.removeItem(REFRESH_TOKEN_KEY);
    }
  }
}

function notifyAuthExpired() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('techcity:auth-expired'));
  }
}

async function performRefreshToken(): Promise<string | null> {
  const rt = getRefreshToken();
  if (!rt) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: rt }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { accessToken?: string; refreshToken?: string };
    if (data.accessToken) {
      setToken(data.accessToken, data.refreshToken ?? rt);
      return data.accessToken;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function tryRefreshToken(): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = performRefreshToken().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export async function checkApiHealth(urlOverride?: string): Promise<{
  ok: boolean;
  latencyMs?: number;
  error?: string;
}> {
  const base = normalizeApiUrl(urlOverride ?? getApiBaseUrl());
  if (!isValidApiUrl(base)) {
    return { ok: false, error: 'Geçersiz API URL formatı (http:// veya https:// gerekli).' };
  }
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4_000);
  try {
    const res = await fetch(`${base}/health`, { signal: controller.signal });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      return { ok: false, latencyMs, error: `Sunucu HTTP ${res.status} döndü.` };
    }
    return { ok: true, latencyMs };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, error: 'Sunucu yanıt vermedi (4 sn zaman aşımı).' };
    }
    return { ok: false, error: 'Sunucuya ulaşılamıyor. Ağ bağlantısını ve API adresini kontrol edin.' };
  } finally {
    clearTimeout(timer);
  }
}

export async function api<T>(
  path: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const send = async (tokenOverride?: string | null) => {
    const token = tokenOverride ?? getToken();
    const headers: Record<string, string> = {
      ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers as Record<string, string> | undefined),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const externalSignal = init?.signal;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      return await fetch(`${getApiBaseUrl()}${path}`, {
        ...init,
        headers,
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new Error('Sunucu zaman aşımına uğradı. Ağ bağlantınızı kontrol edip tekrar deneyin.');
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      throw new Error('Sunucuya bağlanılamadı. API adresini ve ağ bağlantınızı kontrol edin.');
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  };

  let res = await send();

  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/refresh') {
    const newToken = await tryRefreshToken();
    if (newToken) {
      res = await send(newToken);
    } else {
      setToken(null, null);
      notifyAuthExpired();
    }
  }

  if (!res.ok) {
    let message = `İstek başarısız (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data?.message === 'string') message = data.message;
      else if (Array.isArray(data?.message)) message = data.message.join(', ');
    } catch {
      // ignore parse error
    }
    throw new Error(message);
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text.trim()) return null as T;
  return JSON.parse(text) as T;
}

export interface AuthMe {
  id: string;
  email: string;
  fullName: string;
  roles: string[];
  permissions: string[];
}
