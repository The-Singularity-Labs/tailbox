import { html, type ArrowTemplate } from '@arrow-js/core';
import {
  cancelLoadAllThumbnails,
  clearActiveTagFilters,
  copyShareLink,
  createFolder,
  deleteEntry,
  filteredEntries,
  formatBytes,
  getEntryThumbUrl,
  getTransport,
  hasEntryThumbFailed,
  isEntryThumbLoading,
  isSearchActive,
  loadAllFolderThumbnails,
  loadSingleThumbnail,
  matchingTagSuggestions,
  navigateTo,
  navigateUp,
  openDeepLink,
  openExitNodePicker,
  openFileTab,
  renameEntry,
  runUnifiedSearch,
  setViewMode,
  shareNativeFile,
  state,
  toggleActiveTagFilter,
  uncachedThumbEntries,
  unifiedSearchResults,
  uploadFiles,
  type UnifiedSearchResult,
} from '../state/store.ts';
import {
  getEntryExt,
  isPreviewableThumbEntry,
  LEGACY_VIDEO_EXTS,
  WEB_VIDEO_EXTS,
} from '../storage/thumbs.ts';
import { pathDepth } from '../transport/webdav.ts';
import type { TaildriveEntry } from '../transport/types.ts';
import { iconForEntry, svgEl } from './icons.ts';
import { wipeoutScanCardTemplate, wipeoutScanRowTemplate, wipeoutScanStripTemplate } from './WipeoutSvg.ts';

function breadcrumbSegments(): Array<{ label: string; path: string }> {
  const segs = state.currentPath.split('/').filter(Boolean);
  const out: Array<{ label: string; path: string }> = [{ label: 'root', path: '/' }];
  let acc = '/';
  for (const s of segs) {
    acc += s + '/';
    out.push({ label: s, path: acc });
  }
  return out;
}

function toggleSort(field: 'name' | 'size' | 'lastModified'): void {
  if (state.sortField === field) {
    state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
  } else {
    state.sortField = field;
    state.sortDir = 'asc';
  }
}

function handleTableKeydown(e: Event): void {
  const ke = e as KeyboardEvent;
  const searching = isSearchActive();
  const searchRows = searching ? unifiedSearchResults() : [];
  const fileRows = searching ? [] : filteredEntries();
  const count = searching ? searchRows.length : fileRows.length;
  if (count === 0 && ke.key !== 'Backspace') return;

  const selectAt = (idx: number): void => {
    state.focusedIndex = idx;
    state.selectedPath = searching ? searchRows[idx].path : fileRows[idx].path;
  };

  switch (ke.key) {
    case 'ArrowRight': {
      if (state.viewMode !== 'grid') return;
      ke.preventDefault();
      selectAt(Math.min(count - 1, state.focusedIndex + 1));
      break;
    }
    case 'ArrowLeft': {
      if (state.viewMode !== 'grid') return;
      ke.preventDefault();
      selectAt(Math.max(0, state.focusedIndex - 1));
      break;
    }
    case 'ArrowDown': {
      ke.preventDefault();
      selectAt(Math.min(count - 1, state.focusedIndex + 1));
      break;
    }
    case 'ArrowUp': {
      ke.preventDefault();
      if (ke.altKey) {
        void navigateUp();
        return;
      }
      selectAt(Math.max(0, state.focusedIndex - 1));
      break;
    }
    case 'Home': {
      ke.preventDefault();
      selectAt(0);
      break;
    }
    case 'End': {
      ke.preventDefault();
      selectAt(count - 1);
      break;
    }
    case 'Enter': {
      ke.preventDefault();
      if (searching) {
        const res = searchRows[state.focusedIndex];
        if (!res) return;
        if (res.inCurrentFolder && res.entry) {
          if (res.entry.isDirectory) void navigateTo(res.entry.path);
          else openFileTab(res.entry);
        } else {
          void openDeepLink(res.path);
        }
        return;
      }
      const item = fileRows[state.focusedIndex];
      if (!item) return;
      if (item.isDirectory) void navigateTo(item.path);
      else openFileTab(item);
      break;
    }
    case ' ': {
      ke.preventDefault();
      if (searching) {
        const res = searchRows[state.focusedIndex];
        if (!res) return;
        if (res.inCurrentFolder && res.entry) {
          if (!res.entry.isDirectory) openFileTab(res.entry);
        } else if (!res.isDirectory) {
          void openDeepLink(res.path);
        }
        return;
      }
      const item = fileRows[state.focusedIndex];
      if (item && !item.isDirectory) openFileTab(item);
      break;
    }
    case 'Backspace': {
      if ((ke.target as HTMLElement)?.tagName === 'INPUT') return;
      ke.preventDefault();
      void navigateUp();
      break;
    }
    case 'Delete': {
      if (state.selectedPath && pathDepth(state.selectedPath) > 3) {
        ke.preventDefault();
        state.dialogTarget = state.selectedPath;
        state.activeDialog = 'delete';
      }
      break;
    }
  }
}

function syncRowSelectionClasses(): void {
  if (typeof document === 'undefined') return;
  const nodes = document.querySelectorAll<HTMLElement>(
    '[data-testid="file-table-wrap"] .tac-file-row, [data-testid="file-table-wrap"] .tac-grid-card',
  );
  for (const el of nodes) {
    el.classList.toggle('selected', el.dataset.path === state.selectedPath);
    el.classList.toggle('focused', Number(el.dataset.rowIdx) === state.focusedIndex);
  }
}

function syncTagChipClasses(): void {
  if (typeof document === 'undefined') return;
  const nodes = document.querySelectorAll<HTMLElement>('[data-testid="tag-filter-bar"] [data-tag]');
  for (const el of nodes) {
    el.classList.toggle('active', state.activeTagFilters.includes(el.dataset.tag || ''));
  }
}

function syncTagSuggestionClasses(): void {
  if (typeof document === 'undefined') return;
  const nodes = document.querySelectorAll<HTMLElement>('[data-testid="tag-typeahead-menu"] [data-suggestion-idx]');
  for (const el of nodes) {
    el.classList.toggle('active', Number(el.dataset.suggestionIdx) === state.tagTypeaheadIndex);
  }
}

state.$on('selectedPath', syncRowSelectionClasses);
state.$on('focusedIndex', syncRowSelectionClasses);
state.$on('activeTagFilters', syncTagChipClasses);
state.$on('tagTypeaheadIndex', syncTagSuggestionClasses);

function renderEntryRow(entry: TaildriveEntry, idx: number): ArrowTemplate {
  return html`<tr
      class="${`tac-file-row ${state.selectedPath === entry.path ? 'selected' : ''} ${state.focusedIndex === idx ? 'focused' : ''}`}"
      data-path="${entry.path}"
      data-row-idx="${String(idx)}"
      data-testid="${`row-${entry.name}`}"
      @click="${() => {
        state.focusedIndex = idx;
        state.selectedPath = entry.path;
        state.activeTabPath = '';
        if (typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches) {
          if (entry.isDirectory) void navigateTo(entry.path);
          else state.mobilePane = 'viewer';
        }
      }}"
      @dblclick="${() => {
        if (entry.isDirectory) void navigateTo(entry.path);
        else openFileTab(entry);
      }}"
    >
      <td class="tac-cell-name">
        ${svgEl(iconForEntry(entry.name, entry.isDirectory, entry.depth), 16, entry.isDirectory ? 'tac-dir-icon' : 'tac-file-icon')}
        <span class="tac-truncate">${entry.name}</span>
        ${entry.access === 'ro'
          ? html`<wa-badge variant="warning" class="tac-access-badge">RO</wa-badge>`
          : entry.access === 'rw' && entry.depth === 3
            ? html`<wa-badge variant="success" class="tac-access-badge">RW</wa-badge>`
            : ''}
      </td>
      <td class="tac-mono tac-cell-size">${entry.isDirectory ? '--' : formatBytes(entry.size)}</td>
      <td class="tac-mono tac-cell-date">${entry.lastModified ? entry.lastModified.replace(/ GMT$/, '') : '--'}</td>
      <td class="tac-cell-actions">
        <div style="display:inline-flex;align-items:center;gap:2px;">
          ${!entry.isDirectory
            ? html`<button
                class="tac-icon-btn"
                title="File details"
                data-testid="${`btn-info-${entry.name}`}"
                @click="${(e: Event) => {
                  e.stopPropagation();
                  state.focusedIndex = idx;
                  state.selectedPath = entry.path;
                  state.inspectorDrawerOpen = true;
                }}"
              >
                ${svgEl('info', 12)}
              </button>`
            : ''}
          <button
            class="${entry.isDirectory ? 'tac-icon-btn' : 'tac-icon-btn tac-hide-narrow'}"
            title="Copy share link"
            data-testid="${`btn-copy-link-${entry.name}`}"
            @click="${(e: Event) => {
              e.stopPropagation();
              void copyShareLink(entry.path);
            }}"
          >
            ${svgEl('copy', 12)}
          </button>
          ${!entry.isDirectory
            ? html`<button
                class="tac-icon-btn"
                title="Share file via OS"
                data-testid="${`btn-share-${entry.name}`}"
                @click="${(e: Event) => {
                  e.stopPropagation();
                  void shareNativeFile({
                    path: entry.path,
                    name: entry.name,
                    size: entry.size,
                    mimeType: entry.contentType,
                  });
                }}"
              >
                ${svgEl('share', 12)}
              </button>`
            : ''}
          ${entry.isDirectory
            ? html`<button
                class="tac-icon-btn"
                title="Open"
                @click="${(e: Event) => {
                  e.stopPropagation();
                  void navigateTo(entry.path);
                }}"
              >
                ${svgEl('chevronRight', 13)}
              </button>`
            : html`<button
                class="tac-icon-btn"
                title="Download"
                @click="${(e: Event) => {
                  e.stopPropagation();
                  const tr = getTransport();
                  if (tr) window.open(tr.getStreamUrl(entry.path, { download: true }), '_blank');
                }}"
              >
                ${svgEl('download', 13)}
              </button>`}
        </div>
      </td>
    </tr>`.key(entry.path);
}

function renderGridCard(entry: TaildriveEntry, idx: number): ArrowTemplate {
  const ext = getEntryExt(entry);
  const isPreviewable = isPreviewableThumbEntry(entry);
  const isVideo = !entry.isDirectory && (WEB_VIDEO_EXTS.has(ext) || LEGACY_VIDEO_EXTS.has(ext));

  return html`<div
      class="${`tac-grid-card ${state.selectedPath === entry.path ? 'selected' : ''} ${state.focusedIndex === idx ? 'focused' : ''}`}"
      data-path="${entry.path}"
      data-row-idx="${String(idx)}"
      data-testid="${`card-${entry.name}`}"
      @click="${() => {
        state.focusedIndex = idx;
        state.selectedPath = entry.path;
        state.activeTabPath = '';
        if (typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches) {
          if (entry.isDirectory) void navigateTo(entry.path);
          else state.mobilePane = 'viewer';
        }
      }}"
      @dblclick="${() => {
        if (entry.isDirectory) void navigateTo(entry.path);
        else openFileTab(entry);
      }}"
    >
      <div class="tac-thumb-stage">
        ${svgEl(
          iconForEntry(entry.name, entry.isDirectory, entry.depth),
          30,
          entry.isDirectory ? 'tac-dir-icon tac-thumb-fallback' : 'tac-file-icon tac-thumb-fallback',
        )}
        ${isPreviewable
          ? html`
              <img
                class="tac-thumb-media loaded"
                decoding="async"
                alt="${entry.name}"
                src="${() => getEntryThumbUrl(entry) || 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA='}"
                style="${() => (getEntryThumbUrl(entry) ? 'display:block;' : 'display:none;')}"
              />
              <button
                type="button"
                class="${() => `tac-thumb-load-btn ${isEntryThumbLoading(entry) ? 'loading' : ''}`}"
                style="${() => (getEntryThumbUrl(entry) ? 'display:none;' : 'display:inline-flex;')}"
                data-testid="${`btn-load-thumb-${entry.name}`}"
                title="Load thumbnail preview"
                disabled="${() => isEntryThumbLoading(entry)}"
                @click="${(e: Event) => {
                  e.stopPropagation();
                  void loadSingleThumbnail(entry);
                }}"
              >
                ${svgEl('eye', 12)}
                <span>${() => (isEntryThumbLoading(entry) ? 'Loading...' : hasEntryThumbFailed(entry) ? 'Retry' : 'Preview')}</span>
              </button>
            `
          : ''}
        ${isVideo
          ? html`<span class="tac-thumb-badge">${svgEl('play', 10)} <span>${ext.toUpperCase() || 'VIDEO'}</span></span>`
          : ''}
        ${entry.access === 'ro'
          ? html`<span class="tac-thumb-access ro">RO</span>`
          : entry.access === 'rw' && entry.depth === 3
            ? html`<span class="tac-thumb-access rw">RW</span>`
            : ''}
      </div>
      <div class="tac-grid-meta">
        <div class="tac-grid-name" title="${entry.name}">${entry.name}</div>
        <div class="tac-grid-sub tac-mono">
          <span>${entry.isDirectory ? 'Folder' : formatBytes(entry.size)}</span>
          <span class="tac-grid-actions">
            <button
              class="tac-icon-btn"
              style="width:22px;height:22px;"
              title="Copy share link"
              @click="${(e: Event) => {
                e.stopPropagation();
                void copyShareLink(entry.path);
              }}"
            >
              ${svgEl('copy', 11)}
            </button>
          </span>
        </div>
      </div>
    </div>`.key(entry.path);
}

export const FileTable = () => html`
  <section
    class="${() => `tac-browser ${state.dragOver ? 'drag-over' : ''}`}"
    aria-label="Directory Browser"
    @dragover="${(e: Event) => {
      e.preventDefault();
      state.dragOver = true;
    }}"
    @dragleave="${(e: Event) => {
      if ((e.currentTarget as HTMLElement).contains((e as DragEvent).relatedTarget as Node)) return;
      state.dragOver = false;
    }}"
    @drop="${(e: Event) => {
      e.preventDefault();
      state.dragOver = false;
      const files = (e as DragEvent).dataTransfer?.files;
      if (files && files.length > 0) void uploadFiles(files);
    }}"
  >
    <div class="tac-browser-top">
      <wa-breadcrumb class="tac-breadcrumb" data-testid="breadcrumbs">
        ${() =>
          breadcrumbSegments().map((seg) =>
            html`
              <wa-breadcrumb-item
                @click="${() => void navigateTo(seg.path)}"
              >
                <span class="tac-mono">${seg.label}</span>
              </wa-breadcrumb-item>
            `.key(seg.path),
          )}
      </wa-breadcrumb>
    </div>

    <div style="${() => (state.loadingDir ? 'display:block;' : 'display:none;')}">
      ${wipeoutScanStripTemplate()}
    </div>

    <div class="tac-toolbar">
      <button
        class="tac-btn tac-btn-xs"
        title="Parent directory (Backspace)"
        data-testid="btn-up"
        disabled="${() => state.currentPath === '/'}"
        @click="${() => void navigateUp()}"
      >
        ${svgEl('arrowUp', 13)}
      </button>

      <label class="tac-btn tac-btn-xs primary" style="cursor:pointer;" data-testid="btn-upload-label">
        ${svgEl('upload', 13)}
        <span>Upload</span>
        <input
          type="file"
          multiple
          data-testid="input-file-upload"
          style="display:none;"
          @change="${(e: Event) => {
            const input = e.target as HTMLInputElement;
            if (input.files && input.files.length > 0) void uploadFiles(input.files);
            input.value = '';
          }}"
        />
      </label>

      <button
        class="tac-btn tac-btn-xs"
        data-testid="btn-mkdir-open"
        disabled="${() => pathDepth(state.currentPath) < 3}"
        @click="${() => {
          state.dialogInput = '';
          state.activeDialog = 'mkdir';
        }}"
      >
        ${svgEl('folderPlus', 13)}
        <span>Folder</span>
      </button>

      <button
        class="tac-btn tac-btn-xs"
        data-testid="btn-rename-open"
        disabled="${() => !state.selectedPath || pathDepth(state.selectedPath) <= 3}"
        @click="${() => {
          const segs = state.selectedPath.split('/').filter(Boolean);
          state.dialogTarget = state.selectedPath;
          state.dialogInput = segs[segs.length - 1] ?? '';
          state.activeDialog = 'rename';
        }}"
      >
        ${svgEl('edit', 13)}
        <span>Rename</span>
      </button>

      <button
        class="tac-btn tac-btn-xs danger"
        data-testid="btn-delete-open"
        disabled="${() => !state.selectedPath || pathDepth(state.selectedPath) <= 3}"
        @click="${() => {
          state.dialogTarget = state.selectedPath;
          state.activeDialog = 'delete';
        }}"
      >
        ${svgEl('trash', 13)}
        <span>Delete</span>
      </button>

      <button
        class="tac-btn tac-btn-xs"
        data-testid="btn-copy-folder-link"
        title="Copy link to this folder"
        @click="${() => void copyShareLink(state.currentPath)}"
      >
        ${svgEl('copy', 13)}
      </button>

      <button
        class="tac-btn tac-btn-xs"
        data-testid="btn-refresh-dir"
        title="Refresh directory"
        @click="${() => void navigateTo(state.currentPath)}"
      >
        ${svgEl('refresh', 13)}
      </button>

      <div style="flex:1;"></div>

      <button
        class="${() => `tac-btn tac-btn-xs ${state.loadingAllThumbs ? 'danger' : ''}`}"
        data-testid="btn-load-all-thumbs"
        title="Load and cache thumbnails for all photos and videos in this folder"
        style="${() => {
          const uncached = uncachedThumbEntries(filteredEntries()).length;
          return state.viewMode === 'grid' && (uncached > 0 || state.loadingAllThumbs)
            ? 'display:inline-flex;'
            : 'display:none;';
        }}"
        @click="${() => {
          if (state.loadingAllThumbs) cancelLoadAllThumbnails();
          else void loadAllFolderThumbnails();
        }}"
      >
        ${svgEl('eye', 12)}
        <span>${() => {
          const uncached = uncachedThumbEntries(filteredEntries()).length;
          return state.loadingAllThumbs ? `Stop (${uncached})` : `Load Previews (${uncached})`;
        }}</span>
      </button>

      <div class="tac-view-toggle" role="group" aria-label="View mode">
        <button
          class="${() => `tac-view-btn ${state.viewMode === 'list' ? 'active' : ''}`}"
          data-testid="btn-view-list"
          title="List view"
          aria-pressed="${() => String(state.viewMode === 'list')}"
          @click="${() => setViewMode('list')}"
        >
          ${svgEl('list', 13)}
        </button>
        <button
          class="${() => `tac-view-btn ${state.viewMode === 'grid' ? 'active' : ''}`}"
          data-testid="btn-view-grid"
          title="Thumbnail grid view"
          aria-pressed="${() => String(state.viewMode === 'grid')}"
          @click="${() => setViewMode('grid')}"
        >
          ${svgEl('grid', 13)}
        </button>
      </div>

      <button
        type="button"
        class="tac-btn tac-btn-xs"
        data-testid="btn-toggle-tag-filter"
        title="Filter by tag"
        @click="${() => {
          state.tagTypeaheadOpen = !state.tagTypeaheadOpen;
          if (state.tagTypeaheadOpen) {
            setTimeout(() => {
              document.getElementById('tac-tag-filter-input')?.focus();
            }, 0);
          }
        }}"
      >
        ${svgEl('tag', 12)}
      </button>

      <div class="tac-filter-wrap">
        ${svgEl('search', 12, 'tac-filter-icon')}
        <input
          id="tac-filter-input"
          data-testid="input-filter"
          class="tac-input tac-filter-input"
          type="search"
          placeholder="Search files, #tag, ext:..."
          value="${() => state.filterQuery}"
          @input="${(e: Event) => {
            state.filterQuery = (e.target as HTMLInputElement).value;
            if (state.focusedIndex !== 0) state.focusedIndex = 0;
            void runUnifiedSearch();
          }}"
        />
      </div>
    </div>

    <div
      class="tac-tag-bar"
      data-testid="tag-filter-bar"
      style="${() => (state.allTags.length > 0 || state.activeTagFilters.length > 0 || state.tagTypeaheadOpen ? 'display:flex;' : 'display:none;')}"
    >
      <div class="tac-tag-typeahead" data-testid="tag-typeahead-wrap">
        <input
          id="tac-tag-filter-input"
          data-testid="input-tag-filter"
          class="tac-input tac-tag-typeahead-input"
          type="text"
          autocomplete="off"
          placeholder="Filter by tag..."
          value="${() => state.tagFilterQuery}"
          @focus="${() => {
            state.tagTypeaheadOpen = true;
            if (state.tagTypeaheadIndex !== 0) state.tagTypeaheadIndex = 0;
          }}"
          @blur="${() => {
            setTimeout(() => {
              state.tagTypeaheadOpen = false;
            }, 140);
          }}"
          @input="${(e: Event) => {
            state.tagFilterQuery = (e.target as HTMLInputElement).value;
            state.tagTypeaheadOpen = true;
            if (state.tagTypeaheadIndex !== 0) state.tagTypeaheadIndex = 0;
          }}"
          @keydown="${(e: Event) => {
            const ke = e as KeyboardEvent;
            const suggestions = matchingTagSuggestions();
            if (ke.key === 'ArrowDown') {
              if (suggestions.length > 0) {
                ke.preventDefault();
                state.tagTypeaheadOpen = true;
                state.tagTypeaheadIndex = (state.tagTypeaheadIndex + 1) % suggestions.length;
              }
            } else if (ke.key === 'ArrowUp') {
              if (suggestions.length > 0) {
                ke.preventDefault();
                state.tagTypeaheadOpen = true;
                state.tagTypeaheadIndex = (state.tagTypeaheadIndex - 1 + suggestions.length) % suggestions.length;
              }
            } else if (ke.key === 'Enter' || ke.key === 'Tab') {
              if (state.tagTypeaheadOpen && suggestions.length > 0) {
                ke.preventDefault();
                const pick = suggestions[Math.min(state.tagTypeaheadIndex, suggestions.length - 1)];
                if (pick) toggleActiveTagFilter(pick.tag);
              }
            } else if (ke.key === 'Escape') {
              state.tagTypeaheadOpen = false;
            } else if (ke.key === 'Backspace' && !state.tagFilterQuery && state.activeTagFilters.length > 0) {
              toggleActiveTagFilter(state.activeTagFilters[state.activeTagFilters.length - 1]);
            }
          }}"
        />
        <div
          class="tac-tag-suggestions"
          role="listbox"
          data-testid="tag-typeahead-menu"
          style="${() => (state.tagTypeaheadOpen && state.allTags.length > 0 ? 'display:flex;' : 'display:none;')}"
        >
          ${() => {
            const suggestions = matchingTagSuggestions();
            if (suggestions.length === 0) {
              return [html`<div class="tac-tag-suggestion-empty">No matching tags</div>`.key('__no_tag_match__')];
            }
            return suggestions.map((t, idx) =>
              html`<button type="button" role="option" class="${`tac-tag-suggestion ${idx === state.tagTypeaheadIndex ? 'active' : ''}`}" data-suggestion-idx="${String(idx)}" data-testid="${`tag-suggestion-${t.tag}`}" @mousedown="${(e: Event) => {
                e.preventDefault();
                toggleActiveTagFilter(t.tag);
              }}"><span>#${t.tag}</span><span class="tac-tag-count">${t.count}</span></button>`.key(`sug:${t.tag}`),
            );
          }}
        </div>
      </div>

      ${() =>
        state.allTags.map((t) =>
          html`<button
              type="button"
              class="${`tac-tag-chip ${state.activeTagFilters.includes(t.tag) ? 'active' : ''}`}"
              data-tag="${t.tag}"
              data-testid="${`tag-chip-${t.tag}`}"
              @click="${() => toggleActiveTagFilter(t.tag)}"
            >#${t.tag} <span class="tac-tag-count">${t.count}</span></button>`.key(t.tag),
        )}
      <button
        type="button"
        class="tac-tag-chip clear"
        data-testid="btn-clear-tag-filter"
        style="${() => (state.activeTagFilters.length > 0 ? 'display:inline-flex;' : 'display:none;')}"
        @click="${() => clearActiveTagFilters()}"
      >Clear ×</button>
    </div>

    <div
      class="tac-banner warn"
      data-testid="banner-exit-offline"
      style="${() => (state.outerState === 'running' && !state.outerExitUsable ? 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;' : 'display:none;')}"
    >
      <span>${() => `Home device ${state.exitNode ? `(${state.exitNode}) ` : ''}is unavailable${state.outerExitReason ? `: ${state.outerExitReason}` : ''}.`}</span>
      <button
        type="button"
        class="tac-btn tac-btn-xs primary"
        data-testid="btn-banner-switch-exit"
        @click="${() => openExitNodePicker()}"
      >Choose another device</button>
    </div>

    ${() =>
      state.indexing
        ? html`<div class="tac-banner warn" data-testid="banner-indexing">${() => state.indexingProgress || 'Scanning shares for search index...'}</div>`
        : ''}

    ${() =>
      state.lastError
        ? html`<div class="tac-banner err" data-testid="banner-error">${state.lastError}</div>`
        : ''}
    ${() =>
      state.lastSuccess
        ? html`<div class="tac-banner ok" data-testid="banner-ok">${state.lastSuccess}</div>`
        : ''}

    <div
      class="tac-table-scroll"
      tabindex="0"
      data-testid="file-table-wrap"
      @keydown="${handleTableKeydown}"
    >
      <table
        class="tac-table"
        data-testid="entry-table"
        style="${() => (state.viewMode === 'list' ? '' : 'display:none;')}"
      >
        <thead>
          <tr>
            <th class="tac-sortable" @click="${() => toggleSort('name')}">
              Name ${() => (state.sortField === 'name' ? (state.sortDir === 'asc' ? '▲' : '▼') : '')}
            </th>
            <th class="tac-sortable tac-col-size" @click="${() => toggleSort('size')}">
              Size ${() => (state.sortField === 'size' ? (state.sortDir === 'asc' ? '▲' : '▼') : '')}
            </th>
            <th class="tac-sortable tac-col-date" @click="${() => toggleSort('lastModified')}">
              Modified ${() => (state.sortField === 'lastModified' ? (state.sortDir === 'asc' ? '▲' : '▼') : '')}
            </th>
            <th class="tac-col-actions"></th>
          </tr>
        </thead>
        <tbody>
          ${() => {
            if (state.loadingDir) {
              return [
                html`<tr><td colspan="4" class="wo-scan-cell">${wipeoutScanRowTemplate(0)}</td></tr>`.key('__loading_1__'),
                html`<tr><td colspan="4" class="wo-scan-cell">${wipeoutScanRowTemplate(1)}</td></tr>`.key('__loading_2__'),
                html`<tr><td colspan="4" class="wo-scan-cell">${wipeoutScanRowTemplate(2)}</td></tr>`.key('__loading_3__'),
                html`<tr><td colspan="4" class="wo-scan-cell">${wipeoutScanRowTemplate(3)}</td></tr>`.key('__loading_4__'),
              ];
            }
            if (isSearchActive()) {
              const results = unifiedSearchResults();
              if (results.length === 0) {
                return [
                  html`<tr><td colspan="4" class="tac-empty-table">No matching files found.</td></tr>`.key('__search_empty__'),
                ];
              }
              return results.map((res: UnifiedSearchResult, idx: number) => {
                const inViewEntry = res.inCurrentFolder ? res.entry : undefined;
                const openResult = () => {
                  if (inViewEntry) {
                    if (inViewEntry.isDirectory) void navigateTo(inViewEntry.path);
                    else openFileTab(inViewEntry);
                  } else {
                    void openDeepLink(res.path);
                  }
                };
                return html`<tr
                    class="${`tac-file-row ${state.selectedPath === res.path ? 'selected' : ''} ${state.focusedIndex === idx ? 'focused' : ''}`}"
                    data-path="${res.path}"
                    data-row-idx="${String(idx)}"
                    data-testid="${res.inCurrentFolder ? `row-${res.name}` : `search-row-${res.name}`}"
                    @click="${() => {
                      state.focusedIndex = idx;
                      state.selectedPath = res.path;
                      state.activeTabPath = '';
                      if (typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches) {
                        if (res.isDirectory) void navigateTo(res.path);
                        else state.mobilePane = 'viewer';
                      }
                    }}"
                    @dblclick="${openResult}"
                  >
                    <td class="tac-cell-name">
                      ${svgEl(
                        iconForEntry(res.name, res.isDirectory, inViewEntry?.depth ?? 4),
                        16,
                        res.isDirectory ? 'tac-dir-icon' : 'tac-file-icon',
                      )}
                      <div class="tac-fts-name-col">
                        <span class="tac-truncate">${res.name}</span>
                        <span class="tac-fts-sub tac-mono tac-truncate">
                          ${res.inCurrentFolder ? 'In this folder' : res.parent}${res.tags.length ? ` · ${res.tags.map((tg) => `#${tg}`).join(' ')}` : ''}${res.description ? ` · ${res.description}` : ''}
                        </span>
                      </div>
                    </td>
                    <td class="tac-mono tac-cell-size">${res.isDirectory ? '--' : formatBytes(res.size)}</td>
                    <td class="tac-mono tac-cell-date">${res.lastModified ? res.lastModified.replace(/ GMT$/, '') : '--'}</td>
                    <td class="tac-cell-actions">
                      ${inViewEntry
                        ? html`
                            <div style="display:inline-flex;align-items:center;gap:2px;">
                              ${!inViewEntry.isDirectory
                                ? html`<button
                                    class="tac-icon-btn"
                                    title="File details"
                                    data-testid="${`btn-info-${inViewEntry.name}`}"
                                    @click="${(e: Event) => {
                                      e.stopPropagation();
                                      state.focusedIndex = idx;
                                      state.selectedPath = inViewEntry.path;
                                      state.inspectorDrawerOpen = true;
                                    }}"
                                  >
                                    ${svgEl('info', 12)}
                                  </button>`
                                : ''}
                              <button
                                class="${inViewEntry.isDirectory ? 'tac-icon-btn' : 'tac-icon-btn tac-hide-narrow'}"
                                title="Copy share link"
                                data-testid="${`btn-copy-link-${inViewEntry.name}`}"
                                @click="${(e: Event) => {
                                  e.stopPropagation();
                                  void copyShareLink(inViewEntry.path);
                                }}"
                              >
                                ${svgEl('copy', 12)}
                              </button>
                              ${!inViewEntry.isDirectory
                                ? html`<button
                                    class="tac-icon-btn"
                                    title="Share file via OS"
                                    data-testid="${`btn-share-${inViewEntry.name}`}"
                                    @click="${(e: Event) => {
                                      e.stopPropagation();
                                      void shareNativeFile({
                                        path: inViewEntry.path,
                                        name: inViewEntry.name,
                                        size: inViewEntry.size,
                                        mimeType: inViewEntry.contentType,
                                      });
                                    }}"
                                  >
                                    ${svgEl('share', 12)}
                                  </button>`
                                : ''}
                              ${inViewEntry.isDirectory
                                ? html`<button
                                    class="tac-icon-btn"
                                    title="Open"
                                    @click="${(e: Event) => {
                                      e.stopPropagation();
                                      void navigateTo(inViewEntry.path);
                                    }}"
                                  >
                                    ${svgEl('chevronRight', 13)}
                                  </button>`
                                : html`<button
                                    class="tac-icon-btn"
                                    title="Download"
                                    @click="${(e: Event) => {
                                      e.stopPropagation();
                                      const tr = getTransport();
                                      if (tr) window.open(tr.getStreamUrl(inViewEntry.path, { download: true }), '_blank');
                                    }}"
                                  >
                                    ${svgEl('download', 13)}
                                  </button>`}
                            </div>
                          `
                        : html`
                            <button
                              class="tac-icon-btn"
                              title="Open"
                              @click="${(e: Event) => {
                                e.stopPropagation();
                                void openDeepLink(res.path);
                              }}"
                            >
                              ${svgEl('chevronRight', 13)}
                            </button>
                          `}
                    </td>
                  </tr>`.key(`search:${res.path}`);
              });
            }
          const rows = filteredEntries();
            if (rows.length === 0) {
              return [
                html`<tr><td colspan="4" class="tac-empty-table">${() => (state.quad100Ok ? 'This folder is empty.' : 'Sign in to browse your shared folders.')}</td></tr>`.key('__empty__'),
              ];
            }
            return rows.map((entry, idx) => renderEntryRow(entry, idx));
          }}
        </tbody>
      </table>

      <div
        class="tac-grid"
        data-testid="entry-grid"
        style="${() => (state.viewMode === 'grid' ? 'display:grid;' : 'display:none;')}"
      >
        ${() => {
          if (state.viewMode !== 'grid') return [];
          if (state.loadingDir) {
            return [
              html`<div class="tac-grid-card">${wipeoutScanCardTemplate(0)}</div>`.key('__gload_1__'),
              html`<div class="tac-grid-card">${wipeoutScanCardTemplate(1)}</div>`.key('__gload_2__'),
              html`<div class="tac-grid-card">${wipeoutScanCardTemplate(2)}</div>`.key('__gload_3__'),
              html`<div class="tac-grid-card">${wipeoutScanCardTemplate(3)}</div>`.key('__gload_4__'),
            ];
          }
          if (isSearchActive()) {
            const results = unifiedSearchResults();
            if (results.length === 0) {
              return [
                html`<div class="tac-empty-table" style="grid-column:1 / -1;">No matching files found.</div>`.key('__grid_search_empty__'),
              ];
            }
            return results.map((res: UnifiedSearchResult, idx: number) => {
              if (res.inCurrentFolder && res.entry) {
                return renderGridCard(res.entry, idx);
              }
              return html`<div
                  class="${`tac-grid-card ${state.selectedPath === res.path ? 'selected' : ''} ${state.focusedIndex === idx ? 'focused' : ''}`}"
                  data-path="${res.path}"
                  data-row-idx="${String(idx)}"
                  data-testid="${`search-card-${res.name}`}"
                  @click="${() => {
                    state.focusedIndex = idx;
                    state.selectedPath = res.path;
                    state.activeTabPath = '';
                    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches) {
                      if (res.isDirectory) void navigateTo(res.path);
                      else state.mobilePane = 'viewer';
                    }
                  }}"
                  @dblclick="${() => void openDeepLink(res.path)}"
                >
                  <div class="tac-thumb-stage">
                    ${svgEl(
                      iconForEntry(res.name, res.isDirectory, 4),
                      30,
                      res.isDirectory ? 'tac-dir-icon tac-thumb-fallback' : 'tac-file-icon tac-thumb-fallback',
                    )}
                  </div>
                  <div class="tac-grid-meta">
                    <div class="tac-grid-name" title="${res.name}">${res.name}</div>
                    <div class="tac-fts-sub tac-mono tac-truncate" title="${res.parent}">${res.parent}</div>
                    <div class="tac-grid-sub tac-mono">
                      <span>${res.isDirectory ? 'Folder' : formatBytes(res.size)}</span>
                    </div>
                  </div>
                </div>`.key(`search-card:${res.path}`);
            });
          }
          const rows = filteredEntries();
          if (rows.length === 0) {
            return [
              html`<div class="tac-empty-table" style="grid-column:1 / -1;">${() => (state.quad100Ok ? 'This folder is empty.' : 'Sign in to browse your shared folders.')}</div>`.key('__grid_empty__'),
            ];
          }
          return rows.map((entry, idx) => renderGridCard(entry, idx));
        }}
      </div>
    </div>

    ${() =>
      state.dragOver
        ? html`<div class="tac-drop-overlay">Drop files to upload to ${state.currentPath}</div>`
        : ''}

    <wa-dialog
      label="New Folder"
      open="${() => (state.activeDialog === 'mkdir' ? 'open' : false)}"
      @wa-after-hide="${() => {
        if (state.activeDialog === 'mkdir') state.activeDialog = 'none';
      }}"
    >
      <input
        class="tac-input"
        data-testid="dialog-mkdir-input"
        placeholder="folder-name"
        value="${() => state.dialogInput}"
        @input="${(e: Event) => {
          state.dialogInput = (e.target as HTMLInputElement).value;
        }}"
        @keydown="${(e: Event) => {
          if ((e as KeyboardEvent).key === 'Enter') void createFolder(state.dialogInput);
        }}"
      />
      <div slot="footer" class="tac-row" style="justify-content:flex-end;">
        <button class="tac-btn" @click="${() => (state.activeDialog = 'none')}">Cancel</button>
        <button
          class="tac-btn primary"
          data-testid="dialog-mkdir-confirm"
          @click="${() => void createFolder(state.dialogInput)}"
        >
          Create
        </button>
      </div>
    </wa-dialog>

    <wa-dialog
      label="Rename / Move"
      open="${() => (state.activeDialog === 'rename' ? 'open' : false)}"
      @wa-after-hide="${() => {
        if (state.activeDialog === 'rename') state.activeDialog = 'none';
      }}"
    >
      <input
        class="tac-input"
        data-testid="dialog-rename-input"
        value="${() => state.dialogInput}"
        @input="${(e: Event) => {
          state.dialogInput = (e.target as HTMLInputElement).value;
        }}"
        @keydown="${(e: Event) => {
          if ((e as KeyboardEvent).key === 'Enter') void renameEntry(state.dialogTarget, state.dialogInput);
        }}"
      />
      <div slot="footer" class="tac-row" style="justify-content:flex-end;">
        <button class="tac-btn" @click="${() => (state.activeDialog = 'none')}">Cancel</button>
        <button
          class="tac-btn primary"
          data-testid="dialog-rename-confirm"
          @click="${() => void renameEntry(state.dialogTarget, state.dialogInput)}"
        >
          Move
        </button>
      </div>
    </wa-dialog>

    <wa-dialog
      label="Confirm Delete"
      open="${() => (state.activeDialog === 'delete' ? 'open' : false)}"
      @wa-after-hide="${() => {
        if (state.activeDialog === 'delete') state.activeDialog = 'none';
      }}"
    >
      <div class="tac-mono">Delete ${() => state.dialogTarget}?</div>
      <div slot="footer" class="tac-row" style="justify-content:flex-end;">
        <button class="tac-btn" @click="${() => (state.activeDialog = 'none')}">Cancel</button>
        <button
          class="tac-btn danger"
          data-testid="dialog-delete-confirm"
          @click="${() => void deleteEntry(state.dialogTarget)}"
        >
          Delete
        </button>
      </div>
    </wa-dialog>

    <wa-dialog
      label="File Exists (412 Conflict)"
      open="${() => (state.activeDialog === 'conflict' ? 'open' : false)}"
      @wa-after-hide="${() => {
        if (state.activeDialog === 'conflict') state.activeDialog = 'none';
      }}"
    >
      <div class="tac-mono">${() => state.dialogTarget} already exists. Replace it?</div>
      <div slot="footer" class="tac-row" style="justify-content:flex-end;">
        <button class="tac-btn" @click="${() => {
          state.conflictFile = null;
          state.activeDialog = 'none';
        }}">Cancel</button>
        <button class="tac-btn primary" @click="${() => {
          const f = state.conflictFile;
          state.conflictFile = null;
          state.activeDialog = 'none';
          if (f) void uploadFiles([f], true);
        }}">Replace</button>
      </div>
    </wa-dialog>
  </section>
`;
