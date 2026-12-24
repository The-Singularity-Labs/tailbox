import { describe, expect, it } from 'vitest';
import { resolveViewerPlugin } from './registry.ts';
import type { FileMetadataDTO } from './types.ts';

function meta(name: string, mimeType = 'application/octet-stream'): FileMetadataDTO {
  return { path: `/t/m/s/${name}`, name, size: 1024, mimeType, etag: '', lastModified: '', writable: false };
}

describe('viewer plugin registry routing', () => {
  it('routes legacy videos, epub, and office formats to dedicated plugins', () => {
    expect(resolveViewerPlugin(meta('clip.wmv')).id).toBe('legacy-video');
    expect(resolveViewerPlugin(meta('old.flv')).id).toBe('legacy-video');
    expect(resolveViewerPlugin(meta('movie.mkv')).id).toBe('legacy-video');
    expect(resolveViewerPlugin(meta('movie.mp4', 'video/mp4')).id).toBe('media');
    expect(resolveViewerPlugin(meta('bridge.ts', 'text/typescript')).id).toBe('code');
    expect(resolveViewerPlugin(meta('capture.ts', 'video/mp2t')).id).toBe('legacy-video');
    expect(resolveViewerPlugin(meta('book.epub')).id).toBe('epub');
    expect(resolveViewerPlugin(meta('letter.docx')).id).toBe('docx');
    expect(resolveViewerPlugin(meta('budget.xlsx')).id).toBe('spreadsheet');
    expect(resolveViewerPlugin(meta('sheet.ods')).id).toBe('spreadsheet');
    expect(resolveViewerPlugin(meta('deck.pptx')).id).toBe('pptx');
    expect(resolveViewerPlugin(meta('report.html')).id).toBe('html');
    expect(resolveViewerPlugin(meta('page.htm', 'text/html')).id).toBe('html');
  });
});
