import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';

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
    let rawBytes: Uint8Array | null = null;
    let objectUrl = '';
    let truncated = false;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';

    const label = document.createElement('span');
    label.className = 'tac-micro-label';
    label.textContent = 'HTML Preview (Scripts Off)';

    const scriptsBtn = document.createElement('button');
    scriptsBtn.className = 'tac-btn tac-btn-xs';
    scriptsBtn.setAttribute('data-testid', 'html-toggle-scripts');
    scriptsBtn.textContent = 'Enable Scripts';
    scriptsBtn.title = 'Run page JavaScript inside an isolated sandbox (no access to Tailbox storage)';

    const modeBtn = document.createElement('button');
    modeBtn.className = 'tac-btn tac-btn-xs';
    modeBtn.setAttribute('data-testid', 'html-toggle-source');
    modeBtn.textContent = 'View Source';

    bar.append(label, scriptsBtn, modeBtn);

    const stage = document.createElement('div');
    stage.style.flex = '1';
    stage.style.minHeight = '0';
    stage.style.display = 'flex';
    stage.style.flexDirection = 'column';
    stage.textContent = 'Loading...';

    root.append(bar, stage);
    container.replaceChildren(root);

    const render = () => {
      if (disposed || !rawBytes) return;
      if (mode === 'source') {
        scriptsBtn.style.display = 'none';
        modeBtn.textContent = 'View Rendered';
        const srcTrunc = rawBytes.byteLength > MAX_SOURCE_BYTES;
        label.textContent = srcTrunc || truncated ? 'HTML Source (Truncated)' : 'HTML Source';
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
      scriptsBtn.textContent = scriptsEnabled ? 'Disable Scripts' : 'Enable Scripts';
      modeBtn.textContent = 'View Source';
      const suffix = truncated ? ' · Truncated' : '';
      label.textContent = scriptsEnabled
        ? `HTML Preview (Sandboxed Scripts On${suffix})`
        : `HTML Preview (Scripts Off${suffix})`;

      if (!objectUrl) {
        objectUrl = URL.createObjectURL(new Blob([new Uint8Array(rawBytes)], { type: 'text/html; charset=utf-8' }));
      }

      // Always keep allow-same-origin disabled so scripts run in an opaque origin and cannot access Tailbox keys/storage.
      // Using a Blob URL instead of srcdoc avoids DOM attribute serialization overhead on large SingleFile archives.
      const frame = document.createElement('iframe');
      frame.className = 'tac-pdf-frame';
      frame.style.background = '#ffffff';
      frame.title = 'HTML Document Preview';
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
      .readRange(0, readLen)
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
      stage.replaceChildren();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = '';
      }
      rawBytes = null;
    };
  },
};
