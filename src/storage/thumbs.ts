import type { TaildriveEntry } from '../transport/types.ts';

export const WEB_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp']);
export const WEB_VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v']);
export const LEGACY_VIDEO_EXTS = new Set(['mkv', 'wmv', 'flv', 'avi', 'mpeg', 'mpg', '3gp', 'm2ts', 'mts']);
export const MAX_THUMB_SOURCE_IMAGE_BYTES = 30 * 1024 * 1024;

export const DEFAULT_MEMORY_LRU_LIMIT = 150;
export const DEFAULT_IDB_LRU_MAX_ENTRIES = 240;
export const DEFAULT_IDB_LRU_MAX_BYTES = 16 * 1024 * 1024;

export function getEntryExt(entry: Pick<TaildriveEntry, 'name' | 'isDirectory'>): string {
  if (entry.isDirectory) return '';
  return entry.name.split('.').pop()?.toLowerCase() ?? '';
}

export function isPreviewableThumbEntry(entry: Pick<TaildriveEntry, 'name' | 'isDirectory' | 'size'>): boolean {
  if (entry.isDirectory) return false;
  const ext = getEntryExt(entry);
  if (WEB_IMAGE_EXTS.has(ext)) {
    return entry.size <= MAX_THUMB_SOURCE_IMAGE_BYTES;
  }
  return WEB_VIDEO_EXTS.has(ext);
}

export function thumbCacheKey(
  entry: Pick<TaildriveEntry, 'path' | 'etag' | 'size' | 'lastModified'>,
): string {
  return `${entry.path}|${entry.etag || entry.lastModified || ''}|${entry.size}`;
}

/**
 * Pure in-memory bounded LRU map with eviction hook (used for ObjectURL lifecycle and unit tests).
 */
export class BoundedLruMap<V> {
  private map = new Map<string, V>();
  private maxEntries: number;
  private onEvict?: (key: string, val: V) => void;

  constructor(maxEntries: number, onEvict?: (key: string, val: V) => void) {
    this.maxEntries = Math.max(1, maxEntries);
    this.onEvict = onEvict;
  }

  get size(): number {
    return this.map.size;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, val: V): void {
    if (this.map.has(key)) {
      const prev = this.map.get(key)!;
      this.map.delete(key);
      if (prev !== val) {
        this.onEvict?.(key, prev);
      }
    }
    this.map.set(key, val);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.onEvict?.(oldestKey, oldestVal);
    }
  }

  clear(): void {
    if (this.onEvict) {
      for (const [k, v] of this.map.entries()) {
        this.onEvict(k, v);
      }
    }
    this.map.clear();
  }
}

export interface IdbThumbRecord {
  key: string;
  bytes: Uint8Array;
  mimeType: string;
  byteLength: number;
  accessedAt: number;
}

/**
 * Computes which keys to evict from an IndexedDB record set given max count and max total bytes.
 */
export function selectIdbEvictions(
  records: Pick<IdbThumbRecord, 'key' | 'byteLength' | 'accessedAt'>[],
  maxEntries = DEFAULT_IDB_LRU_MAX_ENTRIES,
  maxBytes = DEFAULT_IDB_LRU_MAX_BYTES,
): string[] {
  if (records.length === 0) return [];
  const sorted = [...records].sort((a, b) => a.accessedAt - b.accessedAt);
  let totalBytes = sorted.reduce((acc, r) => acc + r.byteLength, 0);
  let remainingCount = sorted.length;
  const evict: string[] = [];

  for (const rec of sorted) {
    if (remainingCount <= maxEntries && totalBytes <= maxBytes) break;
    evict.push(rec.key);
    remainingCount--;
    totalBytes -= rec.byteLength;
  }
  return evict;
}

const THUMB_DB_NAME = 'tailbox-thumbs-v1';
const THUMB_STORE = 'thumbs';

const memoryThumbUrls = new BoundedLruMap<string>(DEFAULT_MEMORY_LRU_LIMIT, (_k, url) => {
  if (typeof URL !== 'undefined' && url.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
});

function openThumbDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(THUMB_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(THUMB_STORE)) {
        req.result.createObjectStore(THUMB_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function peekMemoryThumbUrl(key: string): string | undefined {
  return memoryThumbUrls.get(key);
}

export async function getCachedThumbUrl(key: string): Promise<string | null> {
  const mem = memoryThumbUrls.get(key);
  if (mem) return mem;
  if (typeof indexedDB === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return null;
  }
  try {
    const db = await openThumbDb();
    try {
      const rec = await new Promise<IdbThumbRecord | null>((resolve, reject) => {
        const tx = db.transaction(THUMB_STORE, 'readonly');
        const req = tx.objectStore(THUMB_STORE).get(key);
        req.onsuccess = () => resolve((req.result as IdbThumbRecord | undefined) ?? null);
        req.onerror = () => reject(req.error);
      });
      if (!rec || !rec.bytes) return null;

      // Touch accessedAt asynchronously (best-effort)
      const updated: IdbThumbRecord = {
        key: rec.key,
        bytes: new Uint8Array(rec.bytes),
        mimeType: rec.mimeType || 'image/webp',
        byteLength: rec.byteLength || rec.bytes.byteLength,
        accessedAt: Date.now(),
      };
      void new Promise<void>((resolve) => {
        const tx = db.transaction(THUMB_STORE, 'readwrite');
        tx.objectStore(THUMB_STORE).put(updated);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      }).finally(() => db.close());

      const copy = new Uint8Array(rec.bytes.byteLength);
      copy.set(rec.bytes);
      const blobUrl = URL.createObjectURL(new Blob([copy], { type: updated.mimeType }));
      memoryThumbUrls.set(key, blobUrl);
      return blobUrl;
    } catch {
      db.close();
      return null;
    }
  } catch {
    return null;
  }
}

export async function putCachedThumbBlob(key: string, blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const mimeType = blob.type || 'image/webp';
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blobUrl = URL.createObjectURL(new Blob([copy], { type: mimeType }));
  memoryThumbUrls.set(key, blobUrl);

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openThumbDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(THUMB_STORE, 'readwrite');
          const store = tx.objectStore(THUMB_STORE);
          const rec: IdbThumbRecord = {
            key,
            bytes,
            mimeType,
            byteLength: bytes.byteLength,
            accessedAt: Date.now(),
          };
          store.put(rec);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });

        // Enforce IDB LRU count & byte budget
        const metas = await new Promise<Pick<IdbThumbRecord, 'key' | 'byteLength' | 'accessedAt'>[]>(
          (resolve) => {
            const out: Pick<IdbThumbRecord, 'key' | 'byteLength' | 'accessedAt'>[] = [];
            const tx = db.transaction(THUMB_STORE, 'readonly');
            const cur = tx.objectStore(THUMB_STORE).openCursor();
            cur.onsuccess = () => {
              const c = cur.result;
              if (!c) {
                resolve(out);
                return;
              }
              const v = c.value as IdbThumbRecord;
              out.push({ key: v.key, byteLength: v.byteLength || 0, accessedAt: v.accessedAt || 0 });
              c.continue();
            };
            cur.onerror = () => resolve(out);
          },
        );
        const toEvict = selectIdbEvictions(metas);
        if (toEvict.length > 0) {
          await new Promise<void>((resolve) => {
            const tx = db.transaction(THUMB_STORE, 'readwrite');
            const store = tx.objectStore(THUMB_STORE);
            for (const k of toEvict) store.delete(k);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          });
        }
      } finally {
        db.close();
      }
    } catch {
      // ignore IndexedDB quota errors; memory LRU still works
    }
  }
  return blobUrl;
}

export async function clearAllThumbCache(): Promise<void> {
  memoryThumbUrls.clear();
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openThumbDb();
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(THUMB_STORE, 'readwrite');
        tx.objectStore(THUMB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } finally {
      db.close();
    }
  } catch {
    // ignore
  }
}

async function downscaleImageBlob(sourceBlob: Blob, ext: string): Promise<Blob> {
  if (ext === 'svg' || sourceBlob.size <= 48 * 1024 || typeof createImageBitmap === 'undefined') {
    return sourceBlob;
  }
  try {
    const bmp = await createImageBitmap(sourceBlob);
    try {
      const maxDim = 320;
      const scale = Math.min(1, maxDim / Math.max(bmp.width || 1, bmp.height || 1));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return sourceBlob;
      ctx.drawImage(bmp, 0, 0, w, h);
      const out = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/webp', 0.78),
      );
      return out && out.size > 0 ? out : sourceBlob;
    } finally {
      bmp.close();
    }
  } catch {
    return sourceBlob;
  }
}

async function captureVideoFrameBlob(streamUrl: string): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    let settled = false;
    const cleanup = () => {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // ignore
      }
    };
    const finish = (err: Error | null, blob?: Blob) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (err || !blob) reject(err ?? new Error('Could not capture video frame'));
      else resolve(blob);
    };

    const timer = setTimeout(() => finish(new Error('Timed out loading video frame')), 12_000);

    const drawFrame = () => {
      try {
        const vw = video.videoWidth || 320;
        const vh = video.videoHeight || 180;
        const maxDim = 320;
        const scale = Math.min(1, maxDim / Math.max(vw, vh));
        const w = Math.max(1, Math.round(vw * scale));
        const h = Math.max(1, Math.round(vh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(new Error('Canvas unavailable'));
          return;
        }
        ctx.drawImage(video, 0, 0, w, h);
        canvas.toBlob(
          (b) => {
            if (b && b.size > 0) finish(null, b);
            else finish(new Error('Empty video thumbnail'));
          },
          'image/webp',
          0.78,
        );
      } catch (e) {
        finish(e instanceof Error ? e : new Error(String(e)));
      }
    };

    video.addEventListener('error', () => finish(new Error('Unsupported video stream')), { once: true });
    video.addEventListener(
      'loadedmetadata',
      () => {
        const target = video.duration && Number.isFinite(video.duration) ? Math.min(0.5, video.duration * 0.1) : 0;
        if (target > 0.05) {
          video.addEventListener('seeked', drawFrame, { once: true });
          try {
            video.currentTime = target;
          } catch {
            video.addEventListener('loadeddata', drawFrame, { once: true });
          }
        } else if (video.readyState >= 2) {
          drawFrame();
        } else {
          video.addEventListener('loadeddata', drawFrame, { once: true });
        }
      },
      { once: true },
    );

    video.src = streamUrl;
  });
}

export async function generateThumbnailBlob(
  entry: TaildriveEntry,
  streamUrl: string,
  readRangeFallback: (offset: number, length: number) => Promise<Uint8Array>,
): Promise<Blob> {
  const ext = getEntryExt(entry);
  if (WEB_VIDEO_EXTS.has(ext)) {
    if (!streamUrl) throw new Error('Streaming proxy not ready');
    return captureVideoFrameBlob(streamUrl);
  }

  if (streamUrl) {
    try {
      const res = await fetch(streamUrl);
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size > 0) return downscaleImageBlob(blob, ext);
      }
    } catch {
      // Fall back to direct range read below
    }
  }

  const len = entry.size > 0 ? entry.size : MAX_THUMB_SOURCE_IMAGE_BYTES;
  const bytes = await readRangeFallback(0, len);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const mime = entry.contentType && entry.contentType !== 'application/octet-stream' ? entry.contentType : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
  return downscaleImageBlob(new Blob([copy], { type: mime }), ext);
}
