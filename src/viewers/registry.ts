import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';
import { MediaViewerPlugin } from './MediaViewer.ts';
import { LegacyVideoViewerPlugin } from './LegacyVideoViewer.ts';
import { EpubViewerPlugin } from './EpubViewer.ts';
import { DocxViewerPlugin, PptxViewerPlugin, SpreadsheetViewerPlugin } from './OfficeViewer.ts';
import { ImageViewerPlugin } from './ImageViewer.ts';
import { PdfViewerPlugin } from './PdfViewer.ts';
import { HtmlViewerPlugin } from './HtmlViewer.ts';
import { MarkdownViewerPlugin } from './MarkdownViewer.ts';
import { DataViewerPlugin } from './DataViewer.ts';
import { CodeViewerPlugin } from './CodeViewer.ts';
import { HexViewerPlugin } from './HexViewer.ts';

export const VIEWER_PLUGINS: readonly FileViewerPlugin[] = [
  MediaViewerPlugin,
  LegacyVideoViewerPlugin,
  EpubViewerPlugin,
  DocxViewerPlugin,
  SpreadsheetViewerPlugin,
  PptxViewerPlugin,
  ImageViewerPlugin,
  PdfViewerPlugin,
  HtmlViewerPlugin,
  MarkdownViewerPlugin,
  DataViewerPlugin,
  CodeViewerPlugin,
  HexViewerPlugin,
].sort((a, b) => b.priority - a.priority);

export function resolveViewerPlugin(meta: FileMetadataDTO): FileViewerPlugin {
  return VIEWER_PLUGINS.find((p) => p.canView(meta)) ?? HexViewerPlugin;
}

export function getViewerById(id: string): FileViewerPlugin {
  return VIEWER_PLUGINS.find((p) => p.id === id) ?? HexViewerPlugin;
}
