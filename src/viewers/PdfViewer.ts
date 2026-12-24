import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';

const MAX_BLOB_PDF = 30 * 1024 * 1024;

export const PdfViewerPlugin: FileViewerPlugin = {
  id: 'pdf',
  label: 'PDF',
  priority: 85,
  executionMode: 'host',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return ext === 'pdf' || meta.mimeType === 'application/pdf';
  },
  mount(container, { meta, bridge }) {
    let disposed = false;
    let objectUrl = '';
    const streamUrl = bridge.getStreamUrl();

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const label = document.createElement('span');
    label.className = 'tac-micro-label';
    label.textContent = 'PDF Preview';
    const blobBtn = document.createElement('button');
    blobBtn.className = 'tac-btn tac-btn-xs';
    blobBtn.textContent = 'Reload as Blob';
    const openLink = document.createElement('a');
    openLink.className = 'tac-btn tac-btn-xs';
    openLink.href = streamUrl;
    openLink.target = '_blank';
    openLink.rel = 'noreferrer';
    openLink.textContent = 'Open in New Tab';
    bar.append(label, blobBtn, openLink);

    const frame = document.createElement('iframe');
    frame.src = streamUrl;
    frame.className = 'tac-pdf-frame';
    frame.title = 'PDF Document Preview';

    const loadAsBlob = () => {
      if (disposed) return;
      label.textContent = 'Loading PDF...';
      blobBtn.disabled = true;
      const length = Math.min(meta.size > 0 ? meta.size : MAX_BLOB_PDF, MAX_BLOB_PDF);
      void bridge
        .readRange(0, length)
        .then((bytes) => {
          if (disposed) return;
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          objectUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }));
          frame.src = objectUrl;
          openLink.href = objectUrl;
          label.textContent = 'PDF Preview (Blob)';
        })
        .catch((err) => {
          if (disposed) return;
          label.textContent = `PDF error: ${err instanceof Error ? err.message : String(err)}`;
        })
        .finally(() => {
          blobBtn.disabled = false;
        });
    };

    blobBtn.onclick = loadAsBlob;
    frame.onerror = () => {
      if (!objectUrl) loadAsBlob();
    };

    root.append(bar, frame);
    container.replaceChildren(root);
    return () => {
      disposed = true;
      frame.src = 'about:blank';
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  },
};
