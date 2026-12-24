export interface TaildriveEntry {
  path: string;
  name: string;
  isDirectory: boolean;
  size: number;
  lastModified: string;
  etag: string;
  contentType: string;
  /** Depth level: 0=root, 1=tailnet, 2=machine, 3=share, 4+=item */
  depth: number;
  access?: 'ro' | 'rw' | 'unknown';
}

export interface DownloadProgress {
  loadedBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  percent: number | null;
  etaSeconds: number | null;
}

export interface ReadRangeOptions {
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}

export interface UploadOptions {
  contentType?: string;
  ifMatch?: string;
  ifNoneMatch?: string;
  signal?: AbortSignal;
  onProgress?: (progress: { bytesSent: number; totalBytes: number; bytesPerSec: number }) => void;
}

export interface RawHttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface TaildriveTransport {
  listDirectory(path: string, signal?: AbortSignal): Promise<TaildriveEntry[]>;
  stat(path: string, signal?: AbortSignal): Promise<TaildriveEntry>;
  readRange(
    path: string,
    offset: number,
    length: number,
    signalOrOpts?: AbortSignal | ReadRangeOptions,
  ): Promise<Uint8Array>;
  uploadStream(
    path: string,
    stream: ReadableStream<Uint8Array>,
    totalBytes: number,
    opts?: UploadOptions,
  ): Promise<{ etag: string; status: number }>;
  mkdir(path: string, signal?: AbortSignal): Promise<void>;
  move(srcPath: string, dstPath: string, overwrite?: boolean, signal?: AbortSignal): Promise<void>;
  copy(srcPath: string, dstPath: string, overwrite?: boolean, signal?: AbortSignal): Promise<void>;
  remove(path: string, signal?: AbortSignal): Promise<void>;
  getStreamUrl(path: string, opts?: { download?: boolean }): string;
}

export class TaildriveHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly path: string;

  constructor(status: number, path: string, message?: string) {
    super(message ?? defaultErrorMessage(status, path));
    this.name = 'TaildriveHttpError';
    this.status = status;
    this.code = status === 403 ? 'ACL_DENIED' : status === 405 ? 'READ_ONLY' : status === 412 ? 'CONFLICT' : `HTTP_${status}`;
    this.path = path;
  }
}

function defaultErrorMessage(status: number, path: string): string {
  switch (status) {
    case 403:
      return `Access denied (403) on ${path}. Verify tailscale.com/cap/drive ACL grants (ro/rw).`;
    case 404:
      return `Not found (404): ${path}`;
    case 405:
      return `Method not allowed (405) on ${path}. This share or virtual level is read-only.`;
    case 412:
      return `Precondition failed (412) on ${path}. Remote file changed or already exists.`;
    default:
      return `Taildrive HTTP ${status} on ${path}`;
  }
}
