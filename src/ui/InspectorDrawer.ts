import { html } from '@arrow-js/core';
import {
  addTagToPath,
  buildFullSearchIndex,
  cancelTransfer,
  clearLocalSearchIndex,
  copyDirectLink,
  copyShareLink,
  exportSearchIndexFile,
  formatBytes,
  getCachedDescriptionForPath,
  getCachedTagsForPath,
  getTransport,
  importSearchIndexFile,
  rebootTunnel,
  removeTagFromPath,
  saveDescriptionForPath,
  shareNativeFile,
  state,
} from '../state/store.ts';
import { getViewerById, resolveViewerPlugin } from '../viewers/registry.ts';
import { svgEl } from './icons.ts';

function formatLocalDate(raw: string): string {
  if (!raw) return '--';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleString();
}

export const InspectorDrawer = () => html`
  <aside
    class="${() => `tac-drawer ${state.inspectorDrawerOpen ? 'open' : ''}`}"
    aria-label="File details and diagnostics"
    data-testid="drawer-inspector"
  >
    <div class="tac-drawer-header">
      <span class="tac-pane-title">Details &amp; Diagnostics</span>
      <button
        class="tac-icon-btn"
        aria-label="Close details"
        @click="${() => {
          state.inspectorDrawerOpen = false;
        }}"
      >
        ${svgEl('close', 16)}
      </button>
    </div>

    <div class="tac-drawer-body">
      <div class="tac-card" data-testid="file-details-card">
        <div class="tac-micro-label">File Details</div>
        ${() => {
          const entry = state.entries.find((e) => e.path === state.selectedPath);
          const hit = !entry ? state.searchResults.find((h) => h.path === state.selectedPath) : undefined;
          const tab = state.openTabs.find((t) => t.path === state.activeTabPath);
          const item =
            entry ||
            (hit
              ? {
                  path: hit.path,
                  name: hit.name,
                  isDirectory: hit.isDir,
                  size: hit.size,
                  contentType: hit.mime,
                  lastModified: hit.lastModified,
                  etag: '',
                  depth: 4,
                }
              : undefined) ||
            tab?.meta;
          if (!item) {
            return [
              html`<div style="font-size:13px;color:var(--tac-text-muted);">Select a file or folder to inspect its metadata.</div>`.key('__no_item__'),
            ];
          }
          const isDir = 'isDirectory' in item ? item.isDirectory : false;
          const size = 'size' in item ? item.size : 0;
          const mime = 'contentType' in item ? item.contentType : item.mimeType;
          const accessLabel =
            'access' in item && item.access === 'ro'
              ? 'Read only'
              : 'access' in item && item.access === 'rw'
                ? 'Read & write'
                : 'writable' in item
                  ? item.writable
                    ? 'Read & write'
                    : 'Read only'
                  : 'Taildrive ACL';
          const viewerLabel = isDir
            ? 'Folder'
            : tab && tab.path === item.path
              ? getViewerById(tab.pluginId).label
              : resolveViewerPlugin({
                  path: item.path,
                  name: item.name,
                  size,
                  mimeType: mime,
                  etag: item.etag,
                  lastModified: item.lastModified,
                  writable: false,
                }).label;
          return [
            html`<div style="display:flex;flex-direction:column;gap:8px;">
                <div style="font-weight:600;font-size:14px;word-break:break-word;">${item.name}</div>
                <div class="tac-kv">
                  <span>Type</span><span>${viewerLabel}</span>
                  <span>Path</span><span class="tac-mono">${item.path}</span>
                  <span>Size</span><span class="tac-mono">${isDir ? '--' : `${formatBytes(size)} (${size.toLocaleString()} B)`}</span>
                  <span>Modified</span><span>${formatLocalDate(item.lastModified)}</span>
                  <span>Access</span><span>${accessLabel}</span>
                  <span>MIME</span><span class="tac-mono">${mime || '--'}</span>
                  <span>ETag</span><span class="tac-mono">${item.etag || '--'}</span>
                </div>
                <div class="tac-row" style="margin-top:4px;">
                  <button
                    class="tac-btn tac-btn-xs"
                    data-testid="btn-inspector-copy-link"
                    @click="${() => void copyShareLink(item.path)}"
                  >
                    ${svgEl('copy', 13)}
                    <span>Copy Link</span>
                  </button>
                  <button
                    class="tac-btn tac-btn-xs"
                    title="Copy direct Taildrive URL (http://100.100.100.100:8080/...)"
                    data-testid="btn-inspector-copy-direct-link"
                    @click="${() => void copyDirectLink(item.path)}"
                  >
                    ${svgEl('externalLink', 13)}
                    <span>Copy Direct Link</span>
                  </button>
                  ${isDir
                    ? ''
                    : html`
                        <button
                          class="tac-btn tac-btn-xs primary"
                          data-testid="btn-inspector-share-file"
                          disabled="${() => state.sharingPath === item.path}"
                          @click="${() =>
                            void shareNativeFile({
                              path: item.path,
                              name: item.name,
                              size,
                              mimeType: mime,
                            })}"
                        >
                          ${svgEl('share', 13)}
                          <span>
                            ${() =>
                              state.sharingPath === item.path
                                ? 'Preparing...'
                                : state.readyShareFilePath === item.path
                                  ? 'Tap to Share Ready File'
                                  : 'Share File'}
                          </span>
                        </button>
                        <button
                          class="tac-btn tac-btn-xs"
                          @click="${() => {
                            const tr = getTransport();
                            if (tr) window.open(tr.getStreamUrl(item.path, { download: true }), '_blank');
                          }}"
                        >
                          ${svgEl('download', 13)}
                          <span>Download</span>
                        </button>
                      `}
                </div>
                <div class="tac-desc-editor" data-testid="inspector-description">
                  <div class="tac-micro-label">${svgEl('text', 11)} Description</div>
                  <form
                    class="tac-desc-form"
                    @submit="${(e: Event) => {
                      e.preventDefault();
                      const ta = (e.currentTarget as HTMLFormElement).querySelector('textarea');
                      void saveDescriptionForPath(item.path, ta?.value ?? '', {
                        path: item.path,
                        name: item.name,
                        size,
                        contentType: mime,
                        lastModified: item.lastModified,
                        isDirectory: isDir,
                      });
                    }}"
                  >
                    <textarea
                      class="tac-input tac-desc-textarea"
                      rows="3"
                      data-testid="input-inspector-description"
                      placeholder="Add a searchable description..."
                    >${() => getCachedDescriptionForPath(item.path)}</textarea>
                    <div class="tac-row" style="justify-content:flex-end;">
                      <button type="submit" class="tac-btn tac-btn-xs" data-testid="btn-inspector-save-description">Save Description</button>
                    </div>
                  </form>
                </div>
                <div class="tac-tags-editor" data-testid="inspector-tags">
                  <div class="tac-micro-label">${svgEl('tag', 11)} Tags</div>
                  <div class="tac-tags-list">
                    ${() => {
                      const tags = getCachedTagsForPath(item.path);
                      return tags.length === 0
                        ? [html`<span class="tac-tag-empty">No tags yet.</span>`.key('__no_tag__')]
                        : tags.map((tg) =>
                            html`<button
                                type="button"
                                class="tac-tag-chip active"
                                data-testid="${`inspector-tag-${tg}`}"
                                title="Remove tag"
                                @click="${() => void removeTagFromPath(item.path, tg)}"
                              >#${tg} ×</button>`.key(tg),
                          );
                    }}
                  </div>
                  <form
                    class="tac-tag-form"
                    @submit="${(e: Event) => {
                      e.preventDefault();
                      void addTagToPath(item.path, state.tagInputValue, {
                        path: item.path,
                        name: item.name,
                        size,
                        contentType: mime,
                        lastModified: item.lastModified,
                        isDirectory: isDir,
                      });
                    }}"
                  >
                    <input
                      type="text"
                      class="tac-input tac-tag-input"
                      data-testid="input-add-tag"
                      placeholder="Add tag..."
                      value="${() => state.tagInputValue}"
                      @input="${(e: Event) => {
                        state.tagInputValue = (e.target as HTMLInputElement).value;
                      }}"
                    />
                    <button type="submit" class="tac-btn tac-btn-xs" data-testid="btn-add-tag">Add</button>
                  </form>
                </div>
              </div>`.key(item.path),
          ];
        }}
      </div>

      <div class="tac-card">
        <div class="tac-micro-label">Search Index</div>
        <div class="tac-kv tac-mono">
          <span>Files</span><span>${() => state.indexFileCount.toLocaleString()}</span>
          <span>Folders</span><span>${() => state.indexFolderCount.toLocaleString()}</span>
          <span>Content size</span><span>${() => (state.indexContentBytes > 0 ? formatBytes(state.indexContentBytes) : '--')}</span>
          <span>Tags</span><span>${() => (state.indexTagCount > 0 ? `${state.indexTagCount} (${state.indexTaggedItemCount})` : '0')}</span>
          <span>Descriptions</span><span>${() => state.indexDescribedCount.toLocaleString()}</span>
          <span>Index storage</span><span>${() => (state.indexByteLength > 0 ? formatBytes(state.indexByteLength) : '--')}</span>
          <span>Updated</span><span>${() => (state.indexLastUpdated ? formatLocalDate(new Date(state.indexLastUpdated).toISOString()) : 'Never')}</span>
        </div>
        <div class="tac-row" style="margin-top:6px;flex-wrap:wrap;gap:6px;">
          <button
            class="tac-btn tac-btn-xs primary"
            disabled="${() => state.indexing || (!state.quad100Ok && state.mode !== 'mock')}"
            @click="${() => {
              if (state.selectedIndexShares.length === 0) {
                state.inspectorDrawerOpen = false;
                state.connectionDrawerOpen = true;
              } else {
                void buildFullSearchIndex();
              }
            }}"
          >
            ${svgEl('database', 13)}
            <span>${() => (state.indexing ? 'Indexing...' : state.selectedIndexShares.length === 0 ? 'Choose Shares' : 'Rebuild Index')}</span>
          </button>
          <button
            class="tac-btn tac-btn-xs danger"
            disabled="${() => state.indexing || state.indexTotalItems === 0}"
            @click="${() => void clearLocalSearchIndex(true)}"
          >
            <span>Clear Index</span>
          </button>
          <button
            class="tac-btn tac-btn-xs"
            data-testid="btn-inspector-export-index"
            disabled="${() => state.indexing || (state.indexTotalItems === 0 && state.indexTagCount === 0 && state.indexDescribedCount === 0)}"
            @click="${() => void exportSearchIndexFile()}"
          >
            ${svgEl('download', 12)}
            <span>Export</span>
          </button>
          <label
            class="tac-btn tac-btn-xs"
            data-testid="btn-inspector-import-index"
            style="cursor:pointer;"
          >
            ${svgEl('upload', 12)}
            <span>Import</span>
            <input
              type="file"
              accept=".tbidx,.tailbox-index,.db,.sqlite,.bin"
              data-testid="input-inspector-import-index"
              style="display:none;"
              @change="${(e: Event) => {
                const input = e.target as HTMLInputElement;
                const file = input.files?.[0];
                input.value = '';
                if (file) void importSearchIndexFile(file);
              }}"
            />
          </label>
        </div>
      </div>

      <div class="tac-card">
        <div class="tac-micro-label">Connection Diagnostics</div>
        <div class="tac-kv tac-mono">
          <span>coi</span><span>${() => (state.crossOriginIsolated ? 'isolated' : 'missing')}</span>
          <span>sw</span><span>${() => state.swStatus}</span>
          <span>outer</span><span>${() => `${state.outerState}${state.outerIp ? ` (${state.outerIp})` : ''}`}</span>
          <span>inner</span><span>${() => (state.quad100Ok ? `OK (${state.quad100Status})` : state.innerState)}</span>
          <span>vsock</span><span>${() => state.vsockTransport || '--'}</span>
          <span>kernel</span><span>${() => state.kernelRelease || '--'}</span>
          <span>strategy</span><span>${() => state.innerStrategy || state.strategy}</span>
          <span>caps</span><span>${() => `tun=${state.hasDevNetTun} rule=${state.hasIpRule} ns=${state.hasNetNs}`}</span>
        </div>
        <button
          class="tac-btn danger"
          data-testid="btn-reboot-tunnel"
          style="margin-top:4px;"
          disabled="${() => state.mode === 'mock'}"
          @click="${() => void rebootTunnel()}"
        >
          ${svgEl('refresh', 14)}
          <span>Reboot Tailscale Tunnel</span>
        </button>
      </div>

      <div class="tac-card">
        <div class="tac-micro-label">Transfer Queue</div>
        ${() =>
          state.transfers.length === 0
            ? [html`<div class="tac-mono" style="color:var(--tac-text-muted);">No transfers.</div>`.key('__empty__')]
            : state.transfers.map((tx) => {
                const live = () => state.transfers.find((t) => t.id === tx.id) ?? tx;
                return html`
                  <div class="tac-transfer-row tac-mono">
                    <span class="tac-truncate">${() => live().name}</span>
                    <span>${() => {
                      const t = live();
                      return t.status === 'uploading'
                        ? `${Math.round((t.bytesSent / Math.max(1, t.totalBytes)) * 100)}%`
                        : t.status;
                    }}</span>
                    ${() =>
                      live().status === 'uploading'
                        ? html`<button class="tac-btn tac-btn-xs danger" @click="${() => cancelTransfer(tx.id)}">Cancel</button>`
                        : ''}
                  </div>
                `.key(tx.id);
              })}
      </div>

      <div class="tac-card">
        <div class="tac-micro-label">Diagnostic Log</div>
        <div class="tac-log">${() => state.logs.join('\n') || 'Idle.'}</div>
      </div>

      <div class="tac-card" style="font-size:12px;color:var(--tac-text-secondary);">
        <div class="tac-micro-label">Licensing</div>
        <div>
          Tailbox first-party code is licensed under HL3. Runtime Wasm and Linux guest components remain under their own upstream licenses (including GPL-2.0).
        </div>
        <a
          class="tac-link"
          href="${`${import.meta.env.BASE_URL}THIRD-PARTY-LICENSES.md`}"
          target="_blank"
          rel="noreferrer"
        >
          Open-Source &amp; GPL-2.0 Notices →
        </a>
      </div>
    </div>
  </aside>
`;
