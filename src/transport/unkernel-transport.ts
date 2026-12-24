import {
  buildStreamUrl,
  decodeHrefPath,
  encodeTaildriveHref,
  normalizePath,
  parsePropfindXml,
  pathDepth,
} from './webdav.ts';
import {
  TaildriveHttpError,
  type DownloadProgress,
  type RawHttpResponse,
  type ReadRangeOptions,
  type TaildriveEntry,
  type TaildriveTransport,
  type UploadOptions,
} from './types.ts';
import { createProgressTracker, type ProgressTracker } from '../viewers/progress.ts';

const textDecoder = new TextDecoder();

export class UnkernelVsockTransport implements TaildriveTransport {
  private worker: Worker;
  private sessionToken: string;
  private pending = new Map<
    string,
    {
      resolve: (r: RawHttpResponse) => void;
      reject: (e: Error) => void;
      onProgress?: (p: DownloadProgress) => void;
      expectedBytes?: number;
      tracker?: ProgressTracker;
    }
  >();
  private swPorts = new Map<string, MessagePort>();
  private seq = 1;

  constructor(worker: Worker, sessionToken: string) {
    this.worker = worker;
    this.sessionToken = sessionToken;
    this.worker.addEventListener('message', this.handleWorkerMessage);
  }

  private handleWorkerMessage = (ev: MessageEvent): void => {
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'RPC_PROGRESS') {
      const w = this.pending.get(m.reqId);
      if (w?.onProgress) {
        if (!w.tracker) {
          w.tracker = createProgressTracker(m.totalBytes || w.expectedBytes || 0);
        }
        w.onProgress(w.tracker.update(m.loadedBytes || 0, m.totalBytes || w.expectedBytes || 0));
      }
    } else if (m.type === 'RPC_RESULT') {
      const w = this.pending.get(m.reqId);
      if (w) {
        this.pending.delete(m.reqId);
        const body = new Uint8Array(m.body);
        if (w.onProgress) {
          if (!w.tracker) {
            w.tracker = createProgressTracker(w.expectedBytes || body.byteLength);
          }
          w.onProgress(w.tracker.update(body.byteLength, body.byteLength));
        }
        w.resolve({
          status: m.status,
          statusText: m.statusText,
          headers: m.headers ?? {},
          body,
        });
      }
    } else if (m.type === 'RPC_ERROR') {
      const w = this.pending.get(m.reqId);
      if (w) {
        this.pending.delete(m.reqId);
        w.reject(new TaildriveHttpError(m.status ?? 502, '', m.message));
      }
    } else if (m.type === 'SW_STREAM_HEAD') {
      this.swPorts.get(m.streamKey)?.postMessage({
        type: 'HEAD',
        status: m.status,
        statusText: m.statusText,
        headers: m.headers,
      });
    } else if (m.type === 'SW_STREAM_CHUNK') {
      const port = this.swPorts.get(m.streamKey);
      if (port && m.chunk) {
        port.postMessage({ type: 'CHUNK', chunk: m.chunk }, [m.chunk]);
      }
    } else if (m.type === 'SW_STREAM_END') {
      const port = this.swPorts.get(m.streamKey);
      if (port) {
        this.swPorts.delete(m.streamKey);
        port.postMessage({ type: 'END' });
        port.close();
      }
    } else if (m.type === 'SW_STREAM_ERROR') {
      const port = this.swPorts.get(m.streamKey);
      if (port) {
        this.swPorts.delete(m.streamKey);
        port.postMessage({ type: 'ERROR', status: m.status, message: m.message });
        port.close();
      }
    }
  };

  attachServiceWorkerStream(method: string, rawPath: string, headers: Record<string, string>, port: MessagePort): void {
    const streamKey = `sw-${this.seq++}`;
    this.swPorts.set(streamKey, port);
    port.onmessage = (ev) => {
      if (ev.data?.type === 'CANCEL') {
        this.swPorts.delete(streamKey);
        this.worker.postMessage({ type: 'SW_STREAM_CANCEL', streamKey });
        port.close();
      }
    };
    this.worker.postMessage({
      type: 'SW_STREAM_OPEN',
      streamKey,
      method,
      path: encodeTaildriveHref(decodeHrefPath(rawPath)),
      headers,
    });
  }

  async rawRequest(
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: Uint8Array,
    signal?: AbortSignal,
    onProgress?: (p: DownloadProgress) => void,
    expectedBytes?: number,
  ): Promise<RawHttpResponse> {
    const isIdempotent = ['GET', 'HEAD', 'PROPFIND', 'OPTIONS'].includes(method.toUpperCase());
    const maxAttempts = isIdempotent ? 2 : 1;
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await this.rawRequestOnce(method, path, headers, body, signal, onProgress, expectedBytes);
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const retryable = /timeout awaiting response headers|EOF|connection reset|VSOCK_CLOSED/i.test(msg);
        if (!isIdempotent || attempt + 1 >= maxAttempts || !retryable || signal?.aborted) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
    }
    throw lastErr;
  }

  private rawRequestOnce(
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: Uint8Array,
    signal?: AbortSignal,
    onProgress?: (p: DownloadProgress) => void,
    expectedBytes?: number,
  ): Promise<RawHttpResponse> {
    const reqId = `rpc-${this.seq++}`;
    const encPath = encodeTaildriveHref(path);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.pending.delete(reqId);
        this.worker.postMessage({ type: 'RPC_CANCEL', reqId });
        reject(new DOMException('Request aborted', 'AbortError'));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(reqId, {
        onProgress,
        expectedBytes,
        resolve: (r) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(r);
        },
        reject: (e) => {
          signal?.removeEventListener('abort', onAbort);
          reject(e);
        },
      });
      const copy = body ? body.slice() : null;
      this.worker.postMessage(
        {
          type: 'RPC_REQUEST',
          reqId,
          method,
          path: encPath,
          headers,
          body: copy?.buffer ?? null,
          reportProgress: Boolean(onProgress),
        },
        copy ? [copy.buffer] : [],
      );
    });
  }

  async listDirectory(p: string, signal?: AbortSignal): Promise<TaildriveEntry[]> {
    const norm = normalizePath(p);
    const dir = norm.endsWith('/') ? norm : norm + '/';
    const res = await this.rawRequest('PROPFIND', dir, { Depth: '1' }, undefined, signal);
    if (res.status !== 207 && res.status !== 200) {
      throw new TaildriveHttpError(res.status, dir);
    }
    return parsePropfindXml(textDecoder.decode(res.body), dir);
  }

  async stat(p: string, signal?: AbortSignal): Promise<TaildriveEntry> {
    const norm = normalizePath(p);
    const res = await this.rawRequest('PROPFIND', norm, { Depth: '0' }, undefined, signal);
    if (res.status === 207 || res.status === 200) {
      const entries = parsePropfindXml(textDecoder.decode(res.body), '/__stat_sentinel__/');
      if (entries.length > 0) {
        return entries[0];
      }
    }
    // Taildrive can return 404/405 or empty XML on PROPFIND Depth: 0 for individual files; fall back to HEAD.
    const headRes = await this.rawRequest('HEAD', norm, {}, undefined, signal);
    if (headRes.status >= 200 && headRes.status < 300) {
      const headers = headRes.headers ?? {};
      const segs = norm.split('/').filter(Boolean);
      const isDir = norm.endsWith('/');
      return {
        path: norm,
        name: segs[segs.length - 1] || '/',
        isDirectory: isDir,
        size: isDir ? 0 : Number.parseInt(headers['content-length'] || '0', 10) || 0,
        lastModified: headers['last-modified'] || '',
        etag: headers['etag'] || '',
        contentType: headers['content-type'] || (isDir ? 'inode/directory' : 'application/octet-stream'),
        depth: pathDepth(norm),
        access: 'unknown',
      };
    }
    throw new TaildriveHttpError(headRes.status || res.status || 404, norm);
  }

  async readRange(
    p: string,
    offset: number,
    length: number,
    signalOrOpts?: AbortSignal | ReadRangeOptions,
  ): Promise<Uint8Array> {
    const signal = signalOrOpts instanceof AbortSignal ? signalOrOpts : signalOrOpts?.signal;
    const onProgress = signalOrOpts instanceof AbortSignal ? undefined : signalOrOpts?.onProgress;
    const end = Math.max(offset, offset + length - 1);
    const res = await this.rawRequest(
      'GET',
      p,
      { Range: `bytes=${offset}-${end}` },
      undefined,
      signal,
      onProgress,
      length > 0 ? length : undefined,
    );
    if (res.status !== 206 && res.status !== 200) {
      throw new TaildriveHttpError(res.status, p);
    }
    return res.body;
  }

  uploadStream(
    p: string,
    stream: ReadableStream<Uint8Array>,
    totalBytes: number,
    opts?: UploadOptions,
  ): Promise<{ etag: string; status: number }> {
    const reqId = `up-${this.seq++}`;
    const channel = new MessageChannel();
    const headers: Record<string, string> = {
      'Content-Length': String(totalBytes),
      'Content-Type': opts?.contentType ?? 'application/octet-stream',
    };
    if (opts?.ifMatch) headers['If-Match'] = opts.ifMatch;
    if (opts?.ifNoneMatch) headers['If-None-Match'] = opts.ifNoneMatch;

    return new Promise((resolve, reject) => {
      let aborted = false;
      const onAbort = () => {
        aborted = true;
        channel.port1.postMessage({ type: 'CANCEL' });
        channel.port1.close();
        reject(new DOMException('Upload cancelled', 'AbortError'));
      };
      opts?.signal?.addEventListener('abort', onAbort, { once: true });

      channel.port1.onmessage = (ev) => {
        const m = ev.data;
        if (!m) return;
        if (m.type === 'PROGRESS') {
          opts?.onProgress?.({ bytesSent: m.bytesSent, totalBytes: m.totalBytes, bytesPerSec: m.bytesPerSec });
        } else if (m.type === 'DONE') {
          opts?.signal?.removeEventListener('abort', onAbort);
          if (m.status >= 200 && m.status < 300) {
            resolve({ etag: m.etag || '', status: m.status });
          } else {
            reject(new TaildriveHttpError(m.status, p));
          }
          channel.port1.close();
        } else if (m.type === 'ERROR') {
          opts?.signal?.removeEventListener('abort', onAbort);
          reject(new TaildriveHttpError(m.status ?? 502, p, m.message));
          channel.port1.close();
        }
      };

      this.worker.postMessage(
        {
          type: 'UPLOAD_START',
          reqId,
          path: encodeTaildriveHref(p),
          headers,
          totalBytes,
          port: channel.port2,
        },
        [channel.port2],
      );

      void (async () => {
        const reader = stream.getReader();
        try {
          let sentAny = false;
          while (!aborted) {
            const { value, done } = await reader.read();
            if (done) {
              if (!sentAny) {
                channel.port1.postMessage({ type: 'CHUNK', chunk: new ArrayBuffer(0), end: true });
              } else {
                channel.port1.postMessage({ type: 'CHUNK', chunk: new ArrayBuffer(0), end: true });
              }
              break;
            }
            sentAny = true;
            const copy = value.slice();
            channel.port1.postMessage({ type: 'CHUNK', chunk: copy.buffer, end: false }, [copy.buffer]);
          }
        } catch (err) {
          if (!aborted) {
            channel.port1.postMessage({ type: 'CANCEL' });
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        }
      })();
    });
  }

  async mkdir(p: string, signal?: AbortSignal): Promise<void> {
    const dir = p.endsWith('/') ? p : p + '/';
    const res = await this.rawRequest('MKCOL', dir, {}, undefined, signal);
    if (res.status < 200 || res.status >= 300) {
      throw new TaildriveHttpError(res.status, dir);
    }
  }

  async move(srcPath: string, dstPath: string, overwrite = true, signal?: AbortSignal): Promise<void> {
    const res = await this.rawRequest(
      'MOVE',
      srcPath,
      { Destination: encodeTaildriveHref(dstPath), Overwrite: overwrite ? 'T' : 'F' },
      undefined,
      signal,
    );
    if (res.status < 200 || res.status >= 300) {
      throw new TaildriveHttpError(res.status, srcPath);
    }
  }

  async copy(srcPath: string, dstPath: string, overwrite = true, signal?: AbortSignal): Promise<void> {
    const res = await this.rawRequest(
      'COPY',
      srcPath,
      { Destination: encodeTaildriveHref(dstPath), Overwrite: overwrite ? 'T' : 'F' },
      undefined,
      signal,
    );
    if (res.status < 200 || res.status >= 300) {
      throw new TaildriveHttpError(res.status, srcPath);
    }
  }

  async remove(p: string, signal?: AbortSignal): Promise<void> {
    const res = await this.rawRequest('DELETE', p, {}, undefined, signal);
    if (res.status < 200 || res.status >= 300) {
      throw new TaildriveHttpError(res.status, p);
    }
  }

  getStreamUrl(p: string, opts?: { download?: boolean }): string {
    return buildStreamUrl(p, this.sessionToken, opts);
  }

  dispose(): void {
    this.worker.removeEventListener('message', this.handleWorkerMessage);
    for (const [, port] of this.swPorts) port.close();
    this.swPorts.clear();
  }
}
