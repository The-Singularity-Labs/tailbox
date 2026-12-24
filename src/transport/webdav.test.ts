import { describe, expect, it } from 'vitest';
import { buildStreamUrl, decodeHrefPath, encodeTaildriveHref, normalizePath, parsePropfindXml } from './webdav.ts';

describe('Taildrive WebDAV XML parser and paths', () => {
  it('normalizes and encodes paths safely', () => {
    expect(normalizePath('/tailnet/nas/media/sub dir/file name.mp4')).toBe('/tailnet/nas/media/sub dir/file name.mp4');
    expect(encodeTaildriveHref('/tailnet/nas/media/sub dir/file name.mp4')).toBe('/tailnet/nas/media/sub%20dir/file%20name.mp4');
    expect(normalizePath('/tailnet/nas/../other/')).toBe('/tailnet/other/');
    expect(encodeTaildriveHref(decodeHrefPath('/tailnet/MacBook%20Pro/share/My%20File%20(1).pdf'))).toBe(
      '/tailnet/MacBook%20Pro/share/My%20File%20(1).pdf',
    );
    expect(buildStreamUrl('/t/m/s/a b.mp4', 'tok1', undefined, '/')).toBe('/__taildrive/t/m/s/a%20b.mp4?t=tok1');
    expect(buildStreamUrl('/t/m/s/a b.mp4', 'tok1', { download: true }, '/tailbox/')).toBe(
      '/tailbox/__taildrive/t/m/s/a%20b.mp4?t=tok1&download=1',
    );
  });

  it('parses PROPFIND 207 responses without DOMParser', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/taildrive.test/nas-01/mediarw/</D:href>
          <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>/taildrive.test/nas-01/mediarw/clip%201.mp4</D:href>
          <D:propstat><D:prop>
            <D:displayname>clip 1.mp4</D:displayname>
            <D:getcontentlength>1048576</D:getcontentlength>
            <D:getcontenttype>video/mp4</D:getcontenttype>
            <D:getetag>"abc-123"</D:getetag>
            <D:getlastmodified>Wed, 23 Dec 2026 10:00:00 GMT</D:getlastmodified>
          </D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>/taildrive.test/nas-01/mediarw/archive/</D:href>
          <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
        </D:response>
      </D:multistatus>`;

    const entries = parsePropfindXml(xml, '/taildrive.test/nas-01/mediarw/');
    expect(entries).toHaveLength(2);
    // Directories sorted first
    expect(entries[0].name).toBe('archive');
    expect(entries[0].isDirectory).toBe(true);
    expect(entries[1].name).toBe('clip 1.mp4');
    expect(entries[1].size).toBe(1048576);
    expect(entries[1].contentType).toBe('video/mp4');
    expect(entries[1].etag).toBe('"abc-123"');
  });
});
