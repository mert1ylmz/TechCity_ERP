const ACCESS = 'tc_access';
const REFRESH = 'tc_refresh';

export class ApiError extends Error {
  constructor(public status: number, message: string, public problems?: string[]) {
    super(message);
  }
}

export const tokens = {
  get access() { return sessionStorage.getItem(ACCESS); },
  get refresh() { return sessionStorage.getItem(REFRESH); },
  set(a: string, r: string) { sessionStorage.setItem(ACCESS, a); sessionStorage.setItem(REFRESH, r); },
  clear() { sessionStorage.removeItem(ACCESS); sessionStorage.removeItem(REFRESH); },
};

let refreshing: Promise<boolean> | null = null;
async function tryRefresh(): Promise<boolean> {
  if (!tokens.refresh) return false;
  refreshing ??= fetch('/api/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: tokens.refresh }),
  })
    .then(async (r) => {
      if (!r.ok) return false;
      const d = await r.json();
      tokens.set(d.accessToken, d.refreshToken);
      return true;
    })
    .finally(() => { refreshing = null; });
  return refreshing;
}

async function request<T>(path: string, init: RequestInit, jsonMode: boolean, retry = true): Promise<T> {
  const res = await fetch('/api' + path, {
    ...init,
    headers: {
      ...(jsonMode ? { 'Content-Type': 'application/json' } : {}),
      ...(tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}),
      ...init.headers,
    },
  });
  if (res.status === 401 && retry && (await tryRefresh())) return request<T>(path, init, jsonMode, false);
  if (res.status === 401) {
    tokens.clear();
    window.dispatchEvent(new Event('tc-logout'));
  }
  if (!res.ok) {
    if (res.status === 413) {
      throw new ApiError(413, 'Gönderilen veri boyutu izin verilen sınırı aşıyor (Maksimum 25 MB)');
    }
    const body = await res.json().catch(() => ({}));
    const msg = Array.isArray(body.message) ? body.message.join(', ') : body.message ?? 'İşlem başarısız';
    throw new ApiError(res.status, msg, body.problems);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text.trim()) return null as T;
  return JSON.parse(text) as T;
}

export function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  return request<T>(path, init, true);
}

export function apiForm<T>(path: string, body: FormData): Promise<T> {
  return request<T>(path, { method: 'POST', body }, false);
}
