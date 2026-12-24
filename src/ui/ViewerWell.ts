import { html } from '@arrow-js/core';
import {
  addTagToPath,
  closeTab,
  copyDirectLink,
  copyShareLink,
  createFileBridge,
  formatBytes,
  getCachedDescriptionForPath,
  getCachedTagsForPath,
  getTransport,
  navigateTo,
  openDeepLink,
  openFileTab,
  removeTagFromPath,
  saveDescriptionForPath,
  shareNativeFile,
  state,
  switchTabPlugin,
} from '../state/store.ts';
import { getViewerById, resolveViewerPlugin, VIEWER_PLUGINS } from '../viewers/registry.ts';
import { iconForEntry, svgEl } from './icons.ts';

function formatLocalDate(raw: string): string {
  if (!raw) return '--';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleString();
}

let activeCleanup: (() => void) | null = null;
let mountedKey = '';

function syncViewerMount(host: HTMLElement | null): void {
  if (!host) return;
  const tab = state.openTabs.find((t) => t.path === state.activeTabPath);
  const nextKey = tab ? `${tab.path}::${tab.pluginId}` : '';
  if (nextKey === mountedKey) return;

  activeCleanup?.();
  activeCleanup = null;
  mountedKey = nextKey;

  if (!tab) {
    host.replaceChildren();
    return;
  }

  const plugin = getViewerById(tab.pluginId);
  const bridge = createFileBridge(tab.meta);
  activeCleanup = plugin.mount(host, {
    meta: tab.meta,
    bridge,
  });
  requestAnimationFrame(() => {
    document.querySelector('.tac-tab.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  });
}

export const ViewerWell = () => html`
  <section class="tac-viewer-well" aria-label="File Viewer">
    <div class="tac-tabstrip" role="tablist">
      <div class="tac-tabs-scroll">
        ${() =>
          state.openTabs.map((tab) =>
            html`
              <div
                class="${() => `tac-tab ${state.activeTabPath === tab.path ? 'active' : ''}`}"
                role="tab"
                aria-selected="${() => String(state.activeTabPath === tab.path)}"
                data-testid="${`tab-${tab.name}`}"
                @click="${() => {
                  state.activeTabPath = tab.path;
                }}"
              >
                <span class="tac-mono tac-tab-name" title="${tab.name}">${tab.name}</span>
                <button
                  class="tac-tab-close"
                  aria-label="Close tab"
                  @click="${(e: Event) => {
                    e.stopPropagation();
                    closeTab(tab.path);
                  }}"
                >
                  ${svgEl('close', 12)}
                </button>
              </div>
            `.key(tab.path),
          )}
      </div>

      <div class="tac-tab-actions">
        <div
          style="${() => (state.activeTabPath ? 'display:inline-flex;align-items:center;gap:6px;' : 'display:none;')}"
        >
          <select
            class="tac-select tac-select-compact"
            aria-label="Viewer plugin"
            data-testid="select-viewer-plugin"
            value="${() => state.openTabs.find((t) => t.path === state.activeTabPath)?.pluginId ?? ''}"
            @change="${(e: Event) => {
              const path = state.activeTabPath;
              if (path) switchTabPlugin(path, (e.target as HTMLSelectElement).value);
            }}"
          >
            ${VIEWER_PLUGINS.map((p) =>
              html`<option
                value="${p.id}"
                selected="${() => (state.openTabs.find((t) => t.path === state.activeTabPath)?.pluginId ?? '') === p.id}"
              >${p.label}</option>`.key(p.id),
            )}
          </select>
          <button
            class="tac-icon-btn"
            title="Share file via OS share sheet"
            data-testid="btn-viewer-share-file"
            disabled="${() => state.sharingPath === state.activeTabPath && Boolean(state.activeTabPath)}"
            @click="${() => {
              const tab = state.openTabs.find((t) => t.path === state.activeTabPath);
              if (tab) {
                void shareNativeFile({
                  path: tab.meta.path,
                  name: tab.meta.name,
                  size: tab.meta.size,
                  mimeType: tab.meta.mimeType,
                });
              }
            }}"
          >
            ${svgEl('share', 14)}
          </button>
          <button
            class="tac-icon-btn"
            title="Copy Tailbox share link"
            data-testid="btn-copy-file-link"
            @click="${() => {
              if (state.activeTabPath) void copyShareLink(state.activeTabPath);
            }}"
          >
            ${svgEl('copy', 14)}
          </button>
          <button
            class="tac-icon-btn"
            title="Copy direct Taildrive URL (100.100.100.100:8080)"
            data-testid="btn-copy-file-direct-link"
            @click="${() => {
              if (state.activeTabPath) void copyDirectLink(state.activeTabPath);
            }}"
          >
            ${svgEl('externalLink', 14)}
          </button>
          <button
            class="tac-icon-btn"
            title="File details"
            data-testid="btn-viewer-info"
            @click="${() => {
              state.inspectorDrawerOpen = true;
            }}"
          >
            ${svgEl('info', 14)}
          </button>
          <button
            class="tac-icon-btn"
            title="Download file"
            @click="${() => {
              const tr = getTransport();
              const path = state.activeTabPath;
              if (tr && path) window.open(tr.getStreamUrl(path, { download: true }), '_blank');
            }}"
          >
            ${svgEl('download', 14)}
          </button>
        </div>
        <button
          class="tac-icon-btn"
          data-testid="btn-toggle-maximize"
          title="Maximize / restore viewer"
          @click="${() => {
            state.viewerMaximized = !state.viewerMaximized;
          }}"
        >
          ${() => svgEl(state.viewerMaximized ? 'minimize' : 'maximize', 14)}
        </button>
      </div>
    </div>

    <div class="tac-viewer-body" data-testid="viewer-body">
      <div
        class="tac-side-meta-wrap"
        style="${() => (!state.activeTabPath ? 'display:flex;' : 'display:none;')}"
      >
        ${() => {
          const inViewEntry = state.entries.find((e) => e.path === state.selectedPath);
          const hit = !inViewEntry ? state.searchResults.find((h) => h.path === state.selectedPath) : undefined;
          const entry =
            inViewEntry ||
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
              : undefined);
          if (!entry) {
            return [
              html`<div class="tac-empty-viewer">${svgEl('folderOpen', 28)}<div class="tac-empty-viewer-title">Select a file to inspect</div><div class="tac-empty-viewer-sub">Tap a file to view its details before loading a preview.</div></div>`.key('__empty_side_meta__'),
            ];
          }
          const isDir = entry.isDirectory;
          const accessLabel =
            entry.access === 'ro'
              ? 'Read only'
              : entry.access === 'rw'
                ? 'Read & write'
                : 'Taildrive ACL';
          const viewerLabel = isDir
            ? 'Folder'
            : resolveViewerPlugin({
                path: entry.path,
                name: entry.name,
                size: entry.size,
                mimeType: entry.contentType,
                etag: entry.etag,
                lastModified: entry.lastModified,
                writable: entry.access === 'rw',
              }).label;
          return [
            html`<div class="tac-card tac-side-meta-card" data-testid="side-file-metadata">
                <div class="tac-row" style="justify-content:space-between;align-items:center;">
                  <button
                    type="button"
                    class="tac-btn tac-btn-xs tac-only-mobile"
                    data-testid="btn-mobile-back-files"
                    @click="${() => {
                      state.mobilePane = 'files';
                    }}"
                  >← Files</button>
                </div>
                <div style="display:flex;align-items:flex-start;gap:12px;">
                  <div style="padding-top:2px;">
                    ${svgEl(
                      iconForEntry(entry.name, isDir, entry.depth),
                      22,
                      isDir ? 'tac-dir-icon' : 'tac-file-icon',
                    )}
                  </div>
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:600;font-size:15px;word-break:break-word;color:var(--tac-text-primary);">
                      ${entry.name}
                    </div>
                    <div style="font-size:12px;color:var(--tac-text-muted);margin-top:2px;">
                      ${isDir ? 'Open folder to browse' : 'Tap Open Preview to load file'}
                    </div>
                  </div>
                </div>
                <div class="tac-kv" style="margin-top:4px;">
                  <span>Type</span><span>${viewerLabel}</span>
                  <span>Size</span><span class="tac-mono">${isDir ? '--' : `${formatBytes(entry.size)} (${entry.size.toLocaleString()} B)`}</span>
                  <span>Modified</span><span>${formatLocalDate(entry.lastModified)}</span>
                  <span>Access</span><span>${accessLabel}</span>
                  <span>MIME</span><span class="tac-mono">${entry.contentType || '--'}</span>
                  <span>Path</span><span class="tac-mono">${entry.path}</span>
                  <span>ETag</span><span class="tac-mono">${entry.etag || '--'}</span>
                </div>
                <div class="tac-row" style="margin-top:6px;">
                  ${isDir
                    ? html`
                        <button
                          class="tac-btn tac-btn-xs primary"
                          data-testid="btn-side-open"
                          @click="${() => void navigateTo(entry.path)}"
                        >
                          ${svgEl('folderOpen', 13)}
                          <span>Open Folder</span>
                        </button>
                      `
                    : html`
                        <button
                          class="tac-btn tac-btn-xs primary"
                          data-testid="btn-side-open"
                          @click="${() => {
                            if (inViewEntry) openFileTab(inViewEntry);
                            else void openDeepLink(entry.path);
                          }}"
                        >
                          ${svgEl('text', 13)}
                          <span>Open Preview</span>
                        </button>
                      `}
                  <button
                    class="tac-btn tac-btn-xs"
                    data-testid="btn-side-copy-link"
                    @click="${() => void copyShareLink(entry.path)}"
                  >
                    ${svgEl('copy', 13)}
                    <span>Copy Link</span>
                  </button>
                  <button
                    class="tac-btn tac-btn-xs"
                    title="Copy direct Taildrive URL (http://100.100.100.100:8080/...)"
                    data-testid="btn-side-copy-direct-link"
                    @click="${() => void copyDirectLink(entry.path)}"
                  >
                    ${svgEl('externalLink', 13)}
                    <span>Copy Direct Link</span>
                  </button>
                  ${isDir
                    ? ''
                    : html`
                        <button
                          class="tac-btn tac-btn-xs primary"
                          data-testid="btn-side-share-file"
                          disabled="${() => state.sharingPath === entry.path}"
                          @click="${() =>
                            void shareNativeFile({
                              path: entry.path,
                              name: entry.name,
                              size: entry.size,
                              mimeType: entry.contentType,
                            })}"
                        >
                          ${svgEl('share', 13)}
                          <span>
                            ${() =>
                              state.sharingPath === entry.path
                                ? 'Preparing...'
                                : state.readyShareFilePath === entry.path
                                  ? 'Tap to Share'
                                  : 'Share File'}
                          </span>
                        </button>
                        <button
                          class="tac-btn tac-btn-xs"
                          @click="${() => {
                            const tr = getTransport();
                            if (tr) window.open(tr.getStreamUrl(entry.path, { download: true }), '_blank');
                          }}"
                        >
                          ${svgEl('download', 13)}
                          <span>Download</span>
                        </button>
                      `}
                </div>
                <div class="tac-desc-editor" data-testid="side-description">
                  <div class="tac-micro-label">${svgEl('text', 11)} Description</div>
                  <form
                    class="tac-desc-form"
                    @submit="${(e: Event) => {
                      e.preventDefault();
                      const ta = (e.currentTarget as HTMLFormElement).querySelector('textarea');
                      void saveDescriptionForPath(entry.path, ta?.value ?? '', entry);
                    }}"
                  >
                    <textarea
                      class="tac-input tac-desc-textarea"
                      rows="3"
                      data-testid="input-side-description"
                      placeholder="Add a searchable description..."
                    >${() => getCachedDescriptionForPath(entry.path)}</textarea>
                    <div class="tac-row" style="justify-content:flex-end;">
                      <button type="submit" class="tac-btn tac-btn-xs" data-testid="btn-side-save-description">Save Description</button>
                    </div>
                  </form>
                </div>
                <div class="tac-tags-editor" data-testid="side-tags">
                  <div class="tac-micro-label">${svgEl('tag', 11)} Tags</div>
                  <div class="tac-tags-list">
                    ${() => {
                      const tags = getCachedTagsForPath(entry.path);
                      return tags.length === 0
                        ? [html`<span class="tac-tag-empty">No tags yet.</span>`.key('__no_tag__')]
                        : tags.map((tg) =>
                            html`<button
                                type="button"
                                class="tac-tag-chip active"
                                title="Remove tag"
                                @click="${() => void removeTagFromPath(entry.path, tg)}"
                              >#${tg} ×</button>`.key(tg),
                          );
                    }}
                  </div>
                  <form
                    class="tac-tag-form"
                    @submit="${(e: Event) => {
                      e.preventDefault();
                      void addTagToPath(entry.path, state.tagInputValue, entry);
                    }}"
                  >
                    <input
                      type="text"
                      class="tac-input tac-tag-input"
                      placeholder="Add tag..."
                      value="${() => state.tagInputValue}"
                      @input="${(e: Event) => {
                        state.tagInputValue = (e.target as HTMLInputElement).value;
                      }}"
                    />
                    <button type="submit" class="tac-btn tac-btn-xs">Add</button>
                  </form>
                </div>
              </div>`.key(entry.path),
          ];
        }}
      </div>
      <div
        class="tac-viewer-host"
        id="tac-viewer-host"
        style="${() => (state.activeTabPath ? 'display:flex;' : 'display:none;')}"
      ></div>
    </div>
  </section>
`;

export function bindViewerHostLoop(): void {
  const getHost = () => document.getElementById('tac-viewer-host');
  state.$on('activeTabPath', () => syncViewerMount(getHost()));
  state.$on('openTabs', () => syncViewerMount(getHost()));
}
