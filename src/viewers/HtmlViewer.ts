import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';
import { createWipeoutProgressLoader } from '../ui/WipeoutSvg.ts';
import { formatCompactProgress } from './progress.ts';

const MAX_HTML_BYTES = 60 * 1024 * 1024;
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const SANDBOX_SAFE = 'allow-popups allow-popups-to-escape-sandbox';
const SANDBOX_SCRIPTS = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads';

export const HtmlViewerPlugin: FileViewerPlugin = {
  id: 'html',
  label: 'HTML',
  priority: 81,
  executionMode: 'sandbox-ready',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return ext === 'html' || ext === 'htm' || ext === 'xhtml' || meta.mimeType === 'text/html';
  },
  mount(container, { meta, bridge }) {
    let disposed = false;
    let mode: 'rendered' | 'source' = 'rendered';
    let scriptsEnabled = false;
    let isFullscreen = false;
    let usedNativeFullscreen = false;
    let rawBytes: Uint8Array | null = null;
    let objectUrl = '';
    let truncated = false;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';

    const label = document.createElement('span');
    label.className = 'tac-micro-label';
    label.textContent = 'HTML // SCRIPTS OFF';

    const scriptsBtn = document.createElement('button');
    scriptsBtn.className = 'tac-btn tac-btn-xs';
    scriptsBtn.setAttribute('data-testid', 'html-toggle-scripts');
    scriptsBtn.textContent = 'Enable Scripts';
    scriptsBtn.title = 'Run page JavaScript inside an isolated sandbox (no access to Tailbox storage)';

    const modeBtn = document.createElement('button');
    modeBtn.className = 'tac-btn tac-btn-xs';
    modeBtn.setAttribute('data-testid', 'html-toggle-source');
    modeBtn.textContent = 'View Source';

    const fsBtn = document.createElement('button');
    fsBtn.className = 'tac-btn tac-btn-xs primary';
    fsBtn.setAttribute('data-testid', 'html-fullscreen');
    fsBtn.textContent = 'Full Screen';

    bar.append(label, scriptsBtn, modeBtn, fsBtn);

    const exitFsBtn = document.createElement('button');
    exitFsBtn.className = 'tac-btn tac-btn-xs primary tac-html-exit-fs';
    exitFsBtn.setAttribute('data-testid', 'html-exit-fullscreen');
    exitFsBtn.textContent = 'Exit Full Screen';
    exitFsBtn.style.display = 'none';

    const abort = new AbortController();
    const loader = createWipeoutProgressLoader('LOADING HTML', meta.name);
    const stage = document.createElement('div');
    stage.style.flex = '1';
    stage.style.minHeight = '0';
    stage.style.display = 'flex';
    stage.style.flexDirection = 'column';
    stage.append(loader.el);

    root.append(bar, exitFsBtn, stage);
    container.replaceChildren(root);

    const applyFullscreenState = (next: boolean) => {
      isFullscreen = next;
      root.classList.toggle('tac-html-fullscreen', next);
      bar.style.display = next ? 'none' : 'flex';
      exitFsBtn.style.display = next ? 'inline-flex' : 'none';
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
        // CSS full-viewport fallback (.tac-html-fullscreen) remains active (e.g. iOS Safari).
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

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen) {
        e.stopPropagation();
        void exitFullscreen();
      }
    };

    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onKeyDown, true);

    fsBtn.onclick = () => void enterFullscreen();
    exitFsBtn.onclick = () => void exitFullscreen();

    const render = () => {
      if (disposed || !rawBytes) return;
      if (mode === 'source') {
        scriptsBtn.style.display = 'none';
        fsBtn.style.display = 'none';
        modeBtn.textContent = 'View Rendered';
        const srcTrunc = rawBytes.byteLength > MAX_SOURCE_BYTES;
        label.textContent = srcTrunc || truncated ? 'HTML SOURCE (TRUNCATED)' : 'HTML SOURCE';
        const slice = srcTrunc ? rawBytes.subarray(0, MAX_SOURCE_BYTES) : rawBytes;
        const wrap = document.createElement('div');
        wrap.className = 'tac-md-body';
        const pre = document.createElement('pre');
        pre.className = 'tac-raw-pre';
        pre.textContent = new TextDecoder('utf-8', { fatal: false }).decode(slice);
        wrap.append(pre);
        stage.replaceChildren(wrap);
        return;
      }

      scriptsBtn.style.display = 'inline-flex';
      fsBtn.style.display = 'inline-flex';
      scriptsBtn.textContent = scriptsEnabled ? 'Disable Scripts' : 'Enable Scripts';
      modeBtn.textContent = 'View Source';
      const suffix = truncated ? ' · TRUNCATED' : '';
      label.textContent = scriptsEnabled
        ? `HTML // SCRIPTS ON${suffix}`
        : `HTML // SCRIPTS OFF${suffix}`;

      if (!objectUrl) {
        objectUrl = URL.createObjectURL(new Blob([new Uint8Array(rawBytes)], { type: 'text/html; charset=utf-8' }));
      }

      // Always keep allow-same-origin disabled so scripts run in an opaque origin and cannot access Tailbox keys/storage.
      const frame = document.createElement('iframe');
      frame.className = 'tac-pdf-frame';
      frame.style.background = '#ffffff';
      frame.title = 'HTML Document Preview';
      frame.allow = 'fullscreen';
      frame.allowFullscreen = true;
      frame.setAttribute('sandbox', scriptsEnabled ? SANDBOX_SCRIPTS : SANDBOX_SAFE);
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.src = objectUrl;
      stage.replaceChildren(frame);
    };

    scriptsBtn.onclick = () => {
      scriptsEnabled = !scriptsEnabled;
      render();
    };

    modeBtn.onclick = () => {
      mode = mode === 'rendered' ? 'source' : 'rendered';
      render();
    };

    const readLen = meta.size > 0 ? Math.min(meta.size, MAX_HTML_BYTES) : MAX_HTML_BYTES;
    truncated = meta.size > MAX_HTML_BYTES;

    void bridge
      .readRange(0, readLen, {
        signal: abort.signal,
        onProgress: (p) => {
          if (disposed) return;
          loader.setProgress(p);
          label.textContent = `HTML // ${formatCompactProgress(p)}`;
        },
      })
      .then((bytes) => {
        if (disposed) return;
        rawBytes = bytes;
        render();
      })
      .catch((err) => {
        if (!disposed) {
          stage.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      });

    return () => {
      disposed = true;
      abort.abort();
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onKeyDown, true);
      if (document.fullscreenElement === root) {
        void document.exitFullscreen?.().catch(() => undefined);
      }
      stage.replaceChildren();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = '';
      }
      rawBytes = null;
    };
  },
};
