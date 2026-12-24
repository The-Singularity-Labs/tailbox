import { beforeEach, describe, expect, it } from 'vitest';
import type { TaildriveEntry } from '../transport/types.ts';
import {
  __resetSearchIndexForTest,
  addTag,
  clearSearchIndex,
  exportDbBytes,
  getAllDescriptions,
  getDescriptionForPath,
  importDbBytes,
  listAllTags,
  parseSearchQuery,
  removeIndexedPath,
  removeTag,
  searchIndex,
  setDescription,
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
    const folderEntry: TaildriveEntry = {
      path: '/taildrive.test/nas-01/mediarw/',
      name: 'mediarw',
      isDirectory: true,
      size: 0,
      lastModified: 'Thu, 24 Dec 2026 03:45:56 GMT',
      etag: 'd1',
      contentType: 'httpd/unix-directory',
      depth: 3,
    };
    const stats = await upsertEntries([folderEntry, ...SAMPLE_ENTRIES]);
    expect(stats.fileCount).toBe(3);
    expect(stats.folderCount).toBe(1);
    expect(stats.totalItems).toBe(4);
    expect(stats.totalContentBytes).toBe(229 + 162 + 4096);
    expect(stats.tagCount).toBe(0);
    expect(stats.taggedItemCount).toBe(0);

    const hits = await searchIndex('brid');
    expect(hits.map((h) => h.name)).toEqual(['bridge.ts']);

    const pdfHits = await searchIndex('tax');
    expect(pdfHits.map((h) => h.name)).toEqual(['tax_2026.pdf']);
  });

  it('parses freeTokens, tags, and exts cleanly', () => {
    const parsed = parseSearchQuery('notes #family ext:md');
    expect(parsed.freeTokens).toEqual(['notes']);
    expect(parsed.tags).toEqual(['family']);
    expect(parsed.exts).toEqual(['md']);
  });

  it('adds and removes custom tags, preserves tags on re-index, and supports tag: / # / ext: filters', async () => {
    await upsertEntries(SAMPLE_ENTRIES);

    const added = await addTag('/taildrive.test/nas-01/docsro/tax_2026.pdf', '#Finance');
    expect(added.tags).toEqual(['finance']);
    await addTag('/taildrive.test/nas-01/docsro/tax_2026.pdf', '2026');
    const added2 = await addTag('/taildrive.test/nas-01/mediarw/notes.md', 'Important Note');
    expect(added2.stats.tagCount).toBe(3);
    expect(added2.stats.taggedItemCount).toBe(2);

    // Re-index must preserve existing tags
    await upsertEntries(SAMPLE_ENTRIES);

    expect((await listAllTags()).map((t) => t.tag)).toEqual(['2026', 'finance', 'important-note']);
    expect((await searchIndex('tag:finance')).map((h) => h.name)).toEqual(['tax_2026.pdf']);
    expect((await searchIndex('#finance')).map((h) => h.name)).toEqual(['tax_2026.pdf']);
    expect((await searchIndex('', { activeTag: 'important-note' })).map((h) => h.name)).toEqual(['notes.md']);
    expect((await searchIndex('ext:ts')).map((h) => h.name)).toEqual(['bridge.ts']);

    const removed = await removeTag('/taildrive.test/nas-01/docsro/tax_2026.pdf', 'finance');
    expect(removed.tags).toEqual(['2026']);
    expect(await searchIndex('tag:finance')).toEqual([]);
  });

  it('supports multi-tag filtering', async () => {
    await upsertEntries(SAMPLE_ENTRIES);
    await addTag('/taildrive.test/nas-01/docsro/tax_2026.pdf', 'finance');
    await addTag('/taildrive.test/nas-01/docsro/tax_2026.pdf', '2026');
    await addTag('/taildrive.test/nas-01/mediarw/notes.md', 'finance');

    const both = await searchIndex('', { activeTags: ['finance', '2026'] });
    expect(both.map((h) => h.name)).toEqual(['tax_2026.pdf']);
  });

  it('stores, searches, preserves, and clears file descriptions', async () => {
    await upsertEntries(SAMPLE_ENTRIES);
    const saved = await setDescription(
      '/taildrive.test/nas-01/mediarw/notes.md',
      'Quarterly roadmap and server migration checklist',
    );
    expect(saved.description).toBe('Quarterly roadmap and server migration checklist');
    expect(saved.stats.describedItemCount).toBe(1);
    expect(await getDescriptionForPath('/taildrive.test/nas-01/mediarw/notes.md')).toContain('migration');
    expect((await getAllDescriptions()).length).toBe(1);

    const hits = await searchIndex('migration');
    expect(hits.map((h) => h.name)).toEqual(['notes.md']);
    expect(hits[0].description).toContain('Quarterly roadmap');

    // Re-index and clearSearchIndex(true) must preserve descriptions
    await upsertEntries(SAMPLE_ENTRIES);
    expect((await searchIndex('checklist')).map((h) => h.name)).toEqual(['notes.md']);

    await clearSearchIndex(true);
    expect(await getDescriptionForPath('/taildrive.test/nas-01/mediarw/notes.md')).toContain('migration');

    // Clearing description removes it from count and search
    const cleared = await setDescription('/taildrive.test/nas-01/mediarw/notes.md', '   ');
    expect(cleared.stats.describedItemCount).toBe(0);
    expect(await searchIndex('migration')).toEqual([]);
  });

  it('handles punctuation safely without throwing FTS5 syntax errors', async () => {
    await upsertEntries(SAMPLE_ENTRIES);
    const hits = await searchIndex('foo-bar.ts (1) "quoted"*');
    expect(Array.isArray(hits)).toBe(true);
  });

  it('round-trips files, FTS5 index, tags, and descriptions via export/deserialize and rejects invalid bytes', async () => {
    await upsertEntries(SAMPLE_ENTRIES);
    await addTag('/taildrive.test/nas-01/mediarw/notes.md', 'reading');
    await setDescription('/taildrive.test/nas-01/mediarw/notes.md', 'Family vacation notes');

    const exported = await exportDbBytes();
    expect(exported.byteLength).toBeGreaterThan(0);

    await clearSearchIndex(false);
    expect(await searchIndex('notes')).toEqual([]);

    const restored = await importDbBytes(exported);
    expect(restored.fileCount).toBe(3);
    expect(restored.tagCount).toBe(1);
    expect(restored.describedItemCount).toBe(1);
    expect((await searchIndex('tag:reading')).map((h) => h.name)).toEqual(['notes.md']);
    expect((await searchIndex('vacation')).map((h) => h.name)).toEqual(['notes.md']);
    expect((await searchIndex('brid')).map((h) => h.name)).toEqual(['bridge.ts']);

    await expect(importDbBytes(new TextEncoder().encode('not a sqlite index'))).rejects.toThrow(
      'Invalid search index file.',
    );
  });

  it('migrates a legacy 2,000-row 6-column FTS5 DB without fts_map quickly and supports search, tags, descriptions, and removal', async () => {
    const { default: sqlite3InitModule } = await import('@sqlite.org/sqlite-wasm');
    const sqlite3 = await (sqlite3InitModule as unknown as (opts?: Record<string, unknown>) => Promise<any>)({
      print: () => {},
      printErr: () => {},
    });
    const legacy = new sqlite3.oo1.DB(':memory:', 'c');
    legacy.exec(`
      CREATE TABLE files (
        path TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        parent TEXT NOT NULL,
        ext TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        last_modified TEXT NOT NULL DEFAULT '',
        is_dir INTEGER NOT NULL DEFAULT 0,
        indexed_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE tags (
        path TEXT NOT NULL,
        tag TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (path, tag)
      );
      CREATE VIRTUAL TABLE files_fts USING fts5(
        path UNINDEXED,
        name,
        parent,
        ext,
        mime,
        tags,
        tokenize='unicode61 remove_diacritics 2'
      );
      BEGIN;
    `);
    for (let i = 0; i < 2000; i++) {
      const p = `/taildrive.test/nas-01/archive/item_${i}.txt`;
      const name = `item_${i}.txt`;
      const tag = i === 1234 ? 'legacytag' : '';
      legacy.exec({
        sql: 'INSERT INTO files (path, name, parent, ext, mime, size, last_modified, is_dir, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1000)',
        bind: [p, name, '/taildrive.test/nas-01/archive/', 'txt', 'text/plain', 100 + i, '2026-01-01'],
      });
      if (tag) {
        legacy.exec({
          sql: 'INSERT INTO tags (path, tag, created_at) VALUES (?, ?, 1000)',
          bind: [p, tag],
        });
      }
      legacy.exec({
        sql: 'INSERT INTO files_fts (path, name, parent, ext, mime, tags) VALUES (?, ?, ?, ?, ?, ?)',
        bind: [p, name, '/taildrive.test/nas-01/archive/', 'txt', 'text/plain', tag],
      });
    }
    legacy.exec('COMMIT;');
    const raw = sqlite3.capi.sqlite3_js_db_export(legacy);
    const legacyBytes = raw instanceof Uint8Array ? new Uint8Array(raw) : new Uint8Array(raw);
    legacy.close();

    const start = performance.now();
    const stats = await importDbBytes(legacyBytes);
    const elapsedMs = performance.now() - start;

    expect(stats.fileCount).toBe(2000);
    expect(stats.tagCount).toBe(1);
    expect(elapsedMs).toBeLessThan(2000);

    expect((await searchIndex('item_1234')).map((h) => h.name)).toEqual(['item_1234.txt']);
    expect((await searchIndex('tag:legacytag')).map((h) => h.name)).toEqual(['item_1234.txt']);

    await setDescription('/taildrive.test/nas-01/archive/item_1234.txt', 'Important migrated note');
    expect((await searchIndex('migrated')).map((h) => h.name)).toEqual(['item_1234.txt']);

    const afterRemove = await removeIndexedPath('/taildrive.test/nas-01/archive/item_1234.txt');
    expect(afterRemove.fileCount).toBe(1999);
    expect(await searchIndex('item_1234')).toEqual([]);
  });
});
