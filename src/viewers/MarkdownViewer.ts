import { marked } from 'marked';
import DOMPurify from 'dompurify';
import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';

export const MarkdownViewerPlugin: FileViewerPlugin = {
  id: 'markdown',
  label: 'Markdown',
  priority: 80,
  executionMode: 'sandbox-ready',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return ext === 'md' || ext === 'markdown' || meta.mimeType === 'text/markdown';
  },
  mount(container, { bridge }) {
    let disposed = false;
    let mode: 'rendered' | 'raw' = 'rendered';
    let cachedText = '';

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const label = document.createElement('span');
    label.className = 'tac-micro-label';
    label.textContent = 'Markdown Preview';
    const toggleBtn = document.createElement('button');
    toggleBtn.className = 'tac-btn tac-btn-xs';
    toggleBtn.textContent = 'View Raw';
    bar.append(label, toggleBtn);

    const content = document.createElement('div');
    content.className = 'tac-md-body';
    content.textContent = 'Loading...';
    root.append(bar, content);
    container.replaceChildren(root);

    const render = () => {
      if (disposed) return;
      if (mode === 'raw') {
        const pre = document.createElement('pre');
        pre.className = 'tac-raw-pre';
        pre.textContent = cachedText;
        content.replaceChildren(pre);
        toggleBtn.textContent = 'View Rendered';
      } else {
        const parsed = marked.parse(cachedText, { async: false }) as string;
        content.innerHTML = DOMPurify.sanitize(parsed);
        toggleBtn.textContent = 'View Raw';
      }
    };

    toggleBtn.onclick = () => {
      mode = mode === 'rendered' ? 'raw' : 'rendered';
      render();
    };

    void bridge
      .readText(2 * 1024 * 1024)
      .then(({ text }) => {
        cachedText = text;
        render();
      })
      .catch((err) => {
        if (!disposed) content.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
      });

    return () => {
      disposed = true;
    };
  },
};
