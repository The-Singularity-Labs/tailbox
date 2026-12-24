import { ReadRangeOptions, TaildriveEntry, TaildriveHttpError, TaildriveTransport, UploadOptions } from './types.ts';

export function normalizePath(p: string): string {
  if (!p || p === '/') return '/';
  const parts = p.split('/').filter(Boolean);
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') {
      resolved.pop();
      continue;
    }
    resolved.push(part);
  }
  return '/' + resolved.join('/') + (p.endsWith('/') && resolved.length > 0 ? '/' : '');
}

export function pathDepth(p: string): number {
  const norm = normalizePath(p);
  if (norm === '/') return 0;
  return norm.split('/').filter(Boolean).length;
}

export function encodeTaildriveHref(p: string): string {
  const norm = normalizePath(p);
  if (norm === '/') return '/';
  const trailing = norm.endsWith('/');
  const segs = norm.split('/').filter(Boolean).map((s) => encodeURIComponent(s));
  return '/' + segs.join('/') + (trailing ? '/' : '');
}

export function decodeHrefPath(href: string): string {
  let clean = href.trim();
  try {
    if (/^https?:\/\//i.test(clean)) {
      clean = new URL(clean).pathname;
    }
  } catch {
    // keep raw
  }
  const trailing = clean.endsWith('/');
  const segs = clean
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  if (segs.length === 0) return '/';
  return '/' + segs.join('/') + (trailing ? '/' : '');
}

function extractTagText(xml: string, localName: string): string {
  // Match optional namespace prefix (e.g., <D:displayname>, <displayname>, <d:displayname>)
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${localName}>`, 'i');
  const m = xml.match(re);
  if (!m) return '';
  return m[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function hasCollectionTag(xml: string): boolean {
  const re = /<(?:[A-Za-z0-9_-]+:)?collection(?:\s[^>]*)?(?:\/>|>\s*<\/(?:[A-Za-z0-9_-]+:)?collection>)/i;
  return re.test(xml);
}

/**
 * Zero-DOM WebDAV PROPFIND XML parser (works identically inside Web Workers and Node).
 */
export function parsePropfindXml(xmlText: string, requestPath: string): TaildriveEntry[] {
  const normReq = normalizePath(requestPath);
  const reqDir = normReq.endsWith('/') ? normReq : normReq + '/';
  const responses: TaildriveEntry[] = [];

  const respRe = /<(?:[A-Za-z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?response>/gi;
  let match: RegExpExecArray | null;
  while ((match = respRe.exec(xmlText)) !== null) {
    const block = match[1];
    const rawHref = extractTagText(block, 'href');
    if (!rawHref) continue;
    const entryPath = decodeHrefPath(rawHref);
    const isDir = hasCollectionTag(block) || entryPath.endsWith('/');
    const finalPath = isDir && !entryPath.endsWith('/') ? entryPath + '/' : entryPath;

    // Exclude the queried directory itself from children list
    if (finalPath === reqDir && reqDir !== '/') {
      continue;
    }
    if (finalPath === '/' && reqDir === '/') {
      continue;
    }

    const displayName = extractTagText(block, 'displayname');
    const segs = finalPath.split('/').filter(Boolean);
    const name = displayName || segs[segs.length - 1] || '/';
    const sizeRaw = extractTagText(block, 'getcontentlength');
    const size = sizeRaw ? Number.parseInt(sizeRaw, 10) || 0 : 0;
    const lastModified = extractTagText(block, 'getlastmodified');
    const etag = extractTagText(block, 'getetag');
    const contentType =
      extractTagText(block, 'getcontenttype') || (isDir ? 'inode/directory' : 'application/octet-stream');

    responses.push({
      path: finalPath,
      name,
      isDirectory: isDir,
      size: isDir ? 0 : size,
      lastModified,
      etag,
      contentType,
      depth: pathDepth(finalPath),
    });
  }

  responses.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  return responses;
}

export function buildStreamUrl(
  path: string,
  sessionToken: string,
  opts?: { download?: boolean },
  baseUrl?: string,
): string {
  const rawBase = baseUrl ?? ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL || '/');
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const encoded = encodeTaildriveHref(path);
  const params = new URLSearchParams();
  if (sessionToken) params.set('t', sessionToken);
  if (opts?.download) params.set('download', '1');
  const qs = params.toString();
  return `${base}__taildrive${encoded}${qs ? `?${qs}` : ''}`;
}

export class MockWebDavTransport implements TaildriveTransport {
  private files = new Map<string, { data: Uint8Array; contentType: string; etag: string; mtime: string }>();
  private dirs = new Set<string>([
    '/',
    '/taildrive.test/',
    '/taildrive.test/nas-01/',
    '/taildrive.test/nas-01/mediarw/',
    '/taildrive.test/nas-01/mediarw/archive/',
    '/taildrive.test/nas-01/docsro/',
  ]);
  private readOnlyPrefixes = ['/taildrive.test/nas-01/docsro/'];
  private blobUrls = new Map<string, string>();

  constructor() {
    const enc = new TextEncoder();
    const now = new Date().toUTCString();

    this.files.set('/taildrive.test/nas-01/docsro/README.md', {
      data: enc.encode(
        '# Taildrive Read-Only Share\n\nThis share enforces `access: "ro"` via `tailscale.com/cap/drive`.\n\n- Writes return **HTTP 403**\n- Reads stream over `AF_VSOCK:5000`\n',
      ),
      contentType: 'text/markdown',
      etag: '"ro-1"',
      mtime: now,
    });
    this.files.set('/taildrive.test/nas-01/docsro/telemetry.csv', {
      data: enc.encode(
        'timestamp,node,region,rtt_ms,bytes_tx\n2026-12-23T10:00:00Z,exit-home,ord,18.4,482910\n2026-12-23T10:00:05Z,nas-01,ord,22.1,1928374\n2026-12-23T10:00:10Z,td-inner,ord,19.7,847291\n',
      ),
      contentType: 'text/csv',
      etag: '"ro-csv-1"',
      mtime: now,
    });
    this.files.set('/taildrive.test/nas-01/docsro/policy.json', {
      data: enc.encode(
        JSON.stringify(
          {
            nodeAttrs: [{ target: ['tag:fileserver'], attr: ['drive:share'] }],
            grants: [
              {
                src: ['tag:inner'],
                dst: ['tag:fileserver'],
                app: {
                  'tailscale.com/cap/drive': [
                    { shares: ['mediarw'], access: 'rw' },
                    { shares: ['docsro'], access: 'ro' },
                  ],
                },
              },
            ],
          },
          null,
          2,
        ),
      ),
      contentType: 'application/json',
      etag: '"ro-json-1"',
      mtime: now,
    });
    this.files.set('/taildrive.test/nas-01/mediarw/notes.md', {
      data: enc.encode(
        '# Tactical Field Notes\n\nWritable share (`mediarw`) ready for uploads, edits, and streaming.\n\n```ts\nconst tunnel = "unkernel-double-hop";\nconsole.log(tunnel);\n```\n',
      ),
      contentType: 'text/markdown',
      etag: '"rw-1"',
      mtime: now,
    });
    this.files.set('/taildrive.test/nas-01/mediarw/bridge.ts', {
      data: enc.encode(
        'export interface FrameHeader {\n  streamId: number;\n  type: number;\n  flags: number;\n  length: number;\n}\n\nexport function formatBytes(n: number): string {\n  if (n < 1024) return `${n} B`;\n  return `${(n / 1024).toFixed(1)} KB`;\n}\n',
      ),
      contentType: 'text/typescript',
      etag: '"rw-ts-1"',
      mtime: now,
    });
    const png = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
      (c) => c.charCodeAt(0),
    );
    this.files.set('/taildrive.test/nas-01/mediarw/pixel.png', {
      data: png,
      contentType: 'image/png',
      etag: '"rw-png-1"',
      mtime: now,
    });
    this.files.set('/taildrive.test/nas-01/mediarw/cover.png', {
      data: png,
      contentType: 'image/png',
      etag: '"rw-png-2"',
      mtime: now,
    });
    const bin = new Uint8Array(4096);
    for (let i = 0; i < bin.length; i++) bin[i] = i & 0xff;
    this.files.set('/taildrive.test/nas-01/mediarw/sample-range.bin', {
      data: bin,
      contentType: 'application/octet-stream',
      etag: '"rw-bin-1"',
      mtime: now,
    });
    this.files.set('/taildrive.test/nas-01/mediarw/archive/old-log.txt', {
      data: enc.encode('[INFO] Archive directory initialized.\n[INFO] Double-hop path-b1-tun verified.\n'),
      contentType: 'text/plain',
      etag: '"rw-log-1"',
      mtime: now,
    });
    this.files.set('/taildrive.test/nas-01/mediarw/budget.xlsx', {
      data: new Uint8Array(0),
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      etag: '"rw-xlsx-1"',
      mtime: now,
    });
    this.files.set('/taildrive.test/nas-01/mediarw/story.epub', {
      data: new Uint8Array(0),
      contentType: 'application/epub+zip',
      etag: '"rw-epub-1"',
      mtime: now,
    });
  }

  private async ensureMockFixture(norm: string): Promise<Uint8Array> {
    const f = this.files.get(norm);
    if (!f) throw new TaildriveHttpError(404, norm);
    if (f.data.byteLength > 0) return f.data;
    if (norm.endsWith('/budget.xlsx')) {
      const XLSX = await import('xlsx');
      const wb = XLSX.utils.book_new();
      const ws1 = XLSX.utils.aoa_to_sheet([
        ['Category', 'Amount'],
        ['Groceries', 420],
        ['Internet', 65],
      ]);
      const ws2 = XLSX.utils.aoa_to_sheet([
        ['Item', 'Notes'],
        ['Router', 'Home exit node'],
      ]);
      XLSX.utils.book_append_sheet(wb, ws1, 'Summary');
      XLSX.utils.book_append_sheet(wb, ws2, 'Devices');
      const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
      f.data = new Uint8Array(out);
    } else if (norm.endsWith('/story.epub')) {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
      zip.file(
        'META-INF/container.xml',
        `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      );
      zip.file(
        'OEBPS/content.opf',
        `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:tailbox-demo</dc:identifier><dc:title>Family Almanac</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/><itemref idref="ch2"/></spine></package>`,
      );
      zip.file(
        'OEBPS/nav.xhtml',
        `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Chapter 1: Hello</a></li><li><a href="ch2.xhtml">Chapter 2: Next Page</a></li></ol></nav></body></html>`,
      );
      const para = 'Warm evening stories saved privately in your family Taildrive share. '.repeat(25);
      zip.file(
        'OEBPS/ch1.xhtml',
        `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter 1</title></head><body><h1>Chapter 1: Hello</h1><p>${para}</p><p>${para}</p></body></html>`,
      );
      zip.file(
        'OEBPS/ch2.xhtml',
        `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter 2</title></head><body><h1>Chapter 2: Next Page</h1><p>Welcome to the second chapter of the family almanac.</p></body></html>`,
      );
      f.data = await zip.generateAsync({ type: 'uint8array' });
    }
    return f.data;
  }

  private assertWritable(p: string): void {
    const norm = normalizePath(p);
    if (pathDepth(norm) <= 2 || this.readOnlyPrefixes.some((ro) => norm.startsWith(ro))) {
      throw new TaildriveHttpError(403, norm);
    }
  }

  async listDirectory(p: string): Promise<TaildriveEntry[]> {
    const norm = normalizePath(p);
    const dir = norm.endsWith('/') ? norm : norm + '/';
    if (!this.dirs.has(dir)) throw new TaildriveHttpError(404, dir);
    const depth = pathDepth(dir);
    const out: TaildriveEntry[] = [];
    for (const d of this.dirs) {
      if (d !== dir && d.startsWith(dir) && pathDepth(d) === depth + 1) {
        const segs = d.split('/').filter(Boolean);
        out.push({
          path: d,
          name: segs[segs.length - 1],
          isDirectory: true,
          size: 0,
          lastModified: new Date().toUTCString(),
          etag: '',
          contentType: 'inode/directory',
          depth: depth + 1,
          access: this.readOnlyPrefixes.some((ro) => d.startsWith(ro)) ? 'ro' : depth >= 2 ? 'rw' : 'unknown',
        });
      }
    }
    for (const [f, meta] of this.files) {
      if (f.startsWith(dir) && pathDepth(f) === depth + 1) {
        const segs = f.split('/').filter(Boolean);
        out.push({
          path: f,
          name: segs[segs.length - 1],
          isDirectory: false,
          size: meta.data.byteLength,
          lastModified: meta.mtime,
          etag: meta.etag,
          contentType: meta.contentType,
          depth: depth + 1,
        });
      }
    }
    return out;
  }

  async stat(p: string): Promise<TaildriveEntry> {
    const norm = normalizePath(p);
    const f = this.files.get(norm);
    if (f) {
      const segs = norm.split('/').filter(Boolean);
      return {
        path: norm,
        name: segs[segs.length - 1],
        isDirectory: false,
        size: f.data.byteLength,
        lastModified: f.mtime,
        etag: f.etag,
        contentType: f.contentType,
        depth: pathDepth(norm),
      };
    }
    const dir = norm.endsWith('/') ? norm : norm + '/';
    if (this.dirs.has(dir)) {
      const segs = dir.split('/').filter(Boolean);
      return {
        path: dir,
        name: segs[segs.length - 1] || '/',
        isDirectory: true,
        size: 0,
        lastModified: new Date().toUTCString(),
        etag: '',
        contentType: 'inode/directory',
        depth: pathDepth(dir),
      };
    }
    throw new TaildriveHttpError(404, norm);
  }

  async readRange(
    p: string,
    offset: number,
    length: number,
    signalOrOpts?: AbortSignal | ReadRangeOptions,
  ): Promise<Uint8Array> {
    const signal = signalOrOpts instanceof AbortSignal ? signalOrOpts : signalOrOpts?.signal;
    const onProgress = signalOrOpts instanceof AbortSignal ? undefined : signalOrOpts?.onProgress;
    if (signal?.aborted) {
      throw new DOMException('Request aborted', 'AbortError');
    }
    const norm = normalizePath(p);
    const data = await this.ensureMockFixture(norm);
    const slice = data.slice(offset, offset + length);
    if (onProgress) {
      onProgress({
        loadedBytes: slice.byteLength,
        totalBytes: slice.byteLength,
        bytesPerSec: Math.max(slice.byteLength * 10, 1024),
        percent: 100,
        etaSeconds: 0,
      });
    }
    return slice;
  }

  async uploadStream(
    p: string,
    stream: ReadableStream<Uint8Array>,
    totalBytes: number,
    opts?: UploadOptions,
  ): Promise<{ etag: string; status: number }> {
    const norm = normalizePath(p);
    this.assertWritable(norm);
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    const t0 = performance.now();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.byteLength;
      const elapsed = Math.max((performance.now() - t0) / 1000, 0.001);
      opts?.onProgress?.({ bytesSent: got, totalBytes, bytesPerSec: got / elapsed });
    }
    const merged = new Uint8Array(got);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.byteLength;
    }
    const etag = `"mock-${Date.now()}"`;
    this.files.set(norm, {
      data: merged,
      contentType: opts?.contentType ?? 'application/octet-stream',
      etag,
      mtime: new Date().toUTCString(),
    });
    return { etag, status: 201 };
  }

  async mkdir(p: string): Promise<void> {
    const norm = normalizePath(p.endsWith('/') ? p : p + '/');
    this.assertWritable(norm);
    this.dirs.add(norm);
  }

  async move(srcPath: string, dstPath: string): Promise<void> {
    const src = normalizePath(srcPath);
    const dst = normalizePath(dstPath);
    this.assertWritable(src);
    this.assertWritable(dst);
    const f = this.files.get(src);
    if (!f) throw new TaildriveHttpError(404, src);
    this.files.set(dst, f);
    this.files.delete(src);
  }

  async copy(srcPath: string, dstPath: string): Promise<void> {
    const src = normalizePath(srcPath);
    const dst = normalizePath(dstPath);
    this.assertWritable(dst);
    const f = this.files.get(src);
    if (!f) throw new TaildriveHttpError(404, src);
    this.files.set(dst, { ...f, data: f.data.slice() });
  }

  async remove(p: string): Promise<void> {
    const norm = normalizePath(p);
    this.assertWritable(norm);
    this.files.delete(norm);
    this.dirs.delete(norm.endsWith('/') ? norm : norm + '/');
  }

  getStreamUrl(p: string, opts?: { download?: boolean }): string {
    const norm = normalizePath(p);
    const f = this.files.get(norm);
    if (f && typeof URL !== 'undefined' && typeof Blob !== 'undefined' && !opts?.download) {
      const existing = this.blobUrls.get(norm);
      if (existing) return existing;
      const copy = new Uint8Array(f.data.byteLength);
      copy.set(f.data);
      const url = URL.createObjectURL(new Blob([copy], { type: f.contentType }));
      this.blobUrls.set(norm, url);
      return url;
    }
    return buildStreamUrl(p, 'mock', opts);
  }
}
