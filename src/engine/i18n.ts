import { safeGet, safeSet } from '../sdk/safeStorage';

export type Lang = 'zh' | 'en';

const STORAGE_KEY = 'lang';
const listeners = new Set<(lang: Lang) => void>();

function normalizeLang(raw: string | null | undefined): Lang | null {
  if (!raw) return null;
  const low = raw.trim().toLowerCase();
  if (low.startsWith('zh')) return 'zh';
  if (low.startsWith('en')) return 'en';
  return null;
}

function detectInitialLang(): Lang {
  try {
    if (typeof window !== 'undefined' && window.location?.search) {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = normalizeLang(params.get('lang'));
      if (fromUrl) return fromUrl;
    }
  } catch {
    // Ignore malformed query or opaque-origin URL restrictions
  }

  const fromStorage = normalizeLang(safeGet(STORAGE_KEY));
  if (fromStorage) return fromStorage;

  try {
    if (typeof navigator !== 'undefined') {
      const navLang = navigator.language || navigator.languages?.[0] || 'en';
      return navLang.toLowerCase().startsWith('zh') ? 'zh' : 'en';
    }
  } catch {
    // Fallback to English on restricted environments
  }

  return 'en';
}

function syncDocumentLang(lang: Lang): void {
  try {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
      document.title =
        lang === 'en'
          ? 'ON AIR! — 60 Seconds of Disaster'
          : '事故直播中！ON AIR! — 60 Seconds of Disaster';
    }
  } catch {
    // Ignore in non-DOM environments
  }
}

let currentLang: Lang = detectInitialLang();
syncDocumentLang(currentLang);

export function getLang(): Lang {
  return currentLang;
}

export function isEn(): boolean {
  return currentLang === 'en';
}

export function setLang(lang: Lang): void {
  const next: Lang = lang === 'zh' ? 'zh' : 'en';
  safeSet(STORAGE_KEY, next);
  if (next === currentLang) {
    syncDocumentLang(next);
    return;
  }
  currentLang = next;
  syncDocumentLang(next);
  for (const cb of listeners) {
    try {
      cb(next);
    } catch {
      // Never let one subscriber break others
    }
  }
}

export function toggleLang(): Lang {
  const next: Lang = currentLang === 'zh' ? 'en' : 'zh';
  setLang(next);
  return next;
}

export function onLangChange(cb: (lang: Lang) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function t(zh: string, en: string): string {
  return currentLang === 'en' ? en : zh;
}
