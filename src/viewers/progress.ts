import type { DownloadProgress } from '../transport/types.ts';

export type { DownloadProgress };

export function formatTransferSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  return `${formatTransferSize(Math.round(bytesPerSec))}/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return 'Calculating ETA...';
  if (seconds === 0) return 'Finishing...';
  if (seconds < 1) return '< 1s left';
  const totalSecs = Math.ceil(seconds);
  if (totalSecs < 60) return `${totalSecs}s left`;
  if (totalSecs < 3600) {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins}m ${secs}s left`;
  }
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  return `${hrs}h ${mins}m left`;
}

export function formatProgressSummary(p: DownloadProgress): string {
  const speed = formatSpeed(p.bytesPerSec);
  if (p.totalBytes > 0) {
    const pct = p.percent !== null ? Math.round(p.percent) : Math.min(100, Math.round((p.loadedBytes / p.totalBytes) * 100));
    const eta = formatEta(p.etaSeconds);
    const parts = [`${pct}%`, `${formatTransferSize(p.loadedBytes)} / ${formatTransferSize(p.totalBytes)}`];
    if (speed) parts.push(speed);
    if (eta) parts.push(eta);
    return parts.join(' · ');
  }
  const parts = [formatTransferSize(p.loadedBytes)];
  if (speed) parts.push(speed);
  return parts.join(' · ');
}

export function formatCompactProgress(p: DownloadProgress): string {
  if (p.percent !== null) {
    const pct = `${Math.round(p.percent)}%`;
    if (p.etaSeconds !== null && Number.isFinite(p.etaSeconds) && p.etaSeconds > 0) {
      return `${pct} · ${formatEta(p.etaSeconds)}`;
    }
    return pct;
  }
  return formatTransferSize(p.loadedBytes);
}

export interface ProgressTracker {
  update(loadedBytes: number, totalBytes?: number): DownloadProgress;
}

export function createProgressTracker(
  knownTotalBytes = 0,
  nowFn: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
): ProgressTracker {
  const startedAt = nowFn();
  let lastAt = startedAt;
  let lastBytes = 0;
  let smoothedRate = 0;
  let total = Math.max(0, knownTotalBytes || 0);

  return {
    update(loadedBytes: number, nextTotalBytes?: number): DownloadProgress {
      if (nextTotalBytes && nextTotalBytes > 0) {
        total = nextTotalBytes;
      }
      const loaded = Math.max(0, loadedBytes);
      const now = nowFn();
      const totalElapsedSec = Math.max((now - startedAt) / 1000, 0.001);
      const dtSec = (now - lastAt) / 1000;
      const dBytes = loaded - lastBytes;

      if (dtSec >= 0.05 && dBytes >= 0) {
        const instantRate = dBytes / dtSec;
        smoothedRate = smoothedRate > 0 ? smoothedRate * 0.65 + instantRate * 0.35 : instantRate;
        lastAt = now;
        lastBytes = loaded;
      } else if (smoothedRate <= 0 && loaded > 0) {
        smoothedRate = loaded / totalElapsedSec;
      }

      const bytesPerSec = smoothedRate > 0 ? smoothedRate : loaded > 0 ? loaded / totalElapsedSec : 0;
      const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null;

      let etaSeconds: number | null = null;
      if (total > 0) {
        if (loaded >= total) {
          etaSeconds = 0;
        } else if (totalElapsedSec >= 0.2 && bytesPerSec > 0) {
          etaSeconds = Math.max(0, (total - loaded) / bytesPerSec);
        }
      }

      return {
        loadedBytes: loaded,
        totalBytes: total,
        bytesPerSec,
        percent,
        etaSeconds,
      };
    },
  };
}

export async function fetchWithProgress(
  url: string,
  opts?: {
    expectedSize?: number;
    signal?: AbortSignal;
    onProgress?: (p: DownloadProgress) => void;
  },
): Promise<ArrayBuffer> {
  const res = await fetch(url, { signal: opts?.signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const contentLen = Number.parseInt(res.headers.get('content-length') || '0', 10) || 0;
  const totalBytes = contentLen > 0 ? contentLen : Math.max(0, opts?.expectedSize ?? 0);
  const tracker = createProgressTracker(totalBytes);

  if (!res.body) {
    const buf = await res.arrayBuffer();
    opts?.onProgress?.(tracker.update(buf.byteLength, totalBytes || buf.byteLength));
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastEmit = 0;
  let emittedFirst = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      chunks.push(value);
      loaded += value.byteLength;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (!emittedFirst || now - lastEmit >= 100 || (totalBytes > 0 && loaded >= totalBytes)) {
        emittedFirst = true;
        lastEmit = now;
        opts?.onProgress?.(tracker.update(loaded, totalBytes));
      }
    }
  } catch (err) {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    throw err;
  }

  const merged = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  opts?.onProgress?.(tracker.update(loaded, totalBytes || loaded));
  return merged.buffer;
}
