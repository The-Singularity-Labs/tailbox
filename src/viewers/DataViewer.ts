import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';

function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || (r[0] ?? '').trim().length > 0);
}

function buildJsonTree(val: unknown, keyLabel?: string): HTMLElement {
  if (val !== null && typeof val === 'object') {
    const isArr = Array.isArray(val);
    const entries = isArr
      ? (val as unknown[]).map((v, i) => [String(i), v] as const)
      : Object.entries(val as Record<string, unknown>);
    const det = document.createElement('details');
    det.className = 'tac-json-node';
    det.open = true;
    const sum = document.createElement('summary');
    sum.className = 'tac-mono';
    sum.textContent = `${keyLabel !== undefined ? `${keyLabel}: ` : ''}${isArr ? `Array(${entries.length})` : `Object{${entries.length}}`}`;
    det.append(sum);
    const kids = document.createElement('div');
    kids.className = 'tac-json-children';
    for (const [k, v] of entries) {
      kids.append(buildJsonTree(v, k));
    }
    det.append(kids);
    return det;
  }
  const leaf = document.createElement('div');
  leaf.className = 'tac-json-leaf tac-mono';
  const kSpan = document.createElement('span');
  kSpan.className = 'tac-json-key';
  kSpan.textContent = keyLabel !== undefined ? `${keyLabel}: ` : '';
  const vSpan = document.createElement('span');
  vSpan.className = `tac-json-${val === null ? 'null' : typeof val}`;
  vSpan.textContent = JSON.stringify(val);
  leaf.append(kSpan, vSpan);
  return leaf;
}

export const DataViewerPlugin: FileViewerPlugin = {
  id: 'data',
  label: 'Data (JSON / CSV)',
  priority: 75,
  executionMode: 'sandbox-ready',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return ['json', 'csv', 'tsv'].includes(ext) || meta.mimeType === 'application/json' || meta.mimeType === 'text/csv';
  },
  mount(container, { meta, bridge }) {
    let disposed = false;
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    const isJson = ext === 'json' || meta.mimeType === 'application/json';
    const delim = ext === 'tsv' ? '\t' : ',';

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';
    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const info = document.createElement('span');
    info.className = 'tac-micro-label';
    info.textContent = isJson ? 'JSON Inspector' : `${ext.toUpperCase()} Grid`;
    bar.append(info);
    const body = document.createElement('div');
    body.className = 'tac-data-body';
    body.textContent = 'Loading...';
    root.append(bar, body);
    container.replaceChildren(root);

    void bridge
      .readText(2 * 1024 * 1024)
      .then(({ text, truncated }) => {
        if (disposed) return;
        if (isJson) {
          try {
            const parsed = JSON.parse(text);
            info.textContent = `JSON Inspector${truncated ? ' · truncated' : ''}`;
            body.replaceChildren(buildJsonTree(parsed));
          } catch (e) {
            const pre = document.createElement('pre');
            pre.className = 'tac-raw-pre';
            pre.textContent = `Invalid JSON (${e instanceof Error ? e.message : String(e)})\n\n${text}`;
            body.replaceChildren(pre);
          }
        } else {
          const rows = parseCsv(text, delim);
          info.textContent = `${ext.toUpperCase()} Grid · ${Math.max(0, rows.length - 1)} rows${truncated ? ' · truncated' : ''}`;
          const table = document.createElement('table');
          table.className = 'tac-table tac-mono';
          const thead = document.createElement('thead');
          const tbody = document.createElement('tbody');
          if (rows.length > 0) {
            const hr = document.createElement('tr');
            for (const col of rows[0]) {
              const th = document.createElement('th');
              th.textContent = col;
              hr.append(th);
            }
            thead.append(hr);
            for (const r of rows.slice(1, 500)) {
              const tr = document.createElement('tr');
              for (const cell of r) {
                const td = document.createElement('td');
                td.textContent = cell;
                tr.append(td);
              }
              tbody.append(tr);
            }
          }
          table.append(thead, tbody);
          body.replaceChildren(table);
        }
      })
      .catch((err) => {
        if (!disposed) body.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
      });

    return () => {
      disposed = true;
    };
  },
};
