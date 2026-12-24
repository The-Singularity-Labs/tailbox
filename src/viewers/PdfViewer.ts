import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';
import { createWipeoutProgressLoader } from '../ui/WipeoutSvg.ts';
import { formatCompactProgress } from './progress.ts';

const MAX_PDF_BYTES = 80 * 1024 * 1024;

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;

async function getPdfJs(): Promise<typeof import('pdfjs-dist')> {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]).then(([pdfjs, workerMod]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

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
    let zoom = 1;
    let pdfDoc: { numPages: number; getPage: (n: number) => Promise<any> } | null = null;
    let activeTask: { destroy: () => Promise<void> } | null = null;
    let renderGeneration = 0;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';

    const label = document.createElement('span');
    label.className = 'tac-micro-label';
    label.textContent = 'PDF // LOADING';

    const zoomOutBtn = document.createElement('button');
    zoomOutBtn.className = 'tac-btn tac-btn-xs';
    zoomOutBtn.textContent = '−';
    zoomOutBtn.title = 'Zoom out';

    const zoomResetBtn = document.createElement('button');
    zoomResetBtn.className = 'tac-btn tac-btn-xs';
    zoomResetBtn.textContent = '100%';
    zoomResetBtn.title = 'Fit width';

    const zoomInBtn = document.createElement('button');
    zoomInBtn.className = 'tac-btn tac-btn-xs';
    zoomInBtn.textContent = '+';
    zoomInBtn.title = 'Zoom in';

    const dlLink = document.createElement('a');
    dlLink.className = 'tac-btn tac-btn-xs';
    dlLink.href = bridge.getStreamUrl({ download: true });
    dlLink.target = '_blank';
    dlLink.rel = 'noreferrer';
    dlLink.textContent = 'Download';

    bar.append(label, zoomOutBtn, zoomResetBtn, zoomInBtn, dlLink);

    const abort = new AbortController();
    const loader = createWipeoutProgressLoader('LOADING PDF', meta.name);
    const scroller = document.createElement('div');
    scroller.className = 'tac-pdf-scroll';
    scroller.append(loader.el);

    root.append(bar, scroller);
    container.replaceChildren(root);

    const renderPages = async () => {
      if (!pdfDoc || disposed) return;
      const gen = ++renderGeneration;
      const numPages = pdfDoc.numPages;
      zoomResetBtn.textContent = `${Math.round(zoom * 100)}%`;
      label.textContent = `PDF // ${numPages} ${numPages === 1 ? 'PAGE' : 'PAGES'}`;

      const pageWrap = document.createElement('div');
      pageWrap.className = 'tac-pdf-pages';
      scroller.replaceChildren(pageWrap);

      const availWidth = Math.max(280, (scroller.clientWidth || window.innerWidth) - 28);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      for (let pageNum = 1; pageNum <= numPages; pageNum++) {
        if (disposed || gen !== renderGeneration) return;
        const page = await pdfDoc.getPage(pageNum);
        if (disposed || gen !== renderGeneration) return;

        const baseVp = page.getViewport({ scale: 1 });
        const fitScale = availWidth / baseVp.width;
        const cssScale = fitScale * zoom;
        const viewport = page.getViewport({ scale: cssScale * dpr });

        const card = document.createElement('div');
        card.className = 'tac-pdf-page-card';

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        canvas.style.width = `${Math.floor(baseVp.width * cssScale)}px`;
        canvas.style.height = `${Math.floor(baseVp.height * cssScale)}px`;
        canvas.className = 'tac-pdf-canvas';

        const pageTag = document.createElement('div');
        pageTag.className = 'tac-pdf-page-num tac-mono';
        pageTag.textContent = `${pageNum} / ${numPages}`;

        card.append(canvas, pageTag);
        pageWrap.append(card);

        const ctx = canvas.getContext('2d');
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport }).promise;
        }
      }
    };

    zoomOutBtn.onclick = () => {
      zoom = Math.max(0.5, Number((zoom - 0.25).toFixed(2)));
      void renderPages();
    };
    zoomResetBtn.onclick = () => {
      zoom = 1;
      void renderPages();
    };
    zoomInBtn.onclick = () => {
      zoom = Math.min(3, Number((zoom + 0.25).toFixed(2)));
      void renderPages();
    };

    const length = meta.size > 0 ? Math.min(meta.size, MAX_PDF_BYTES) : MAX_PDF_BYTES;
    const onProgress = (p: import('../transport/types.ts').DownloadProgress) => {
      if (disposed) return;
      loader.setProgress(p);
      label.textContent = `PDF // ${formatCompactProgress(p)}`;
    };
    void Promise.all([getPdfJs(), bridge.readRange(0, length, { signal: abort.signal, onProgress })])
      .then(async ([pdfjs, bytes]) => {
        if (disposed) return;
        loader.setPhase('DECODING PDF', 'Rendering pages...');
        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes) });
        activeTask = loadingTask;
        const doc = await loadingTask.promise;
        if (disposed) {
          await loadingTask.destroy();
          return;
        }
        pdfDoc = doc;
        await renderPages();
      })
      .catch((err) => {
        if (disposed) return;
        label.textContent = 'PDF // ERROR';
        const box = document.createElement('div');
        box.className = 'tac-compat-box';
        box.style.margin = '24px auto';
        box.textContent = `Could not render PDF inline: ${err instanceof Error ? err.message : String(err)}`;
        scroller.replaceChildren(box);
      });

    return () => {
      disposed = true;
      abort.abort();
      renderGeneration++;
      pdfDoc = null;
      if (activeTask) {
        void activeTask.destroy().catch(() => undefined);
        activeTask = null;
      }
      scroller.replaceChildren();
    };
  },
};
