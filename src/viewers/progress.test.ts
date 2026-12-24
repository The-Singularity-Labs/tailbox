import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProgressTracker,
  fetchWithProgress,
  formatCompactProgress,
  formatEta,
  formatProgressSummary,
  formatSpeed,
  formatTransferSize,
} from './progress.ts';

describe('viewer download progress & ETA helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('formats sizes, speeds, and ETA edge cases cleanly', () => {
    expect(formatTransferSize(0)).toBe('0 B');
    expect(formatTransferSize(512)).toBe('512 B');
    expect(formatTransferSize(2048)).toBe('2.0 KB');
    expect(formatTransferSize(2 * 1024 * 1024)).toBe('2.00 MB');

    expect(formatSpeed(0)).toBe('');
    expect(formatSpeed(1024 * 512)).toBe('512.0 KB/s');

    expect(formatEta(null)).toBe('Calculating ETA...');
    expect(formatEta(0)).toBe('Finishing...');
    expect(formatEta(0.4)).toBe('< 1s left');
    expect(formatEta(12.1)).toBe('13s left');
    expect(formatEta(59.6)).toBe('1m 0s left');
    expect(formatEta(60)).toBe('1m 0s left');
    expect(formatEta(125)).toBe('2m 5s left');
    expect(formatEta(3665)).toBe('1h 1m left');
  });

  it('formats full and compact progress summaries', () => {
    const p = {
      loadedBytes: 512 * 1024,
      totalBytes: 1024 * 1024,
      bytesPerSec: 256 * 1024,
      percent: 50,
      etaSeconds: 2,
    };
    expect(formatProgressSummary(p)).toBe('50% · 512.0 KB / 1.00 MB · 256.0 KB/s · 2s left');
    expect(formatCompactProgress(p)).toBe('50% · 2s left');

    expect(formatProgressSummary({ ...p, totalBytes: 0, percent: null, etaSeconds: null })).toBe(
      '512.0 KB · 256.0 KB/s',
    );
    expect(formatCompactProgress({ ...p, totalBytes: 0, percent: null, etaSeconds: null })).toBe('512.0 KB');
  });

  it('tracks smoothed throughput, percent, and ETA with a deterministic clock', () => {
    let now = 0;
    const tracker = createProgressTracker(1000, () => now);

    // First instant chunk (< 0.2s): ETA is still calculating
    now = 50;
    const p1 = tracker.update(100);
    expect(p1.percent).toBe(10);
    expect(p1.etaSeconds).toBeNull();

    // After 0.5s at 200 B/s -> ~4s left for remaining 800 B? (loaded=200 after 500ms => ~400 B/s => ~2s left)
    now = 500;
    const p2 = tracker.update(200);
    expect(p2.percent).toBe(20);
    expect(p2.bytesPerSec).toBeGreaterThan(0);
    expect(p2.etaSeconds).not.toBeNull();

    // Completed
    now = 1000;
    const p3 = tracker.update(1000);
    expect(p3.percent).toBe(100);
    expect(p3.etaSeconds).toBe(0);
  });

  it('streams chunks with progress callbacks in fetchWithProgress', async () => {
    const chunkA = new Uint8Array([1, 2, 3, 4]);
    const chunkB = new Uint8Array([5, 6, 7, 8]);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunkA);
        controller.enqueue(chunkB);
        controller.close();
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { 'content-length': '8' },
      }),
    );

    const events: number[] = [];
    const buf = await fetchWithProgress('/mock/book.epub', {
      onProgress: (p) => {
        if (p.percent !== null) events.push(p.percent);
      },
    });

    expect(Array.from(new Uint8Array(buf))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events[events.length - 1]).toBe(100);
  });
});
