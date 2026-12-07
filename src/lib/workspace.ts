const WORKSPACE_STORAGE_KEY = 'longtail_workspace_id_v1';

function generateWorkspaceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `ws-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    }
  } catch {
    // fallback below
  }
  return `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

let cachedWorkspaceId: string | null = null;

export function getWorkspaceId(): string {
  if (cachedWorkspaceId) return cachedWorkspaceId;
  try {
    const existing = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (existing && /^[a-z0-9_-]{6,64}$/i.test(existing)) {
      cachedWorkspaceId = existing;
      return existing;
    }
    const fresh = generateWorkspaceId();
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, fresh);
    cachedWorkspaceId = fresh;
    return fresh;
  } catch {
    cachedWorkspaceId = generateWorkspaceId();
    return cachedWorkspaceId;
  }
}

export function resetWorkspaceId(): string {
  const fresh = generateWorkspaceId();
  cachedWorkspaceId = fresh;
  try {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, fresh);
  } catch {
    // ignore storage errors
  }
  return fresh;
}

export function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  headers.set('X-Workspace-Id', getWorkspaceId());
  return fetch(input, { ...init, headers });
}
