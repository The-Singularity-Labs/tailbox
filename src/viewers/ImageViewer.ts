import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';
import { formatCompactProgress } from './progress.ts';

const IMG_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const MAX_BLOB_FALLBACK = 25 * 1024 * 1024;

export const ImageViewerPlugin: FileViewerPlugin = {
  id: 'image',
  label: 'Image',
  priority: 85,
  executionMode: 'host',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return IMG_EXTS.has(ext) || meta.mimeType.startsWith('image/');
  },
  mount(container, { meta, bridge }) {
    let disposed = false;
    let triedFallback = false;
    let objectUrl = '';
    const abort = new AbortController();
    let scale = 1;
    let tx = 0;
    let ty = 0;
    let dragging = false;
    let startX = 0;
    let startY = 0;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const info = document.createElement('span');
    info.className = 'tac-mono';
    info.textContent = 'Loading image...';
    const zoomOut = document.createElement('button');
    zoomOut.className = 'tac-btn tac-btn-xs';
    zoomOut.textContent = '-';
    const zoomReset = document.createElement('button');
    zoomReset.className = 'tac-btn tac-btn-xs';
    zoomReset.textContent = 'Fit';
    const zoomIn = document.createElement('button');
    zoomIn.className = 'tac-btn tac-btn-xs';
    zoomIn.textContent = '+';
    bar.append(info, zoomOut, zoomReset, zoomIn);

    const stage = document.createElement('div');
    stage.className = 'tac-image-stage';
    const img = document.createElement('img');
    img.src = bridge.getStreamUrl();
    img.draggable = false;
    img.className = 'tac-image-el';

    const apply = () => {
      img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    };

    img.onload = () => {
      if (disposed) return;
      info.textContent = `${img.naturalWidth}×${img.naturalHeight}px · ${Math.round(scale * 100)}%`;
    };
    img.onerror = () => {
      if (disposed) return;
      if (!triedFallback) {
        triedFallback = true;
        info.textContent = 'Retrying image load...';
        const length = Math.min(meta.size > 0 ? meta.size : MAX_BLOB_FALLBACK, MAX_BLOB_FALLBACK);
        void bridge
          .readRange(0, length, {
            signal: abort.signal,
            onProgress: (p) => {
              if (!disposed) info.textContent = `Loading ${formatCompactProgress(p)}`;
            },
          })
          .then((bytes) => {
            if (disposed) return;
            const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
            const mime =
              meta.mimeType && meta.mimeType.startsWith('image/')
                ? meta.mimeType
                : ext === 'svg'
                  ? 'image/svg+xml'
                  : 'application/octet-stream';
            objectUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
            img.src = objectUrl;
          })
          .catch((err) => {
            if (disposed) return;
            info.textContent = `Could not render image: ${err instanceof Error ? err.message : String(err)}`;
          });
        return;
      }
      info.textContent = 'Could not render this image format in the browser. Use Download to open locally.';
    };
    zoomIn.onclick = () => {
      scale = Math.min(8, scale * 1.25);
      info.textContent = `${img.naturalWidth}×${img.naturalHeight}px · ${Math.round(scale * 100)}%`;
      apply();
    };
    zoomOut.onclick = () => {
      scale = Math.max(0.2, scale / 1.25);
      info.textContent = `${img.naturalWidth}×${img.naturalHeight}px · ${Math.round(scale * 100)}%`;
      apply();
    };
    zoomReset.onclick = () => {
      scale = 1;
      tx = 0;
      ty = 0;
      info.textContent = `${img.naturalWidth}×${img.naturalHeight}px · 100%`;
      apply();
    };
    stage.onmousedown = (e) => {
      dragging = true;
      startX = e.clientX - tx;
      startY = e.clientY - ty;
    };
    const onMove = (e: MouseEvent) => {
      if (!dragging) return;
      tx = e.clientX - startX;
      ty = e.clientY - startY;
      apply();
    };
    const onUp = () => {
      dragging = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);

    stage.append(img);
    root.append(bar, stage);
    container.replaceChildren(root);

    return () => {
      disposed = true;
      abort.abort();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  },
};
