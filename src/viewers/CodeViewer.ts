import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
import javascript from 'highlight.js/lib/languages/javascript';
import go from 'highlight.js/lib/languages/go';
import python from 'highlight.js/lib/languages/python';
import bash from 'highlight.js/lib/languages/bash';
import json from 'highlight.js/lib/languages/json';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import yaml from 'highlight.js/lib/languages/yaml';
import sql from 'highlight.js/lib/languages/sql';
import rust from 'highlight.js/lib/languages/rust';
import markdown from 'highlight.js/lib/languages/markdown';
import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';

hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('go', go);
hljs.registerLanguage('python', python);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('json', json);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('html', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('markdown', markdown);

const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'go', 'py', 'sh', 'bash', 'zsh',
  'css', 'scss', 'html', 'htm', 'xml', 'svg', 'yaml', 'yml', 'toml', 'ini',
  'sql', 'rs', 'c', 'h', 'cpp', 'hpp', 'java', 'kt', 'rb', 'nix', 'conf',
  'env', 'txt', 'log', 'gitignore', 'dockerfile', 'makefile',
]);

function langFromName(name: string): string | undefined {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'ts': case 'tsx': return 'typescript';
    case 'js': case 'jsx': case 'mjs': case 'cjs': return 'javascript';
    case 'go': return 'go';
    case 'py': return 'python';
    case 'sh': case 'bash': case 'zsh': return 'bash';
    case 'json': return 'json';
    case 'xml': case 'html': case 'htm': case 'svg': return 'xml';
    case 'css': case 'scss': return 'css';
    case 'yaml': case 'yml': return 'yaml';
    case 'sql': return 'sql';
    case 'rs': return 'rust';
    case 'md': case 'markdown': return 'markdown';
    default: return undefined;
  }
}

const HEAD_LIMIT = 2 * 1024 * 1024;

export const CodeViewerPlugin: FileViewerPlugin = {
  id: 'code',
  label: 'Code / Text',
  priority: 50,
  executionMode: 'sandbox-ready',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return (
      CODE_EXTS.has(ext) ||
      meta.mimeType.startsWith('text/') ||
      ['readme', 'license', 'dockerfile', 'makefile'].includes(meta.name.toLowerCase())
    );
  },
  mount(container, { meta, bridge }) {
    let disposed = false;
    let wrap = false;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const info = document.createElement('span');
    info.className = 'tac-mono';
    info.textContent = 'Loading...';
    const wrapBtn = document.createElement('button');
    wrapBtn.className = 'tac-btn tac-btn-xs';
    wrapBtn.textContent = 'Wrap: OFF';
    const fullBtn = document.createElement('button');
    fullBtn.className = 'tac-btn tac-btn-xs';
    fullBtn.textContent = 'Load Full';
    fullBtn.style.display = 'none';
    bar.append(info, wrapBtn, fullBtn);

    const body = document.createElement('div');
    body.className = 'tac-code-wrap';
    root.append(bar, body);
    container.replaceChildren(root);

    const renderText = (text: string, truncated: boolean) => {
      if (disposed) return;
      const lines = text.split('\n');
      const lang = langFromName(meta.name);
      info.textContent = `${lang || 'plain'} · ${lines.length} lines${truncated ? ' · head 2 MiB slice' : ''}`;
      fullBtn.style.display = truncated ? 'inline-flex' : 'none';

      const table = document.createElement('table');
      table.className = 'tac-code-table';
      let highlightedLines: string[];
      if (lang && text.length < 512_000) {
        try {
          const res = hljs.highlight(text, { language: lang, ignoreIllegals: true });
          highlightedLines = res.value.split('\n');
        } catch {
          highlightedLines = [];
        }
      } else {
        highlightedLines = [];
      }

      const frag = document.createDocumentFragment();
      const maxRender = Math.min(lines.length, 5000);
      for (let i = 0; i < maxRender; i++) {
        const tr = document.createElement('tr');
        const ln = document.createElement('td');
        ln.className = 'tac-code-ln';
        ln.textContent = String(i + 1);
        const code = document.createElement('td');
        code.className = wrap ? 'tac-code-line wrap' : 'tac-code-line';
        if (highlightedLines[i] !== undefined) {
          code.innerHTML = highlightedLines[i] || ' ';
        } else {
          code.textContent = lines[i] || ' ';
        }
        tr.append(ln, code);
        frag.append(tr);
      }
      table.append(frag);
      body.replaceChildren(table);
    };

    const load = (limit?: number) => {
      info.textContent = 'Loading...';
      void bridge
        .readText(limit)
        .then(({ text, truncated }) => renderText(text, truncated))
        .catch((err) => {
          if (!disposed) info.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
        });
    };

    wrapBtn.onclick = () => {
      wrap = !wrap;
      wrapBtn.textContent = `Wrap: ${wrap ? 'ON' : 'OFF'}`;
      body.querySelectorAll('.tac-code-line').forEach((el) => {
        el.classList.toggle('wrap', wrap);
      });
    };
    fullBtn.onclick = () => load(undefined);

    load(HEAD_LIMIT);
    return () => {
      disposed = true;
    };
  },
};
