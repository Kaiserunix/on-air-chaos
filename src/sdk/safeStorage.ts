/**
 * Sandbox-safe storage wrapper for opaque-origin iframes (CSP without allow-same-origin).
 * Accessing `window.localStorage` itself can throw `SecurityError`, so every touch is guarded
 * and transparently falls back to an in-memory Map.
 */

const memoryStore = new Map<string, string>();
let storageAvailableCache: boolean | null = null;

function prefixKey(key: string, namespace?: string): string {
  return namespace ? `onair:${namespace}:${key}` : `onair:${key}`;
}

export function isLocalStorageAvailable(): boolean {
  if (storageAvailableCache !== null) return storageAvailableCache;
  try {
    const ls = window.localStorage;
    const probe = '__onair_probe__';
    ls.setItem(probe, '1');
    ls.removeItem(probe);
    storageAvailableCache = true;
  } catch {
    storageAvailableCache = false;
  }
  return storageAvailableCache;
}

export function safeGet(key: string, namespace?: string): string | null {
  const fullKey = prefixKey(key, namespace);
  try {
    const val = window.localStorage.getItem(fullKey);
    if (val !== null) return val;
  } catch {
    storageAvailableCache = false;
  }
  return memoryStore.get(fullKey) ?? null;
}

export function safeSet(key: string, value: string, namespace?: string): void {
  const fullKey = prefixKey(key, namespace);
  memoryStore.set(fullKey, value);
  try {
    window.localStorage.setItem(fullKey, value);
  } catch {
    storageAvailableCache = false;
  }
}

export function safeRemove(key: string, namespace?: string): void {
  const fullKey = prefixKey(key, namespace);
  memoryStore.delete(fullKey);
  try {
    window.localStorage.removeItem(fullKey);
  } catch {
    storageAvailableCache = false;
  }
}

export function safeGetJson<T>(key: string, fallback: T, namespace?: string): T {
  const raw = safeGet(key, namespace);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function safeSetJson(key: string, value: unknown, namespace?: string): void {
  try {
    safeSet(key, JSON.stringify(value), namespace);
  } catch {
    // Ignore serialization failure
  }
}
