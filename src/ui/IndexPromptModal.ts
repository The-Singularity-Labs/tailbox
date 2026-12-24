import { html } from '@arrow-js/core';
import {
  buildFullSearchIndex,
  cancelBuildSearchIndex,
  discoverIndexableShares,
  dismissIndexPrompt,
  formatBytes,
  importSearchIndexFile,
  markIndexPromptSeen,
  setAllIndexShares,
  state,
  toggleIndexShare,
} from '../state/store.ts';
import { svgEl } from './icons.ts';

export const IndexPromptModal = () => html`
  <div
    class="${() => `tac-modal-backdrop ${state.indexPromptOpen ? 'open' : ''}`}"
    aria-label="Set up Search Index"
    data-testid="modal-index-prompt"
    @click="${(e: Event) => {
      if (e.target === e.currentTarget && !state.indexing) {
        dismissIndexPrompt();
      }
    }}"
  >
    <div class="tac-modal-card" role="dialog" aria-modal="true" aria-labelledby="index-prompt-title">
      <div class="tac-modal-header">
        <div class="tac-modal-brand">
          <img class="tac-brand-mark" src="${`${import.meta.env.BASE_URL}icons/tailbox.svg?v=2`}" alt="Tailbox" />
          <h2 class="tac-modal-title" id="index-prompt-title">Set up Search Index</h2>
        </div>
        <button
          type="button"
          class="tac-icon-btn"
          aria-label="Close"
          data-testid="btn-prompt-close"
          @click="${() => dismissIndexPrompt()}"
        >
          ${svgEl('close', 16)}
        </button>
      </div>

      <div class="tac-modal-body">
        <p class="tac-step-desc" style="margin:0;">
          Choose which Taildrive shares to scan for fast cross-folder, tag, and description search. You can watch progress live here or skip and set it up anytime in Account settings.
        </p>

        <div
          class="tac-banner ok"
          data-testid="prompt-existing-index"
          style="${() => (state.indexTotalItems > 0 && !state.indexing ? 'display:block;' : 'display:none;')}"
        >
          ${() => `Current index: ${state.indexFileCount.toLocaleString()} files and ${state.indexFolderCount.toLocaleString()} folders${state.indexContentBytes > 0 ? ` (${formatBytes(state.indexContentBytes)})` : ''}.`}
        </div>

        <div data-testid="prompt-index-share-picker" style="display:flex;flex-direction:column;gap:5px;">
          <div class="tac-row" style="justify-content:space-between;align-items:center;">
            <span class="tac-micro-label">Taildrives to index</span>
            <div class="tac-row" style="gap:4px;">
              <button
                type="button"
                class="tac-btn tac-btn-xs"
                data-testid="btn-prompt-select-all"
                disabled="${() => state.indexing || state.availableIndexShares.length === 0}"
                @click="${() => setAllIndexShares(true)}"
              >All</button>
              <button
                type="button"
                class="tac-btn tac-btn-xs"
                data-testid="btn-prompt-select-none"
                disabled="${() => state.indexing || state.selectedIndexShares.length === 0}"
                @click="${() => setAllIndexShares(false)}"
              >None</button>
              <button
                type="button"
                class="tac-btn tac-btn-xs"
                data-testid="btn-prompt-refresh-shares"
                title="Refresh Taildrive shares"
                disabled="${() => state.indexing || state.loadingIndexShares}"
                @click="${() => void discoverIndexableShares()}"
              >${svgEl('refresh', 11)}</button>
            </div>
          </div>

          <div class="tac-index-share-list" data-testid="prompt-index-share-list">
            ${() => {
              if (state.loadingIndexShares) {
                return [
                  html`<div class="tac-mono" style="font-size:11px;color:var(--tac-text-muted);padding:4px;">Discovering Taildrive shares...</div>`.key('__p_discovering__'),
                ];
              }
              if (state.availableIndexShares.length === 0) {
                return [
                  html`<div class="tac-mono" style="font-size:11px;color:var(--tac-text-muted);padding:4px;">No Taildrive shares found yet.</div>`.key('__p_no_shares__'),
                ];
              }
              return state.availableIndexShares.map((s) =>
                html`<label class="tac-index-share-item"><input type="checkbox" data-testid="${`prompt-index-share-${s.share}`}" checked="${() => state.selectedIndexShares.includes(s.path)}" disabled="${() => state.indexing}" @change="${() => toggleIndexShare(s.path)}" /><span class="tac-mono tac-truncate" style="flex:1;" title="${s.path}">${s.machine} / ${s.share}</span>${s.access === 'ro' ? html`<wa-badge variant="warning" class="tac-access-badge">RO</wa-badge>` : s.access === 'rw' ? html`<wa-badge variant="success" class="tac-access-badge">RW</wa-badge>` : ''}</label>`.key(`prompt:${s.path}`),
              );
            }}
          </div>
        </div>

        <div
          data-testid="prompt-index-progress"
          style="${() => (state.indexing || state.indexPercent === 100 ? 'display:flex;flex-direction:column;gap:4px;' : 'display:none;')}"
        >
          <div class="tac-progress-track">
            <div class="tac-progress-fill" style="${() => `width:${state.indexPercent}%;`}"></div>
          </div>
          <div class="tac-mono" style="font-size:11px;color:var(--tac-text-secondary);">
            ${() => `${state.indexPercent}% · ${state.indexFoldersScanned}/${state.indexFoldersTotal} folders · ${state.indexFileCount} files`}
          </div>
          <div
            class="tac-mono tac-truncate"
            style="${() => (state.indexCurrentPath ? 'display:block;font-size:10.5px;color:var(--tac-text-muted);' : 'display:none;')}"
          >
            ${() => state.indexCurrentPath}
          </div>
        </div>

        <div
          class="tac-banner err"
          style="${() => (state.lastError ? 'display:block;' : 'display:none;')}"
        >
          ${() => state.lastError}
        </div>

        <div class="tac-row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:4px;">
          <div class="tac-row" style="gap:6px;flex-wrap:wrap;">
            <button
              type="button"
              class="tac-btn primary"
              data-testid="btn-prompt-start-index"
              style="${() => (!state.indexing ? 'display:inline-flex;' : 'display:none;')}"
              disabled="${() => state.selectedIndexShares.length === 0}"
              @click="${() => {
                markIndexPromptSeen();
                void buildFullSearchIndex();
              }}"
            >
              ${svgEl('database', 13)}
              <span>${() => (state.selectedIndexShares.length === 0 ? 'Select Shares to Index' : `Start Indexing (${state.selectedIndexShares.length})`)}</span>
            </button>

            <button
              type="button"
              class="tac-btn danger"
              data-testid="btn-prompt-stop-index"
              style="${() => (state.indexing ? 'display:inline-flex;' : 'display:none;')}"
              @click="${() => cancelBuildSearchIndex()}"
            >Stop</button>

            <button
              type="button"
              class="tac-btn"
              data-testid="btn-prompt-bg"
              style="${() => (state.indexing ? 'display:inline-flex;' : 'display:none;')}"
              @click="${() => dismissIndexPrompt()}"
            >Run in background</button>

            <label
              class="tac-btn"
              data-testid="btn-prompt-import-index"
              style="${() => (!state.indexing ? 'display:inline-flex;cursor:pointer;' : 'display:none;')}"
            >
              ${svgEl('upload', 13)}
              <span>Import Index</span>
              <input
                type="file"
                accept=".tbidx,.tailbox-index,.db,.sqlite,.bin"
                data-testid="input-prompt-import-index"
                style="display:none;"
                @change="${(e: Event) => {
                  const input = e.target as HTMLInputElement;
                  const file = input.files?.[0];
                  input.value = '';
                  if (file) {
                    void importSearchIndexFile(file).then((ok) => {
                      if (ok) dismissIndexPrompt();
                    });
                  }
                }}"
              />
            </label>
          </div>

          <button
            type="button"
            class="tac-btn"
            data-testid="btn-prompt-skip"
            style="${() => (!state.indexing && state.indexPercent < 100 ? 'display:inline-flex;' : 'display:none;')}"
            @click="${() => dismissIndexPrompt()}"
          >Skip for later</button>

          <button
            type="button"
            class="tac-btn primary"
            data-testid="btn-prompt-done"
            style="${() => (!state.indexing && state.indexPercent === 100 ? 'display:inline-flex;' : 'display:none;')}"
            @click="${() => dismissIndexPrompt()}"
          >Done</button>
        </div>
      </div>
    </div>
  </div>
`;
