import { beforeEach, describe, expect, it } from 'vitest';
import type { TaildriveEntry } from '../transport/types.ts';
import {
  __resetSearchIndexForTest,
  addTag,
  clearSearchIndex,
  exportDbBytes,
  importDbBytes,
  listAllTags,
  removeTag,
  searchIndex,
  upsertEntries,
} from './search-index.ts';

const SAMPLE_ENTRIES: TaildriveEntry[] = [
  {
    path: '/taildrive.test/nas-01/mediarw/bridge.ts',
    name: 'bridge.ts',
    isDirectory: false,
    size: 229,
    lastModified: 'Thu, 24 Dec 2026 03:45:56 GMT',
    etag: 'e1',
    contentType: 'text/typescript',
    depth: 4,
  },
  {
    path: '/taildrive.test/nas-01/mediarw/notes.md',
    name: 'notes.md',
    isDirectory: false,
    size: 162,
    lastModified: 'Thu, 24 Dec 2026 03:45:56 GMT',
    etag: 'e2',
    contentType: 'text/markdown',
    depth: 4,
  },
  {
    path: '/taildrive.test/nas-01/docsro/tax_2026.pdf',
    name: 'tax_2026.pdf',
    isDirectory: false,
    size: 4096,
    lastModified: 'Thu, 24 Dec 2026 03:45:56 GMT',
    etag: 'e3',
    contentType: 'application/pdf',
    depth: 4,
  },
];

describe('SQLite FTS5 search index & custom tags', () => {
  beforeEach(async () => {
    await __resetSearchIndexForTest();
  });

  it('indexes entries and supports FTS5 prefix search', async () => {
    const stats = await upsertEntries(SAMPLE_ENTRIES);
    expect(stats.fileCount).toBe(3);

    const hits = await searchIndex('brid');
    expect(hits.map((h) => h.name)).toEqual(['bridge.ts']);

    const pdfHits = await searchIndex('tax');
    expect(pdfHits.map((h) => h.name)).toEqual(['tax_2026.pdf']);
  });

  it('adds and removes custom tags, preserves tags on re-index, and supports tag: / # / ext: filters', async () => {
    await upsertEntries(SAMPLE_ENTRIES);

    const added = await addTag('/taildrive.test/nas-01/docsro/tax_2026.pdf', '#Finance');
    expect(added.tags).toEqual(['finance']);
    await addTag('/taildrive.test/nas-01/mediarw/notes.md', 'Important Note');

    // Re-index must preserve existing tags
    await upsertEntries(SAMPLE_ENTRIES);

    expect((await listAllTags()).map((t) => t.tag)).toEqual(['finance', 'important-note']);
    expect((await searchIndex('tag:finance')).map((h) => h.name)).toEqual(['tax_2026.pdf']);
    expect((await searchIndex('#finance')).map((h) => h.name)).toEqual(['tax_2026.pdf']);
    expect((await searchIndex('', { activeTag: 'important-note' })).map((h) => h.name)).toEqual(['notes.md']);
    expect((await searchIndex('ext:ts')).map((h) => h.name)).toEqual(['bridge.ts']);

    const removed = await removeTag('/taildrive.test/nas-01/docsro/tax_2026.pdf', 'finance');
    expect(removed.tags).toEqual([]);
    expect(await searchIndex('tag:finance')).toEqual([]);
  });

  it('handles punctuation safely without throwing FTS5 syntax errors', async () => {
    await upsertEntries(SAMPLE_ENTRIES);
    const hits = await searchIndex('foo-bar.ts (1) "quoted"*');
    expect(Array.isArray(hits)).toBe(true);
  });

  it('round-trips files, FTS5 index, and tags via export/deserialize', async () => {
    await upsertEntries(SAMPLE_ENTRIES);
    await addTag('/taildrive.test/nas-01/mediarw/notes.md', 'reading');

    const exported = await exportDbBytes();
    expect(exported.byteLength).toBeGreaterThan(0);

    await clearSearchIndex(false);
    expect(await searchIndex('notes')).toEqual([]);

    const restored = await importDbBytes(exported);
    expect(restored.fileCount).toBe(3);
    expect(restored.tagCount).toBe(1);
    expect((await searchIndex('tag:reading')).map((h) => h.name)).toEqual(['notes.md']);
    expect((await searchIndex('brid')).map((h) => h.name)).toEqual(['bridge.ts']);
  });
});
