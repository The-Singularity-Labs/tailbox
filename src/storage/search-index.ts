import type { TaildriveEntry } from '../transport/types.ts';

export interface IndexStats {
  fileCount: number;
  folderCount: number;
  totalItems: number;
  totalContentBytes: number;
  tagCount: number;
  taggedItemCount: number;
  describedItemCount: number;
  byteLength: number;
  lastIndexedAt: number;
}

export interface SearchHit {
  path: string;
  name: string;
  parent: string;
  ext: string;
  mime: string;
  size: number;
  lastModified: string;
  isDir: boolean;
  tags: string[];
  description: string;
}

export interface TagSummary {
  tag: string;
  count: number;
}

const META_KEY = 'tailbox_sqlite_meta_v1';
const DB_LS_KEY = 'tailbox_sqlite_db_v1';
const MAX_LS_BYTES = 2 * 1024 * 1024;
const IDB_NAME = 'tailbox_sqlite_idb_v1';
const IDB_STORE = 'db';
const IDB_KEY = 'main';

let sqlite3Promise: Promise<any> | null = null;
let dbInstance: any = null;
let lastIndexedAt = 0;

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function normalizeTag(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]/g, '');
}

function extFromName(name: string, isDir: boolean): string {
  if (isDir) return '';
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return '';
  return name.slice(idx + 1).toLowerCase();
}

function parentFromPath(path: string): string {
  const segs = path.split('/').filter(Boolean);
  if (segs.length <= 1) return '/';
  segs.pop();
  return `/${segs.join('/')}/`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const idb = req.result;
        if (!idb.objectStoreNames.contains(IDB_STORE)) {
          idb.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetBytes(): Promise<Uint8Array | null> {
  const idb = await openIdb();
  if (!idb) return null;
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => {
        const val = req.result;
        if (val instanceof Uint8Array) resolve(val);
        else if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
        else resolve(null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutBytes(bytes: Uint8Array): Promise<void> {
  const idb = await openIdb();
  if (!idb) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(bytes, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDeleteBytes(): Promise<void> {
  const idb = await openIdb();
  if (!idb) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function loadSqlite3(): Promise<any> {
  if (!sqlite3Promise) {
    sqlite3Promise = (async () => {
      const { default: sqlite3InitModule } = await import('@sqlite.org/sqlite-wasm');
      const init = sqlite3InitModule as unknown as (opts?: Record<string, unknown>) => Promise<any>;
      if (isBrowser()) {
        const wasmMod = await import('@sqlite.org/sqlite-wasm/sqlite3.wasm?url');
        const wasmUrl = wasmMod.default;
        return init({
          print: () => {},
          printErr: () => {},
          locateFile: (file: string) => (file.endsWith('.wasm') ? wasmUrl : file),
        });
      }
      return init({ print: () => {}, printErr: () => {} });
    })();
  }
  return sqlite3Promise;
}

function ensureSchema(db: any): boolean {
  db.exec(`
    CREATE TABLE IF NOT EXISTS files (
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
    CREATE TABLE IF NOT EXISTS tags (
      path TEXT NOT NULL,
      tag TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (path, tag)
    );
    CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
    CREATE TABLE IF NOT EXISTS descriptions (
      path TEXT PRIMARY KEY,
      description TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS fts_map (
      rid INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL UNIQUE
    );
  `);

  const ftsSql = String(
    db.selectValue("SELECT sql FROM sqlite_master WHERE type='table' AND name='files_fts'") ?? '',
  );
  const ftsNeedsMigration = !ftsSql || !/\bdescription\b/i.test(ftsSql);
  const ftsMapCount = Number(db.selectValue('SELECT COUNT(*) FROM fts_map') ?? 0) || 0;
  const sourceRowCount =
    (Number(db.selectValue('SELECT COUNT(*) FROM files') ?? 0) || 0) +
    (Number(db.selectValue('SELECT COUNT(*) FROM tags') ?? 0) || 0) +
    (Number(db.selectValue('SELECT COUNT(*) FROM descriptions') ?? 0) || 0);
  const needsMapBackfill = !ftsNeedsMigration && ftsMapCount === 0 && sourceRowCount > 0;

  if (ftsNeedsMigration || needsMapBackfill) {
    db.exec('BEGIN');
    try {
      db.exec(`
        DROP TABLE IF EXISTS files_fts;
        CREATE VIRTUAL TABLE files_fts USING fts5(
          path UNINDEXED,
          name,
          parent,
          ext,
          mime,
          tags,
          description,
          tokenize='unicode61 remove_diacritics 2'
        );
        DELETE FROM fts_map;
        INSERT OR IGNORE INTO fts_map (path)
          SELECT path FROM files
          UNION SELECT path FROM tags
          UNION SELECT path FROM descriptions;
        INSERT INTO files_fts (rowid, path, name, parent, ext, mime, tags, description)
          SELECT
            m.rid,
            m.path,
            COALESCE(f.name, m.path),
            COALESCE(f.parent, '/'),
            COALESCE(f.ext, ''),
            COALESCE(f.mime, ''),
            COALESCE((SELECT GROUP_CONCAT(t.tag, ' ') FROM tags t WHERE t.path = m.path), ''),
            COALESCE((SELECT d.description FROM descriptions d WHERE d.path = m.path), '')
          FROM fts_map m
          LEFT JOIN files f ON f.path = m.path
          WHERE f.path IS NOT NULL
             OR EXISTS (SELECT 1 FROM tags t WHERE t.path = m.path)
             OR EXISTS (SELECT 1 FROM descriptions d WHERE d.path = m.path AND TRIM(d.description) != '');
      `);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return Boolean(ftsSql) || sourceRowCount > 0;
  }

  return false;
}

function loadSavedMeta(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<IndexStats>;
    if (typeof parsed.lastIndexedAt === 'number') lastIndexedAt = parsed.lastIndexedAt;
  } catch {
    // ignore
  }
}

async function getDb(): Promise<any> {
  if (dbInstance) return dbInstance;
  const sqlite3 = await loadSqlite3();
  const db = new sqlite3.oo1.DB(':memory:', 'c');

  if (isBrowser()) {
    loadSavedMeta();
    let savedBytes = await idbGetBytes();
    if (!savedBytes && typeof localStorage !== 'undefined') {
      try {
        const b64 = localStorage.getItem(DB_LS_KEY);
        if (b64) savedBytes = base64ToBytes(b64);
      } catch {
        // ignore corrupt localStorage blob
      }
    }
    if (savedBytes && savedBytes.byteLength > 0) {
      let migrated = false;
      try {
        const p = sqlite3.wasm.allocFromTypedArray(savedBytes);
        const flags =
          sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE;
        sqlite3.capi.sqlite3_deserialize(
          db.pointer,
          'main',
          p,
          savedBytes.byteLength,
          savedBytes.byteLength,
          flags,
        );
        migrated = ensureSchema(db);
      } catch {
        migrated = ensureSchema(db);
      }
      if (migrated) {
        try {
          await persistDb(db);
        } catch {
          // ignore persistence quota failures on migration
        }
      }
    } else {
      ensureSchema(db);
    }
  } else {
    ensureSchema(db);
  }

  dbInstance = db;
  return db;
}

function computeStatsSync(db: any, byteLength = 0): IndexStats {
  const fileCount =
    Number(db.selectValue('SELECT COUNT(*) FROM files WHERE is_dir = 0') ?? 0) || 0;
  const folderCount =
    Number(db.selectValue('SELECT COUNT(*) FROM files WHERE is_dir = 1') ?? 0) || 0;
  const totalItems = fileCount + folderCount;
  const totalContentBytes =
    Number(db.selectValue('SELECT COALESCE(SUM(size), 0) FROM files WHERE is_dir = 0') ?? 0) || 0;
  const tagCount =
    Number(db.selectValue('SELECT COUNT(*) FROM tags') ?? 0) || 0;
  const taggedItemCount =
    Number(db.selectValue('SELECT COUNT(DISTINCT path) FROM tags') ?? 0) || 0;
  const describedItemCount =
    Number(db.selectValue("SELECT COUNT(*) FROM descriptions WHERE TRIM(description) != ''") ?? 0) || 0;
  return {
    fileCount,
    folderCount,
    totalItems,
    totalContentBytes,
    tagCount,
    taggedItemCount,
    describedItemCount,
    byteLength,
    lastIndexedAt,
  };
}

async function persistDb(db: any): Promise<IndexStats> {
  let bytes: Uint8Array | null = null;
  try {
    const sqlite3 = await loadSqlite3();
    const raw = sqlite3.capi.sqlite3_js_db_export(db);
    bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  } catch {
    bytes = null;
  }

  const byteLength = bytes ? bytes.byteLength : 0;
  const stats = computeStatsSync(db, byteLength);

  if (isBrowser() && bytes) {
    await idbPutBytes(bytes);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(META_KEY, JSON.stringify(stats));
      } catch {
        // ignore quota errors
      }
      if (bytes.byteLength <= MAX_LS_BYTES) {
        try {
          localStorage.setItem(DB_LS_KEY, bytesToBase64(bytes));
        } catch {
          try {
            localStorage.removeItem(DB_LS_KEY);
          } catch {
            // ignore
          }
        }
      } else {
        try {
          localStorage.removeItem(DB_LS_KEY);
        } catch {
          // ignore
        }
      }
    }
  }

  return stats;
}

function getTagsJoinedSync(db: any, path: string): string {
  const rows = db.exec({
    sql: 'SELECT tag FROM tags WHERE path = ? ORDER BY tag ASC',
    bind: [path],
    returnValue: 'resultRows',
    rowMode: 'array',
  }) as unknown[][];
  return rows.map((r) => String(r[0] ?? '')).filter(Boolean).join(' ');
}

function getDescriptionSync(db: any, path: string): string {
  return String(db.selectValue('SELECT description FROM descriptions WHERE path = ?', [path]) ?? '');
}

function computeDbByteLengthSync(db: any): number {
  const pageCount = Number(db.selectValue('PRAGMA page_count') ?? 0) || 0;
  const pageSize = Number(db.selectValue('PRAGMA page_size') ?? 0) || 0;
  return pageCount * pageSize;
}

function rebuildFtsRowSync(db: any, path: string): void {
  const existingRid = db.selectValue('SELECT rid FROM fts_map WHERE path = ?', [path]);
  if (existingRid != null) {
    db.exec({ sql: 'DELETE FROM files_fts WHERE rowid = ?', bind: [existingRid] });
  }
  const rows = db.exec({
    sql: 'SELECT path, name, parent, ext, mime FROM files WHERE path = ?',
    bind: [path],
    returnValue: 'resultRows',
    rowMode: 'object',
  }) as Array<{ path: string; name: string; parent: string; ext: string; mime: string }>;
  const tagsJoined = getTagsJoinedSync(db, path);
  const desc = getDescriptionSync(db, path);
  if (rows.length > 0 || tagsJoined || desc) {
    db.exec({ sql: 'INSERT OR IGNORE INTO fts_map (path) VALUES (?)', bind: [path] });
    const rid = db.selectValue('SELECT rid FROM fts_map WHERE path = ?', [path]);
    if (rows.length > 0) {
      const r = rows[0];
      db.exec({
        sql: 'INSERT INTO files_fts (rowid, path, name, parent, ext, mime, tags, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        bind: [rid, r.path, r.name, r.parent, r.ext, r.mime, tagsJoined, desc],
      });
    } else {
      const name = path.split('/').filter(Boolean).pop() || path;
      const isDir = path.endsWith('/');
      db.exec({
        sql: 'INSERT INTO files_fts (rowid, path, name, parent, ext, mime, tags, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        bind: [rid, path, name, parentFromPath(path), extFromName(name, isDir), '', tagsJoined, desc],
      });
    }
  } else if (existingRid != null) {
    db.exec({ sql: 'DELETE FROM fts_map WHERE rid = ?', bind: [existingRid] });
  }
}

export async function initSearchIndex(): Promise<IndexStats> {
  const db = await getDb();
  const byteLength = computeDbByteLengthSync(db);
  return computeStatsSync(db, byteLength);
}

export async function getIndexStats(): Promise<IndexStats> {
  return initSearchIndex();
}

export async function exportDbBytes(): Promise<Uint8Array> {
  const db = await getDb();
  const sqlite3 = await loadSqlite3();
  const raw = sqlite3.capi.sqlite3_js_db_export(db);
  return raw instanceof Uint8Array ? new Uint8Array(raw) : new Uint8Array(raw);
}

export async function importDbBytes(bytes: Uint8Array): Promise<IndexStats> {
  if (bytes.byteLength < 16) {
    throw new Error('Invalid search index file.');
  }
  const header = new TextDecoder('ascii').decode(bytes.subarray(0, 16));
  if (header !== 'SQLite format 3\0') {
    throw new Error('Invalid search index file.');
  }
  const sqlite3 = await loadSqlite3();
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  const p = sqlite3.wasm.allocFromTypedArray(bytes);
  const flags =
    sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE;
  const rc = sqlite3.capi.sqlite3_deserialize(
    db.pointer,
    'main',
    p,
    bytes.byteLength,
    bytes.byteLength,
    flags,
  );
  if (rc !== 0) {
    db.close();
    throw new Error('Invalid search index file.');
  }
  try {
    ensureSchema(db);
  } catch {
    db.close();
    throw new Error('Invalid search index file.');
  }
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
  }
  lastIndexedAt = Number(db.selectValue('SELECT COALESCE(MAX(indexed_at), 0) FROM files') ?? 0) || Date.now();
  dbInstance = db;
  return persistDb(db);
}

export async function upsertEntries(entries: TaildriveEntry[], opts?: { persist?: boolean }): Promise<IndexStats> {
  const db = await getDb();
  const now = Date.now();
  if (entries.length > 0) {
    db.exec('BEGIN');
    try {
      for (const e of entries) {
        if (!e.path) continue;
        const parent = parentFromPath(e.path);
        const ext = extFromName(e.name, e.isDirectory);
        const mime = e.contentType || '';
        const size = e.isDirectory ? 0 : Math.max(0, Number(e.size) || 0);
        db.exec({
          sql: `INSERT INTO files (path, name, parent, ext, mime, size, last_modified, is_dir, indexed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET
                  name=excluded.name,
                  parent=excluded.parent,
                  ext=excluded.ext,
                  mime=excluded.mime,
                  size=excluded.size,
                  last_modified=excluded.last_modified,
                  is_dir=excluded.is_dir,
                  indexed_at=excluded.indexed_at`,
          bind: [e.path, e.name, parent, ext, mime, size, e.lastModified || '', e.isDirectory ? 1 : 0, now],
        });
        rebuildFtsRowSync(db, e.path);
      }
      db.exec('COMMIT');
      lastIndexedAt = now;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return opts?.persist === false ? computeStatsSync(db, 0) : persistDb(db);
}

export async function removeIndexedPath(path: string): Promise<IndexStats> {
  const db = await getDb();
  const likePrefix = path.endsWith('/') ? `${path}%` : `${path}/%`;
  db.exec('BEGIN');
  try {
    db.exec({
      sql: 'DELETE FROM files_fts WHERE rowid IN (SELECT rid FROM fts_map WHERE path = ? OR path LIKE ?)',
      bind: [path, likePrefix],
    });
    db.exec({ sql: 'DELETE FROM fts_map WHERE path = ? OR path LIKE ?', bind: [path, likePrefix] });
    db.exec({ sql: 'DELETE FROM files WHERE path = ? OR path LIKE ?', bind: [path, likePrefix] });
    db.exec({ sql: 'DELETE FROM tags WHERE path = ? OR path LIKE ?', bind: [path, likePrefix] });
    db.exec({ sql: 'DELETE FROM descriptions WHERE path = ? OR path LIKE ?', bind: [path, likePrefix] });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return persistDb(db);
}

export async function getTagsForPath(path: string): Promise<string[]> {
  if (!path) return [];
  const db = await getDb();
  const rows = db.exec({
    sql: 'SELECT tag FROM tags WHERE path = ? ORDER BY tag ASC',
    bind: [path],
    returnValue: 'resultRows',
    rowMode: 'array',
  }) as unknown[][];
  return rows.map((r) => String(r[0] ?? '')).filter(Boolean);
}

export async function listAllTags(): Promise<TagSummary[]> {
  const db = await getDb();
  const rows = db.exec({
    sql: 'SELECT tag, COUNT(*) as cnt FROM tags GROUP BY tag ORDER BY cnt DESC, tag ASC',
    returnValue: 'resultRows',
    rowMode: 'object',
  }) as Array<{ tag: string; cnt: number }>;
  return rows.map((r) => ({ tag: String(r.tag), count: Number(r.cnt) || 0 }));
}

export async function getAllTagEntries(): Promise<Array<{ path: string; tag: string }>> {
  const db = await getDb();
  const rows = db.exec({
    sql: 'SELECT path, tag FROM tags ORDER BY path ASC, tag ASC',
    returnValue: 'resultRows',
    rowMode: 'object',
  }) as Array<{ path: string; tag: string }>;
  return rows.map((r) => ({ path: String(r.path), tag: String(r.tag) }));
}

export async function getDescriptionForPath(path: string): Promise<string> {
  if (!path) return '';
  const db = await getDb();
  return getDescriptionSync(db, path);
}

export async function getAllDescriptions(): Promise<Array<{ path: string; description: string }>> {
  const db = await getDb();
  const rows = db.exec({
    sql: "SELECT path, description FROM descriptions WHERE TRIM(description) != '' ORDER BY path ASC",
    returnValue: 'resultRows',
    rowMode: 'object',
  }) as Array<{ path: string; description: string }>;
  return rows.map((r) => ({ path: String(r.path), description: String(r.description) }));
}

export async function setDescription(
  path: string,
  rawDescription: string,
  entryMeta?: Partial<TaildriveEntry>,
): Promise<{ description: string; stats: IndexStats }> {
  const description = rawDescription.trim();
  if (!path) {
    const db = await getDb();
    return { description: '', stats: computeStatsSync(db, 0) };
  }
  const db = await getDb();
  const now = Date.now();
  db.exec('BEGIN');
  try {
    if (description && entryMeta?.name) {
      const existing = Number(db.selectValue('SELECT COUNT(*) FROM files WHERE path = ?', [path]) ?? 0);
      if (existing === 0) {
        const isDir = Boolean(entryMeta.isDirectory ?? path.endsWith('/'));
        db.exec({
          sql: `INSERT OR IGNORE INTO files (path, name, parent, ext, mime, size, last_modified, is_dir, indexed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          bind: [
            path,
            entryMeta.name,
            parentFromPath(path),
            extFromName(entryMeta.name, isDir),
            entryMeta.contentType || '',
            isDir ? 0 : Math.max(0, Number(entryMeta.size) || 0),
            entryMeta.lastModified || '',
            isDir ? 1 : 0,
            now,
          ],
        });
      }
    }
    if (description) {
      db.exec({
        sql: `INSERT INTO descriptions (path, description, updated_at)
              VALUES (?, ?, ?)
              ON CONFLICT(path) DO UPDATE SET description=excluded.description, updated_at=excluded.updated_at`,
        bind: [path, description, now],
      });
    } else {
      db.exec({ sql: 'DELETE FROM descriptions WHERE path = ?', bind: [path] });
    }
    rebuildFtsRowSync(db, path);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const stats = await persistDb(db);
  return { description, stats };
}

export async function addTag(
  path: string,
  rawTag: string,
  entryMeta?: Partial<TaildriveEntry>,
): Promise<{ tags: string[]; stats: IndexStats }> {
  const tag = normalizeTag(rawTag);
  if (!path || !tag) {
    const db = await getDb();
    return { tags: await getTagsForPath(path), stats: computeStatsSync(db, 0) };
  }
  const db = await getDb();
  const now = Date.now();
  db.exec('BEGIN');
  try {
    if (entryMeta?.name) {
      const existing = Number(db.selectValue('SELECT COUNT(*) FROM files WHERE path = ?', [path]) ?? 0);
      if (existing === 0) {
        const isDir = Boolean(entryMeta.isDirectory ?? path.endsWith('/'));
        db.exec({
          sql: `INSERT OR IGNORE INTO files (path, name, parent, ext, mime, size, last_modified, is_dir, indexed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          bind: [
            path,
            entryMeta.name,
            parentFromPath(path),
            extFromName(entryMeta.name, isDir),
            entryMeta.contentType || '',
            isDir ? 0 : Math.max(0, Number(entryMeta.size) || 0),
            entryMeta.lastModified || '',
            isDir ? 1 : 0,
            now,
          ],
        });
      }
    }
    db.exec({
      sql: 'INSERT OR IGNORE INTO tags (path, tag, created_at) VALUES (?, ?, ?)',
      bind: [path, tag, now],
    });
    rebuildFtsRowSync(db, path);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const stats = await persistDb(db);
  const tags = await getTagsForPath(path);
  return { tags, stats };
}

export async function removeTag(
  path: string,
  rawTag: string,
): Promise<{ tags: string[]; stats: IndexStats }> {
  const tag = normalizeTag(rawTag);
  const db = await getDb();
  db.exec('BEGIN');
  try {
    db.exec({ sql: 'DELETE FROM tags WHERE path = ? AND tag = ?', bind: [path, tag] });
    rebuildFtsRowSync(db, path);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const stats = await persistDb(db);
  const tags = await getTagsForPath(path);
  return { tags, stats };
}

function escapeFtsTerm(term: string): string {
  const cleaned = term.replace(/["*^():]/g, ' ').trim();
  if (!cleaned) return '';
  // Wrap each alphanumeric/symbol chunk in double quotes with prefix match
  const parts = cleaned
    .split(/[^a-zA-Z0-9_]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  return parts.map((p) => `"${p}"*`).join(' AND ');
}

export interface ParsedSearchQuery {
  tags: string[];
  exts: string[];
  freeTokens: string[];
  ftsMatch: string;
}

export function parseSearchQuery(rawQuery: string, activeTag: string | string[] = ''): ParsedSearchQuery {
  const tags: string[] = [];
  const exts: string[] = [];
  const freeTokens: string[] = [];
  const freeTerms: string[] = [];

  const activeList = Array.isArray(activeTag) ? activeTag : activeTag ? [activeTag] : [];
  for (const raw of activeList) {
    const t = normalizeTag(raw);
    if (t && !tags.includes(t)) tags.push(t);
  }

  for (const token of rawQuery.trim().split(/\s+/).filter(Boolean)) {
    if (/^tag:/i.test(token)) {
      const t = normalizeTag(token.slice(4));
      if (t && !tags.includes(t)) tags.push(t);
    } else if (/^#[a-zA-Z0-9._-]+$/.test(token)) {
      const t = normalizeTag(token);
      if (t && !tags.includes(t)) tags.push(t);
    } else if (/^ext:/i.test(token)) {
      const e = token.slice(4).replace(/^\.+/, '').toLowerCase();
      if (e && !exts.includes(e)) exts.push(e);
    } else {
      freeTokens.push(token.toLowerCase());
      const escaped = escapeFtsTerm(token);
      if (escaped) freeTerms.push(escaped);
    }
  }

  return {
    tags,
    exts,
    freeTokens,
    ftsMatch: freeTerms.join(' AND '),
  };
}

export async function searchIndex(
  query: string,
  opts?: { activeTag?: string; activeTags?: string[]; limit?: number },
): Promise<SearchHit[]> {
  const db = await getDb();
  const limit = Math.max(1, Math.min(500, opts?.limit ?? 120));
  const parsed = parseSearchQuery(
    query,
    opts?.activeTags?.length ? opts.activeTags : (opts?.activeTag ?? ''),
  );

  if (!parsed.ftsMatch && parsed.tags.length === 0 && parsed.exts.length === 0) {
    return [];
  }

  const wheres: string[] = [];
  const binds: unknown[] = [];

  let baseSql: string;
  let orderSql: string;

  if (parsed.ftsMatch) {
    baseSql = `
      SELECT f.path, f.name, f.parent, f.ext, f.mime, f.size, f.last_modified, f.is_dir,
             COALESCE((SELECT GROUP_CONCAT(t.tag, ' ') FROM tags t WHERE t.path = f.path), '') AS tag_str,
             COALESCE((SELECT d.description FROM descriptions d WHERE d.path = f.path), '') AS description
      FROM files_fts
      JOIN files f ON f.path = files_fts.path
    `;
    wheres.push('files_fts MATCH ?');
    binds.push(parsed.ftsMatch);
    orderSql = 'ORDER BY bm25(files_fts), f.is_dir DESC, f.name COLLATE NOCASE ASC';
  } else {
    baseSql = `
      SELECT f.path, f.name, f.parent, f.ext, f.mime, f.size, f.last_modified, f.is_dir,
             COALESCE((SELECT GROUP_CONCAT(t.tag, ' ') FROM tags t WHERE t.path = f.path), '') AS tag_str,
             COALESCE((SELECT d.description FROM descriptions d WHERE d.path = f.path), '') AS description
      FROM files f
    `;
    orderSql = 'ORDER BY f.is_dir DESC, f.name COLLATE NOCASE ASC';
  }

  for (const tag of parsed.tags) {
    wheres.push('EXISTS (SELECT 1 FROM tags tt WHERE tt.path = f.path AND tt.tag = ?)');
    binds.push(tag);
  }

  if (parsed.exts.length > 0) {
    const placeholders = parsed.exts.map(() => '?').join(', ');
    wheres.push(`f.ext IN (${placeholders})`);
    binds.push(...parsed.exts);
  }

  const sql = `${baseSql} ${wheres.length ? `WHERE ${wheres.join(' AND ')}` : ''} ${orderSql} LIMIT ?`;
  binds.push(limit);

  const rows = db.exec({
    sql,
    bind: binds,
    returnValue: 'resultRows',
    rowMode: 'object',
  }) as Array<{
    path: string;
    name: string;
    parent: string;
    ext: string;
    mime: string;
    size: number;
    last_modified: string;
    is_dir: number;
    tag_str: string;
    description: string;
  }>;

  return rows.map((r) => ({
    path: String(r.path),
    name: String(r.name),
    parent: String(r.parent),
    ext: String(r.ext),
    mime: String(r.mime),
    size: Number(r.size) || 0,
    lastModified: String(r.last_modified || ''),
    isDir: Boolean(r.is_dir),
    tags: String(r.tag_str || '')
      .split(/\s+/)
      .filter(Boolean)
      .sort(),
    description: String(r.description || ''),
  }));
}

export async function clearSearchIndex(keepAnnotations = false): Promise<IndexStats> {
  const db = await getDb();
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM files; DELETE FROM files_fts; DELETE FROM fts_map;');
    if (!keepAnnotations) {
      db.exec('DELETE FROM tags; DELETE FROM descriptions;');
    } else {
      const annPaths = db.exec({
        sql: 'SELECT DISTINCT path FROM tags UNION SELECT path FROM descriptions',
        returnValue: 'resultRows',
        rowMode: 'array',
      }) as unknown[][];
      for (const r of annPaths) {
        rebuildFtsRowSync(db, String(r[0]));
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  lastIndexedAt = 0;
  if (isBrowser() && !keepAnnotations) {
    await idbDeleteBytes();
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(DB_LS_KEY);
        localStorage.removeItem(META_KEY);
      } catch {
        // ignore
      }
    }
    return computeStatsSync(db, 0);
  }
  return persistDb(db);
}

/** Reset in-memory DB handle (used in unit tests). */
export async function __resetSearchIndexForTest(): Promise<void> {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
  }
  lastIndexedAt = 0;
}
