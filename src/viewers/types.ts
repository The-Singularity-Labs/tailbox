import type { ReadRangeOptions } from '../transport/types.ts';

export interface FileMetadataDTO {
  path: string;
  name: string;
  size: number;
  mimeType: string;
  etag: string;
  lastModified: string;
  writable: boolean;
}

export interface FileAccessBridge {
  stat(): Promise<FileMetadataDTO>;
  readRange(offset: number, length: number, opts?: ReadRangeOptions): Promise<Uint8Array>;
  readText(maxBytes?: number): Promise<{ text: string; truncated: boolean }>;
  getStreamUrl(opts?: { download?: boolean }): string;
}

export interface FileViewerPlugin {
  readonly id: string;
  readonly label: string;
  readonly priority: number;
  readonly executionMode: 'host' | 'sandbox-ready';
  canView(meta: FileMetadataDTO): boolean;
  /** Mounts the viewer cleanly into the provided container element using only serializable DTO + bridge */
  mount(
    container: HTMLElement,
    props: {
      meta: FileMetadataDTO;
      bridge: FileAccessBridge;
      onTelemetry?: (event: { kind: string; detail: string }) => void;
    },
  ): () => void;
}
