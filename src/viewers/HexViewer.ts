import type { FileViewerPlugin } from './types.ts';

const PAGE_BYTES = 16 * 1024;

function formatHexDump(bytes: Uint8Array, baseOffset: number): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += 16) {
    const addr = (baseOffset + i).toString(16).padStart(8, '0');
    const hexParts: string[] = [];
    let ascii = '';
    for (let j = 0; j < 16; j++) {
      if (i + j < bytes.byteLength) {
        const b = bytes[i + j];
        hexParts.push(b.toString(16).padStart(2, '0'));
        ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.';
      } else {
        hexParts.push('  ');
        ascii += ' ';
      }
    }
    const left = hexParts.slice(0, 8).join(' ');
    const right = hexParts.slice(8).join(' ');
    lines.push(`${addr}  ${left}  ${right}  |${ascii}|`);
  }
  return lines.join('\n');
}

export const HexViewerPlugin: FileViewerPlugin = {
  id: 'hex',
  label: 'Hex / Binary',
  priority: 1,
  executionMode: 'sandbox-ready',
  canView(): boolean {
    return true;
  },
  mount(container, { meta, bridge }) {
    let disposed = false;
    let offset = 0;

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const info = document.createElement('span');
    info.className = 'tac-mono';
    const prevBtn = document.createElement('button');
    prevBtn.className = 'tac-btn tac-btn-xs';
    prevBtn.textContent = 'Prev 16K';
    const nextBtn = document.createElement('button');
    nextBtn.className = 'tac-btn tac-btn-xs';
    nextBtn.textContent = 'Next 16K';
    bar.append(info, prevBtn, nextBtn);

    const pre = document.createElement('pre');
    pre.className = 'tac-hex-dump tac-mono';
    pre.textContent = 'Loading...';
    root.append(bar, pre);
    container.replaceChildren(root);

    const loadPage = () => {
      info.textContent = `0x${offset.toString(16).padStart(8, '0')} · ${meta.size} B`;
      prevBtn.disabled = offset === 0;
      nextBtn.disabled = meta.size > 0 && offset + PAGE_BYTES >= meta.size;
      void bridge
        .readRange(offset, PAGE_BYTES)
        .then((bytes) => {
          if (disposed) return;
          pre.textContent = formatHexDump(bytes, offset) || '(empty)';
        })
        .catch((err) => {
          if (!disposed) pre.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
        });
    };

    prevBtn.onclick = () => {
      offset = Math.max(0, offset - PAGE_BYTES);
      loadPage();
    };
    nextBtn.onclick = () => {
      offset += PAGE_BYTES;
      loadPage();
    };

    loadPage();
    return () => {
      disposed = true;
    };
  },
};
