import { loadReadingProgress, saveReadingProgress } from '../storage/vault.ts';
import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';
import { createWipeoutProgressLoader } from '../ui/WipeoutSvg.ts';
import { fetchWithProgress, formatCompactProgress, type DownloadProgress } from './progress.ts';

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
    let isFullscreen = false;
    let usedNativeFullscreen = false;
    let fsHudVisible = true;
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
    tocSelect.style.maxWidth = '150px';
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

    const fsBtn = document.createElement('button');
    fsBtn.className = 'tac-btn tac-btn-xs primary';
    fsBtn.textContent = 'Full Screen';
    fsBtn.setAttribute('data-testid', 'epub-fullscreen');

    const status = document.createElement('span');
    status.className = 'tac-micro-label';
    status.setAttribute('data-testid', 'epub-status');
    status.textContent = 'Loading book...';

    bar.append(prevBtn, nextBtn, tocSelect, fontDown, fontUp, fsBtn, status);

    // Floating fullscreen HUD (toggled by tapping center of page on mobile)
    const fsHud = document.createElement('div');
    fsHud.className = 'tac-epub-fs-hud';
    fsHud.style.display = 'none';

    const fsPrev = document.createElement('button');
    fsPrev.className = 'tac-btn tac-btn-xs';
    fsPrev.textContent = '←';
    fsPrev.title = 'Previous page';

    const fsStatus = document.createElement('span');
    fsStatus.className = 'tac-micro-label tac-mono';
    fsStatus.textContent = 'Tap edges to turn page';

    const fsNext = document.createElement('button');
    fsNext.className = 'tac-btn tac-btn-xs';
    fsNext.textContent = '→';
    fsNext.title = 'Next page';

    const fsExit = document.createElement('button');
    fsExit.className = 'tac-btn tac-btn-xs primary';
    fsExit.textContent = 'Exit';
    fsExit.setAttribute('data-testid', 'epub-exit-fullscreen');

    fsHud.append(fsPrev, fsStatus, fsNext, fsExit);

    const readerWrap = document.createElement('div');
    readerWrap.className = 'tac-epub-wrap';

    const loader = createWipeoutProgressLoader('LOADING EBOOK', meta.name);
    const loaderEl = loader.el;
    const readerHost = document.createElement('div');
    readerHost.className = 'tac-epub-host';
    readerHost.setAttribute('data-testid', 'epub-host');
    readerWrap.append(loaderEl, readerHost);

    const abort = new AbortController();

    root.append(bar, fsHud, readerWrap);
    container.replaceChildren(root);

    const setStatusText = (txt: string) => {
      status.textContent = txt;
      fsStatus.textContent = txt;
    };

    const forceResizeRendition = () => {
      if (disposed || !rendition) return;
      requestAnimationFrame(() => {
        if (disposed || !rendition) return;
        const rect = readerHost.getBoundingClientRect();
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        if (w >= 40 && h >= 40) {
          lastW = w;
          lastH = h;
          try {
            rendition.resize?.(w, h);
          } catch {
            // ignore
          }
        }
      });
    };

    const syncHud = () => {
      fsHud.style.display = isFullscreen && fsHudVisible ? 'flex' : 'none';
    };

    const applyFullscreenState = (next: boolean) => {
      isFullscreen = next;
      fsHudVisible = true;
      root.classList.toggle('tac-epub-fullscreen', next);
      bar.style.display = next ? 'none' : 'flex';
      syncHud();
      forceResizeRendition();
      setTimeout(forceResizeRendition, 180);
    };

    const enterFullscreen = async () => {
      applyFullscreenState(true);
      usedNativeFullscreen = false;
      try {
        if (typeof root.requestFullscreen === 'function') {
          await root.requestFullscreen();
          usedNativeFullscreen = true;
        }
      } catch {
        // CSS full-viewport fallback (.tac-epub-fullscreen) remains active on iOS/mobile
      }
    };

    const exitFullscreen = async () => {
      applyFullscreenState(false);
      usedNativeFullscreen = false;
      try {
        if (document.fullscreenElement === root && typeof document.exitFullscreen === 'function') {
          await document.exitFullscreen();
        }
      } catch {
        // ignore
      }
    };

    const onFullscreenChange = () => {
      if (!document.fullscreenElement && isFullscreen && usedNativeFullscreen) {
        usedNativeFullscreen = false;
        applyFullscreenState(false);
      }
    };

    const applyFont = () => {
      try {
        rendition?.themes?.fontSize(`${fontPct}%`);
      } catch {
        // ignore before ready
      }
    };

    prevBtn.onclick = () => void rendition?.prev?.();
    nextBtn.onclick = () => void rendition?.next?.();
    fsPrev.onclick = () => void rendition?.prev?.();
    fsNext.onclick = () => void rendition?.next?.();
    fsBtn.onclick = () => void enterFullscreen();
    fsExit.onclick = () => void exitFullscreen();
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
      if (e.key === 'Escape' && isFullscreen) {
        e.stopPropagation();
        void exitFullscreen();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') void rendition?.prev?.();
      if (e.key === 'ArrowRight') void rendition?.next?.();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('fullscreenchange', onFullscreenChange);

    void (async () => {
      try {
        const sizeLabel = formatMb(meta.size);
        setStatusText(sizeLabel ? `Downloading (${sizeLabel})...` : 'Downloading book...');
        const onProgress = (p: DownloadProgress) => {
          if (disposed) return;
          loader.setProgress(p);
          setStatusText(`Loading ${formatCompactProgress(p)}`);
        };
        const [{ default: ePub }, arrayBuf] = await Promise.all([
          import('epubjs'),
          (async (): Promise<ArrayBuffer> => {
            const streamUrl = bridge.getStreamUrl();
            if (streamUrl) {
              try {
                const buf = await fetchWithProgress(streamUrl, {
                  expectedSize: meta.size,
                  signal: abort.signal,
                  onProgress,
                });
                if (buf.byteLength > 0) return buf;
              } catch (err) {
                if (disposed || (err instanceof DOMException && err.name === 'AbortError')) {
                  throw err;
                }
                // Fall back to direct vsock range fetch below
              }
            }
            const bytes = await bridge.readRange(0, meta.size > 0 ? meta.size : 40 * 1024 * 1024, {
              signal: abort.signal,
              onProgress,
            });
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

        loader.setPhase('UNPACKING EBOOK', 'Parsing chapters & layout...');
        setStatusText('Unpacking EPUB...');
        book = (ePub as any)();
        book.on?.('openFailed', (err: unknown) => {
          if (!disposed) {
            setStatusText(`EPUB error: ${err instanceof Error ? err.message : String(err)}`);
          }
        });
        await book.open(arrayBuf, 'binary');
        await withTimeout(book.ready, 15_000, 'Timed out unpacking EPUB archive.');
        if (disposed) return;

        loaderEl.remove();
        setStatusText('Rendering...');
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
            setStatusText(`EPUB render error: ${err instanceof Error ? err.message : String(err)}`);
          }
        });

        const applyBookPalette = () => {
          if (!rendition) return;
          const isDark = document.documentElement.classList.contains('wa-dark');
          rendition.themes.default({
            body: {
              background: `${isDark ? '#0c0e12' : '#f4f6f8'} !important`,
              color: `${isDark ? '#f2f4f8' : '#0d0e12'} !important`,
              'font-family': "Georgia, 'Iowan Old Style', serif !important",
              'line-height': '1.6 !important',
              '-webkit-tap-highlight-color': 'transparent',
            },
            'img, svg': {
              'max-width': '100% !important',
              'max-height': 'calc(100vh - 48px) !important',
              'object-fit': 'contain !important',
            },
            a: { color: `${isDark ? '#68b5ca' : '#e50914'} !important` },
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

        // Inject mobile tap-to-navigate (left/right edges) + center HUD toggle + swipe gestures inside epub iframe
        rendition.hooks?.content?.register?.((contents: any) => {
          try {
            const doc = contents?.document as Document | undefined;
            const win = contents?.window as Window | undefined;
            if (!doc || !win) return;

            const vh = win.innerHeight || 0;
            if (vh > 0) {
              for (const el of doc.querySelectorAll<HTMLElement>('div, section, figure')) {
                if ((el.textContent?.trim().length ?? 0) >= 200) continue;
                const isHeightClass = el.matches('.height_');
                const rectH = parseFloat(win.getComputedStyle(el).height) || 0;
                if (isHeightClass || rectH >= vh * 0.9) {
                  el.style.setProperty('height', 'auto', 'important');
                  el.style.setProperty('max-height', 'calc(100vh - 48px)', 'important');
                }
              }
            }

            let touchStartX = 0;
            let touchStartY = 0;
            let touchStartT = 0;
            let suppressClickUntil = 0;

            doc.addEventListener(
              'touchstart',
              (ev: TouchEvent) => {
                if (ev.touches.length !== 1) return;
                touchStartX = ev.touches[0].clientX;
                touchStartY = ev.touches[0].clientY;
                touchStartT = Date.now();
              },
              { passive: true },
            );

            doc.addEventListener(
              'touchend',
              (ev: TouchEvent) => {
                if (ev.changedTouches.length !== 1) return;
                const dx = ev.changedTouches[0].clientX - touchStartX;
                const dy = ev.changedTouches[0].clientY - touchStartY;
                const dt = Date.now() - touchStartT;
                if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.2 && dt < 600) {
                  suppressClickUntil = Date.now() + 350;
                  if (dx < 0) void rendition?.next?.();
                  else void rendition?.prev?.();
                }
              },
              { passive: true },
            );

            doc.addEventListener('click', (ev: MouseEvent) => {
              if (Date.now() < suppressClickUntil) return;
              const target = ev.target as HTMLElement | null;
              if (target?.closest('a, button, input, select, textarea, audio, video')) return;
              const sel = win.getSelection?.()?.toString().trim();
              if (sel) return;

              const width = readerHost.getBoundingClientRect().width || win.innerWidth || 1;
              const frameEl = win.frameElement as HTMLElement | null;
              const frameRect = frameEl?.getBoundingClientRect();
              const hostRect = readerHost.getBoundingClientRect();
              const x = frameRect ? ev.clientX + frameRect.left - hostRect.left : ev.clientX;
              const ratio = x / Math.max(1, width);

              if (ratio <= 0.3) {
                void rendition?.prev?.();
              } else if (ratio >= 0.7) {
                void rendition?.next?.();
              } else if (isFullscreen) {
                fsHudVisible = !fsHudVisible;
                syncHud();
              }
            });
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
            }, 90);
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
            setStatusText(resumed ? `Resumed · ${pageLabel}` : pageLabel);
            resumed = false;
          }
        });

        if (saved?.cfi) {
          resumed = true;
          setStatusText(`Resumed${saved.label ? ` · ${saved.label}` : ''}`);
          try {
            await withTimeout(rendition.display(saved.cfi), 15_000, 'Timed out rendering saved page.');
          } catch {
            resumed = false;
            await withTimeout(rendition.display(), 15_000, 'Timed out rendering first chapter.');
          }
        } else {
          await withTimeout(rendition.display(), 15_000, 'Timed out rendering first chapter.');
          if (!disposed && status.textContent === 'Rendering...') {
            setStatusText('Ready');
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
        loaderEl.remove();
        setStatusText(`EPUB error: ${err instanceof Error ? err.message : String(err)}`);
      }
    })();

    return () => {
      disposed = true;
      abort.abort();
      if (resizeTimer) {
        clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      resizeObserver?.disconnect();
      resizeObserver = null;
      themeObserver?.disconnect();
      themeObserver = null;
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (document.fullscreenElement === root) {
        void document.exitFullscreen?.().catch(() => undefined);
      }
      try {
        book?.destroy?.();
      } catch {
        // ignore
      }
    };
  },
};
