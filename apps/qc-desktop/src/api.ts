const API_URL_KEY = 'qc_desktop_api_url';
const TOKEN_KEY = 'qc_desktop_token';
const REFRESH_TOKEN_KEY = 'qc_desktop_refresh_token';

export function getApiBaseUrl(): string {
  return localStorage.getItem(API_URL_KEY) || 'http://localhost:3000/api';
}

export function setApiBaseUrl(url: string) {
  localStorage.setItem(API_URL_KEY, url.replace(/\/+$/, ''));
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

async function tryRefreshToken(): Promise<string | null> {
  const rt = getRefreshToken();
  if (!rt) return null;
  try {
    const res = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: rt }),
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
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const send = async (tokenOverride?: string | null) => {
    const token = tokenOverride ?? getToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(init?.headers as Record<string, string> | undefined),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(`${getApiBaseUrl()}${path}`, {
      ...init,
      headers,
    });
  };

  let res = await send();

  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/refresh') {
    const newToken = await tryRefreshToken();
    if (newToken) {
      res = await send(newToken);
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
  return res.json() as Promise<T>;
}

export interface AuthMe {
  id: string;
  email: string;
  fullName: string;
  roles: string[];
  permissions: string[];
}
