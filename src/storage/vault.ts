import { clearAllThumbCache } from './thumbs.ts';

export interface PersistedSessionState {
  outerState?: unknown;
  innerStateB64?: string;
  exitNode?: string;
  controlUrl?: string;
  controlPublicKey?: string;
  outerHostname?: string;
  innerHostname?: string;
  authenticatedAt?: number;
  sessionTtlHours?: number;
  persistEnabled: boolean;
  savedAt: string;
}

export interface ReadingProgress {
  cfi: string;
  label?: string;
  updatedAt: number;
}

const EPUB_POS_PREFIX = 'tailbox_epub_pos_v1:';
export const DEFAULT_SESSION_TTL_HOURS = 24;

export function isSessionExpired(
  saved: Pick<PersistedSessionState, 'authenticatedAt' | 'sessionTtlHours'> | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!saved?.authenticatedAt) return false;
  const ttlHours = saved.sessionTtlHours && saved.sessionTtlHours > 0 ? saved.sessionTtlHours : DEFAULT_SESSION_TTL_HOURS;
  return nowMs - saved.authenticatedAt >= ttlHours * 3600 * 1000;
}

export function loadReadingProgress(filePath: string): ReadingProgress | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(EPUB_POS_PREFIX + filePath);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ReadingProgress;
    return parsed && typeof parsed.cfi === 'string' && parsed.cfi ? parsed : null;
  } catch {
    return null;
  }
}

export function saveReadingProgress(filePath: string, cfi: string, label?: string): void {
  if (typeof localStorage === 'undefined' || !cfi) return;
  try {
    const payload: ReadingProgress = { cfi, label, updatedAt: Date.now() };
    localStorage.setItem(EPUB_POS_PREFIX + filePath, JSON.stringify(payload));
  } catch {
    // ignore quota / private browsing errors
  }
}

const DB_NAME = 'taildrive-vault-v1';
const STORE_NAME = 'kv';
const SESSION_KEY = 'session';
const OPFS_DIR = 'taildrive-cache';

function openIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  if (typeof indexedDB === 'undefined') return null;
  const db = await openIDB();
  try {
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbPut(key: string, value: unknown): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openIDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function idbClearAll(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openIDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch {
    return null;
  }
}

/**
 * Persists node state (NEVER raw pre-auth keys) strictly when the user opts in.
 */
export async function saveSessionState(state: Omit<PersistedSessionState, 'savedAt'>): Promise<void> {
  if (!state.persistEnabled) {
    await clearSessionState();
    return;
  }
  const payload: PersistedSessionState = {
    ...state,
    savedAt: new Date().toISOString(),
  };
  const plainPayload = JSON.parse(JSON.stringify(payload)) as PersistedSessionState;
  const dir = await getOpfsDir();
  if (dir) {
    try {
      const fh = await dir.getFileHandle(`${SESSION_KEY}.json`, { create: true });
      const writable = await fh.createWritable();
      await writable.write(JSON.stringify(plainPayload));
      await writable.close();
      return;
    } catch {
      // Fall back to IndexedDB
    }
  }
  await idbPut(SESSION_KEY, plainPayload);
}

export async function loadSessionState(): Promise<PersistedSessionState | null> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      const fh = await dir.getFileHandle(`${SESSION_KEY}.json`, { create: false });
      const file = await fh.getFile();
      return JSON.parse(await file.text()) as PersistedSessionState;
    } catch {
      // Check IDB fallback
    }
  }
  return idbGet<PersistedSessionState>(SESSION_KEY);
}

export async function clearSessionState(): Promise<void> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      await dir.removeEntry(`${SESSION_KEY}.json`);
    } catch {
      // ignore missing
    }
  }
  await idbClearAll();
}

export async function wipeAllVaultData(): Promise<void> {
  await clearSessionState();
  await clearAllThumbCache();
  if (typeof navigator !== 'undefined' && navigator.storage?.getDirectory) {
    try {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(OPFS_DIR, { recursive: true });
    } catch {
      // ignore
    }
  }
}
