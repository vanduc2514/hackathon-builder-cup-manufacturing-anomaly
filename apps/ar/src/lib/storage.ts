import type {
  ArLogCategory,
  ArLogEntry,
  ArLogLevel,
  ArScreenshotEntry,
  ArSessionMeta,
  ArStorageSnapshot,
} from '../types/ar';

export const STORAGE_KEYS = {
  session: 'kaizen_ar_session',
  logs: 'kaizen_ar_logs',
  screenshots: 'kaizen_ar_screenshots',
} as const;

const MAX_LOGS = 500;
const MAX_SCREENSHOTS = 60;

function randomId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function clearArStorage(streamId = 'kaizen-ar-live'): ArSessionMeta {
  const keysToRemove: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key && key.startsWith('kaizen_ar_')) {
      keysToRemove.push(key);
    }
  }
  keysToRemove.forEach((key) => window.localStorage.removeItem(key));

  const session: ArSessionMeta = {
    sessionId: randomId('ar'),
    streamId,
    cleanedAt: new Date().toISOString(),
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    path: typeof window !== 'undefined' ? window.location.pathname : '/',
  };

  window.localStorage.setItem(STORAGE_KEYS.session, JSON.stringify(session));
  window.localStorage.setItem(STORAGE_KEYS.logs, JSON.stringify([]));
  window.localStorage.setItem(STORAGE_KEYS.screenshots, JSON.stringify([]));
  return session;
}

export function readArStorage(): ArStorageSnapshot {
  const session = safeJsonParse<ArSessionMeta | null>(
    window.localStorage.getItem(STORAGE_KEYS.session),
    null,
  );
  const logs = safeJsonParse<ArLogEntry[]>(
    window.localStorage.getItem(STORAGE_KEYS.logs),
    [],
  );
  const screenshots = safeJsonParse<ArScreenshotEntry[]>(
    window.localStorage.getItem(STORAGE_KEYS.screenshots),
    [],
  );

  let bytesUsed = 0;
  for (const key of Object.values(STORAGE_KEYS)) {
    const val = window.localStorage.getItem(key);
    if (val) bytesUsed += val.length * 2; // UTF-16 code units approx
  }

  return { session, logs, screenshots, bytesUsed };
}

export function appendArLog(
  category: ArLogCategory,
  message: string,
  level: ArLogLevel = 'info',
  elapsedSec = 0,
  meta?: Record<string, string | number | boolean>,
): ArLogEntry {
  const entry: ArLogEntry = {
    id: randomId('log'),
    timestamp: new Date().toISOString(),
    elapsedSec,
    level,
    category,
    message,
    meta,
  };

  const existing = safeJsonParse<ArLogEntry[]>(
    window.localStorage.getItem(STORAGE_KEYS.logs),
    [],
  );
  const next = [...existing, entry].slice(-MAX_LOGS);

  try {
    window.localStorage.setItem(STORAGE_KEYS.logs, JSON.stringify(next));
  } catch {
    // If localStorage is full, trim older logs and retry once.
    const trimmed = next.slice(-100);
    try {
      window.localStorage.setItem(STORAGE_KEYS.logs, JSON.stringify(trimmed));
    } catch {
      // Ignore unrecoverable storage quota errors for log entries.
    }
  }

  return entry;
}

export function appendArScreenshot(
  shot: Omit<ArScreenshotEntry, 'id'>,
): { saved: ArScreenshotEntry; evictedCount: number } {
  const entry: ArScreenshotEntry = {
    ...shot,
    id: randomId('shot'),
  };

  const existing = safeJsonParse<ArScreenshotEntry[]>(
    window.localStorage.getItem(STORAGE_KEYS.screenshots),
    [],
  );
  const next = [...existing, entry].slice(-MAX_SCREENSHOTS);
  let evictedCount = Math.max(0, existing.length + 1 - next.length);

  // Write with progressive oldest-screenshot eviction if browser localStorage quota (~5MB) is tight.
  while (next.length > 0) {
    try {
      window.localStorage.setItem(STORAGE_KEYS.screenshots, JSON.stringify(next));
      return { saved: entry, evictedCount };
    } catch {
      next.shift();
      evictedCount += 1;
    }
  }

  return { saved: entry, evictedCount };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function exportArReportJson(): string {
  const snapshot = readArStorage();
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      ...snapshot,
    },
    null,
    2,
  );
}
