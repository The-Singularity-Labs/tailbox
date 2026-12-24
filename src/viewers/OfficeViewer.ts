import DOMPurify from 'dompurify';
import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';
import { createWipeoutProgressLoader } from '../ui/WipeoutSvg.ts';
import { formatCompactProgress, type DownloadProgress } from './progress.ts';

const DOCX_EXTS = new Set(['docx']);
const SHEET_EXTS = new Set(['xlsx', 'xls', 'ods']);
const PPTX_EXTS = new Set(['pptx']);

export const DocxViewerPlugin: FileViewerPlugin = {
  id: 'docx',
  label: 'Word Document',
  priority: 84,
  executionMode: 'host',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return (
      DOCX_EXTS.has(ext) ||
      meta.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
  },
  mount(container, { meta, bridge }) {
    let disposed = false;
    let zoom = 1;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const label = document.createElement('span');
    label.className = 'tac-micro-label';
    label.textContent = 'Loading document...';
    const zOut = document.createElement('button');
    zOut.className = 'tac-btn tac-btn-xs';
    zOut.textContent = '-';
    const zReset = document.createElement('button');
    zReset.className = 'tac-btn tac-btn-xs';
    zReset.textContent = '100%';
    const zIn = document.createElement('button');
    zIn.className = 'tac-btn tac-btn-xs';
    zIn.textContent = '+';
    bar.append(label, zOut, zReset, zIn);

    const wrap = document.createElement('div');
    wrap.className = 'tac-office-wrap';
    const loader = createWipeoutProgressLoader('LOADING DOCUMENT', meta.name);
    const host = document.createElement('div');
    host.className = 'tac-docx-host';
    host.setAttribute('data-testid', 'docx-host');
    wrap.append(loader.el, host);

    root.append(bar, wrap);
    container.replaceChildren(root);

    const abort = new AbortController();

    const applyZoom = () => {
      host.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
      host.style.transformOrigin = 'top center';
      zReset.textContent = `${Math.round(zoom * 100)}%`;
    };
    zOut.onclick = () => {
      zoom = Math.max(0.5, Number((zoom - 0.1).toFixed(1)));
      applyZoom();
    };
    zIn.onclick = () => {
      zoom = Math.min(2.0, Number((zoom + 0.1).toFixed(1)));
      applyZoom();
    };
    zReset.onclick = () => {
      zoom = 1;
      applyZoom();
    };

    void (async () => {
      try {
        const onProgress = (p: DownloadProgress) => {
          if (disposed) return;
          loader.setProgress(p);
          label.textContent = `Loading ${formatCompactProgress(p)}`;
        };
        const [{ renderAsync }, bytes] = await Promise.all([
          import('docx-preview'),
          bridge.readRange(0, meta.size > 0 ? meta.size : 40 * 1024 * 1024, {
            signal: abort.signal,
            onProgress,
          }),
        ]);
        if (disposed) return;
        loader.el.remove();
        await renderAsync(new Uint8Array(bytes).buffer, host, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
        });
        if (!disposed) label.textContent = 'Word Document';
      } catch (err) {
        if (!disposed) {
          label.textContent = `Could not render document: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    })();

    return () => {
      disposed = true;
      abort.abort();
    };
  },
};

export const SpreadsheetViewerPlugin: FileViewerPlugin = {
  id: 'spreadsheet',
  label: 'Spreadsheet',
  priority: 84,
  executionMode: 'host',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return (
      SHEET_EXTS.has(ext) ||
      meta.mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      meta.mimeType === 'application/vnd.ms-excel' ||
      meta.mimeType === 'application/vnd.oasis.opendocument.spreadsheet'
    );
  },
  mount(container, { meta, bridge }) {
    let disposed = false;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'tac-sheet-tabs';
    tabsWrap.setAttribute('data-testid', 'sheet-tabs');
    const info = document.createElement('span');
    info.className = 'tac-micro-label';
    info.textContent = 'Loading spreadsheet...';
    bar.append(tabsWrap, info);

    const wrap = document.createElement('div');
    wrap.className = 'tac-office-wrap tac-sheet-wrap';
    wrap.setAttribute('data-testid', 'sheet-host');
    const loader = createWipeoutProgressLoader('LOADING SPREADSHEET', meta.name);
    wrap.append(loader.el);

    root.append(bar, wrap);
    container.replaceChildren(root);

    const abort = new AbortController();

    void (async () => {
      try {
        const onProgress = (p: DownloadProgress) => {
          if (disposed) return;
          loader.setProgress(p);
          info.textContent = `Loading ${formatCompactProgress(p)}`;
        };
        const [XLSX, bytes] = await Promise.all([
          import('xlsx'),
          bridge.readRange(0, meta.size > 0 ? meta.size : 40 * 1024 * 1024, {
            signal: abort.signal,
            onProgress,
          }),
        ]);
        if (disposed) return;
        loader.el.remove();

        const wb = XLSX.read(new Uint8Array(bytes), { type: 'array' });
        const names = wb.SheetNames || [];
        if (names.length === 0) {
          info.textContent = 'Empty workbook';
          return;
        }

        const renderSheet = (sheetName: string) => {
          const ws = wb.Sheets[sheetName];
          const rangeRef = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null;
          const rows = rangeRef ? rangeRef.e.r - rangeRef.s.r + 1 : 0;
          const rawHtml = XLSX.utils.sheet_to_html(ws, { editable: false });
          wrap.innerHTML = DOMPurify.sanitize(rawHtml);
          const tbl = wrap.querySelector('table');
          if (tbl) tbl.className = 'tac-sheet-table';
          info.textContent = `${rows} row${rows === 1 ? '' : 's'}`;
          tabsWrap.querySelectorAll('button').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.sheet === sheetName);
          });
        };

        tabsWrap.replaceChildren();
        for (const name of names) {
          const btn = document.createElement('button');
          btn.className = 'tac-btn tac-btn-xs tac-sheet-tab';
          btn.dataset.sheet = name;
          btn.textContent = name;
          btn.onclick = () => renderSheet(name);
          tabsWrap.append(btn);
        }
        renderSheet(names[0]);
      } catch (err) {
        if (!disposed) {
          info.textContent = `Could not render spreadsheet: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    })();

    return () => {
      disposed = true;
      abort.abort();
    };
  },
};

export const PptxViewerPlugin: FileViewerPlugin = {
  id: 'pptx',
  label: 'PowerPoint',
  priority: 84,
  executionMode: 'host',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return (
      PPTX_EXTS.has(ext) ||
      meta.mimeType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
  },
  mount(container, { meta, bridge }) {
    let disposed = false;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const label = document.createElement('span');
    label.className = 'tac-micro-label';
    label.textContent = 'Loading presentation...';
    bar.append(label);

    const wrap = document.createElement('div');
    wrap.className = 'tac-office-wrap tac-pptx-wrap';
    const loader = createWipeoutProgressLoader('LOADING PRESENTATION', meta.name);
    const host = document.createElement('div');
    host.className = 'tac-pptx-host';
    host.setAttribute('data-testid', 'pptx-host');
    wrap.append(loader.el, host);

    root.append(bar, wrap);
    container.replaceChildren(root);

    const abort = new AbortController();

    void (async () => {
      try {
        const onProgress = (p: DownloadProgress) => {
          if (disposed) return;
          loader.setProgress(p);
          label.textContent = `Loading ${formatCompactProgress(p)}`;
        };
        const [{ init }, bytes] = await Promise.all([
          import('pptx-preview'),
          bridge.readRange(0, meta.size > 0 ? meta.size : 40 * 1024 * 1024, {
            signal: abort.signal,
            onProgress,
          }),
        ]);
        if (disposed) return;
        loader.el.remove();

        const w = Math.max(320, Math.min(960, wrap.clientWidth - 24 || 800));
        const h = Math.round((w * 9) / 16);
        const previewer = init(host, { width: w, height: h });
        await previewer.preview(new Uint8Array(bytes).buffer);
        if (!disposed) label.textContent = 'Presentation';
      } catch (err) {
        if (!disposed) {
          label.textContent = `Could not render slides: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    })();

    return () => {
      disposed = true;
      abort.abort();
    };
  },
};
