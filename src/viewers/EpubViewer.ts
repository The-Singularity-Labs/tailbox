import { loadReadingProgress, saveReadingProgress } from '../storage/vault.ts';
import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';

function formatMb(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(msg)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export const EpubViewerPlugin: FileViewerPlugin = {
  id: 'epub',
  label: 'eBook (EPUB)',
  priority: 86,
  executionMode: 'host',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return ext === 'epub' || meta.mimeType === 'application/epub+zip';
  },
  mount(container, { meta, bridge }) {
    let disposed = false;
    let book: any = null;
    let rendition: any = null;
    let fontPct = 105;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    let lastW = 0;
    let lastH = 0;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';

    const prevBtn = document.createElement('button');
    prevBtn.className = 'tac-btn tac-btn-xs';
    prevBtn.textContent = '← Prev';
    prevBtn.setAttribute('data-testid', 'epub-prev');

    const nextBtn = document.createElement('button');
    nextBtn.className = 'tac-btn tac-btn-xs';
    nextBtn.textContent = 'Next →';
    nextBtn.setAttribute('data-testid', 'epub-next');

    const tocSelect = document.createElement('select');
    tocSelect.className = 'tac-select tac-select-compact';
    tocSelect.style.maxWidth = '180px';
    const tocPlaceholder = document.createElement('option');
    tocPlaceholder.value = '';
    tocPlaceholder.textContent = 'Chapters...';
    tocSelect.append(tocPlaceholder);

    const fontDown = document.createElement('button');
    fontDown.className = 'tac-btn tac-btn-xs';
    fontDown.textContent = 'A-';
    const fontUp = document.createElement('button');
    fontUp.className = 'tac-btn tac-btn-xs';
    fontUp.textContent = 'A+';

    const status = document.createElement('span');
    status.className = 'tac-micro-label';
    status.setAttribute('data-testid', 'epub-status');
    status.textContent = 'Loading book...';

    bar.append(prevBtn, nextBtn, tocSelect, fontDown, fontUp, status);

    const readerWrap = document.createElement('div');
    readerWrap.className = 'tac-epub-wrap';
    const readerHost = document.createElement('div');
    readerHost.className = 'tac-epub-host';
    readerHost.setAttribute('data-testid', 'epub-host');
    readerWrap.append(readerHost);

    root.append(bar, readerWrap);
    container.replaceChildren(root);

    const applyFont = () => {
      try {
        rendition?.themes?.fontSize(`${fontPct}%`);
      } catch {
        // ignore before ready
      }
    };

    prevBtn.onclick = () => void rendition?.prev?.();
    nextBtn.onclick = () => void rendition?.next?.();
    fontDown.onclick = () => {
      fontPct = Math.max(85, fontPct - 10);
      applyFont();
    };
    fontUp.onclick = () => {
      fontPct = Math.min(160, fontPct + 10);
      applyFont();
    };
    tocSelect.onchange = () => {
      if (tocSelect.value) void rendition?.display?.(tocSelect.value);
    };

    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') void rendition?.prev?.();
      if (e.key === 'ArrowRight') void rendition?.next?.();
    };
    window.addEventListener('keydown', onKey);

    void (async () => {
      try {
        const sizeLabel = formatMb(meta.size);
        status.textContent = sizeLabel ? `Downloading (${sizeLabel})...` : 'Downloading book...';
        const [{ default: ePub }, arrayBuf] = await Promise.all([
          import('epubjs'),
          (async (): Promise<ArrayBuffer> => {
            const streamUrl = bridge.getStreamUrl();
            if (streamUrl) {
              try {
                const res = await fetch(streamUrl);
                if (res.ok) {
                  const buf = await res.arrayBuffer();
                  if (buf.byteLength > 0) return buf;
                }
              } catch {
                // Fall back to direct vsock range fetch below
              }
            }
            const bytes = await bridge.readRange(0, meta.size > 0 ? meta.size : 40 * 1024 * 1024);
            return new Uint8Array(bytes).buffer;
          })(),
        ]);
        if (disposed) return;

        const view = new Uint8Array(arrayBuf);
        const isZip = view.byteLength >= 4 && view[0] === 0x50 && view[1] === 0x4b;
        if (!isZip) {
          const preview = new TextDecoder().decode(view.subarray(0, 80)).replace(/\s+/g, ' ').trim();
          throw new Error(
            `Not a valid EPUB/ZIP (got ${view.byteLength} B${preview ? `, starts with "${preview}"` : ''}).`,
          );
        }
        if (meta.size > 0 && view.byteLength < meta.size) {
          throw new Error(
            `Incomplete download: got ${view.byteLength.toLocaleString()} of ${meta.size.toLocaleString()} bytes.`,
          );
        }

        status.textContent = 'Unpacking EPUB...';
        // Instantiate without args so open() / ready errors surface directly instead of failing silently
        book = (ePub as any)();
        book.on?.('openFailed', (err: unknown) => {
          if (!disposed) {
            status.textContent = `EPUB error: ${err instanceof Error ? err.message : String(err)}`;
          }
        });
        await book.open(arrayBuf, 'binary');
        await withTimeout(book.ready, 15_000, 'Timed out unpacking EPUB archive.');
        if (disposed) return;

        status.textContent = 'Rendering...';
        rendition = book.renderTo(readerHost, {
          width: '100%',
          height: '100%',
          flow: 'paginated',
          spread: 'auto',
          minSpreadWidth: 900,
          allowScriptedContent: false,
        });
        rendition.on?.('displayError', (err: unknown) => {
          if (!disposed) {
            status.textContent = `EPUB render error: ${err instanceof Error ? err.message : String(err)}`;
          }
        });

        const applyBookPalette = () => {
          if (!rendition) return;
          const isDark = document.documentElement.classList.contains('wa-dark');
          rendition.themes.default({
            body: {
              background: `${isDark ? '#191816' : '#faf9f5'} !important`,
              color: `${isDark ? '#eae6df' : '#1f1e1d'} !important`,
              'font-family': "Georgia, 'Iowan Old Style', serif !important",
              'line-height': '1.6 !important',
            },
            'img, svg': {
              'max-width': '100% !important',
              'max-height': 'calc(100vh - 48px) !important',
              'object-fit': 'contain !important',
            },
            a: { color: `${isDark ? '#e4896b' : '#b55332'} !important` },
          });
        };
        applyBookPalette();
        if (typeof MutationObserver !== 'undefined') {
          themeObserver = new MutationObserver(() => applyBookPalette());
          themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['class'],
          });
        }
        rendition.hooks?.content?.register?.((contents: any) => {
          try {
            const doc = contents?.document as Document | undefined;
            const win = contents?.window as Window | undefined;
            if (!doc || !win) return;
            const vh = win.innerHeight || 0;
            if (vh <= 0) return;
            for (const el of doc.querySelectorAll<HTMLElement>('div, section, figure')) {
              if ((el.textContent?.trim().length ?? 0) >= 200) continue;
              const isHeightClass = el.matches('.height_');
              const rectH = parseFloat(win.getComputedStyle(el).height) || 0;
              if (isHeightClass || rectH >= vh * 0.9) {
                el.style.setProperty('height', 'auto', 'important');
                el.style.setProperty('max-height', 'calc(100vh - 48px)', 'important');
              }
            }
          } catch {
            // ignore cross-document edge cases
          }
        });
        applyFont();

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver((entries) => {
            if (disposed || !rendition) return;
            const rect = entries[0]?.contentRect;
            if (!rect) return;
            const w = Math.round(rect.width);
            const h = Math.round(rect.height);
            if (w < 40 || h < 40) return;
            if (w === lastW && h === lastH) return;
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
              resizeTimer = null;
              if (disposed || !rendition) return;
              lastW = w;
              lastH = h;
              try {
                rendition.resize?.(w, h);
              } catch {
                // ignore resize errors during teardown
              }
            }, 100);
          });
          resizeObserver.observe(readerHost);
        }

        const saved = loadReadingProgress(meta.path);
        let resumed = false;
        rendition.on('relocated', (location: any) => {
          if (disposed) return;
          const cfi = location?.start?.cfi;
          if (typeof cfi === 'string' && cfi) {
            const pct =
              typeof location?.start?.percentage === 'number' && location.start.percentage > 0
                ? `${Math.round(location.start.percentage * 100)}%`
                : '';
            const pageNum = location?.start?.displayed?.page;
            const totalPages = location?.start?.displayed?.total;
            const pageLabel =
              pageNum && totalPages ? `Page ${pageNum} / ${totalPages}` : pct || 'Reading';
            saveReadingProgress(meta.path, cfi, pageLabel);
            status.textContent = resumed ? `Resumed · ${pageLabel}` : pageLabel;
            resumed = false;
          }
        });

        if (saved?.cfi) {
          resumed = true;
          status.textContent = `Resumed${saved.label ? ` · ${saved.label}` : ''}`;
          try {
            await withTimeout(rendition.display(saved.cfi), 15_000, 'Timed out rendering saved page.');
          } catch {
            resumed = false;
            await withTimeout(rendition.display(), 15_000, 'Timed out rendering first chapter.');
          }
        } else {
          await withTimeout(rendition.display(), 15_000, 'Timed out rendering first chapter.');
          if (!disposed && status.textContent === 'Rendering...') {
            status.textContent = 'Ready';
          }
        }

        const nav = await book.loaded?.navigation;
        if (!disposed && Array.isArray(nav?.toc)) {
          for (const item of nav.toc) {
            const opt = document.createElement('option');
            opt.value = item.href;
            opt.textContent = String(item.label || '').trim() || item.href;
            tocSelect.append(opt);
          }
        }
      } catch (err) {
        if (disposed) return;
        status.textContent = `EPUB error: ${err instanceof Error ? err.message : String(err)}`;
      }
    })();

    return () => {
      disposed = true;
      if (resizeTimer) {
        clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      resizeObserver?.disconnect();
      resizeObserver = null;
      themeObserver?.disconnect();
      themeObserver = null;
      window.removeEventListener('keydown', onKey);
      try {
        book?.destroy?.();
      } catch {
        // ignore
      }
    };
  },
};
