import { describe, expect, it } from 'vitest';
import { BoundedLruMap, isPreviewableThumbEntry, selectIdbEvictions, thumbCacheKey } from './thumbs.ts';

describe('LRU thumbnail cache helpers', () => {
  it('promotes recently accessed keys and evicts least-recently-used entries', () => {
    const evicted: Array<[string, string]> = [];
    const lru = new BoundedLruMap<string>(3, (k, v) => evicted.push([k, v]));

    lru.set('a', 'blob:a');
    lru.set('b', 'blob:b');
    lru.set('c', 'blob:c');

    // Touch 'a' so 'b' becomes the oldest
    expect(lru.get('a')).toBe('blob:a');

    lru.set('d', 'blob:d');
    expect(lru.has('b')).toBe(false);
    expect(lru.has('a')).toBe(true);
    expect(lru.has('c')).toBe(true);
    expect(lru.has('d')).toBe(true);
    expect(evicted).toEqual([['b', 'blob:b']]);
  });

  it('evicts oldest IndexedDB records by both entry count and byte budget', () => {
    const records = [
      { key: 'k1', byteLength: 600, accessedAt: 100 },
      { key: 'k2', byteLength: 600, accessedAt: 300 },
      { key: 'k3', byteLength: 600, accessedAt: 200 },
    ];
    // Byte budget of 1200 bytes should evict oldest ('k1', accessedAt 100)
    expect(selectIdbEvictions(records, 10, 1200)).toEqual(['k1']);
    // Max entries = 1 should evict 'k1' (100) then 'k3' (200), keeping 'k2' (300)
    expect(selectIdbEvictions(records, 1, 10_000)).toEqual(['k1', 'k3']);
  });

  it('detects previewable photo/video entries and builds stable cache keys', () => {
    expect(isPreviewableThumbEntry({ name: 'trip.jpg', isDirectory: false, size: 1024 })).toBe(true);
    expect(isPreviewableThumbEntry({ name: 'clip.mp4', isDirectory: false, size: 50_000_000 })).toBe(true);
    expect(isPreviewableThumbEntry({ name: 'notes.md', isDirectory: false, size: 512 })).toBe(false);
    expect(isPreviewableThumbEntry({ name: 'photos', isDirectory: true, size: 0 })).toBe(false);
    expect(
      thumbCacheKey({ path: '/a/b.jpg', etag: '"e1"', size: 42, lastModified: 'Wed' }),
    ).toBe('/a/b.jpg|"e1"|42');
  });
});
