import { html } from '@arrow-js/core';
import {
  applyExitNode,
  bootDoubleHop,
  buildFullSearchIndex,
  cancelBuildSearchIndex,
  cancelReconnect,
  clearLocalSearchIndex,
  discoverIndexableShares,
  exportSearchIndexFile,
  formatBytes,
  importSearchIndexFile,
  persistIfEnabled,
  requestUploadNotifications,
  retryInnerLogin,
  setAllIndexShares,
  state,
  toggleIndexShare,
  triggerPwaInstall,
  wipeAndLogout,
} from '../state/store.ts';
import { svgEl } from './icons.ts';
import { wipeoutSpinnerSvgTemplate } from './WipeoutSvg.ts';

function step1Done(): boolean {
  return state.outerState === 'running';
}

function step2Done(): boolean {
  return step1Done() && state.outerExitUsable;
}

function step3Done(): boolean {
  return state.quad100Ok;
}

function activeStep(): 1 | 2 | 3 {
  if (!step1Done()) return 1;
  if (state.exitNodePickerForced || !step2Done()) return 2;
  return 3;
}

function syncExitDeviceClasses(): void {
  if (typeof document === 'undefined') return;
  const nodes = document.querySelectorAll<HTMLElement>('[data-testid="exit-device-list"] [data-exit-target]');
  for (const el of nodes) {
    el.classList.toggle('selected', el.dataset.exitTarget === state.exitNode);
  }
}

state.$on('exitNode', syncExitDeviceClasses);

export const ConnectionDrawer = () => html`
  <div
    class="${() => `tac-modal-backdrop ${state.connectionDrawerOpen ? 'open' : ''}`}"
    aria-label="Tailbox Setup"
    data-testid="drawer-connection"
    @click="${(e: Event) => {
      if (e.target === e.currentTarget) {
        state.connectionDrawerOpen = false;
        state.exitNodePickerForced = false;
      }
    }}"
  >
    <div class="tac-modal-card" role="dialog" aria-modal="true" aria-labelledby="tailbox-modal-title">
      <div class="tac-modal-header">
        <div class="tac-modal-brand">
          <img class="tac-brand-mark" src="${`${import.meta.env.BASE_URL}icons/tailbox.svg?v=2`}" alt="Tailbox" />
          <h2 class="tac-modal-title" id="tailbox-modal-title">Tailbox</h2>
        </div>
        <button
          class="tac-icon-btn"
          aria-label="Close"
          data-testid="btn-close-connection"
          @click="${() => {
            state.connectionDrawerOpen = false;
            state.exitNodePickerForced = false;
          }}"
        >
          ${svgEl('close', 16)}
        </button>
      </div>

      <div class="tac-modal-body">
        <div
          class="tac-card"
          data-testid="connected-summary"
          style="${() => (state.quad100Ok ? 'display:flex;flex-direction:column;gap:10px;' : 'display:none;')}"
        >
          <div class="tac-row" style="justify-content:space-between;">
            <span class="tac-welcome-heading" style="font-size:17px;">You're connected</span>
            <wa-badge variant="success">Connected</wa-badge>
          </div>
          <p class="tac-step-desc">
            Browse your family's shared folders safely through
            <strong>${() => state.exitNode || 'your home device'}</strong>.
          </p>
          <label
            class="tac-field"
            style="${() => (state.exitNodes.length > 0 ? 'display:flex;' : 'display:none;')}"
          >
            <span class="tac-micro-label">Home device</span>
            <select
              class="tac-select"
              data-testid="drawer-select-exit-node"
              value="${() => state.exitNode}"
              @change="${(e: Event) => {
                const v = (e.target as HTMLSelectElement).value;
                if (v) applyExitNode(v);
              }}"
            >
              <option value="">Choose a device...</option>
              ${() =>
                state.exitNodes.map((n) => {
                  const target = n.hostname || n.name;
                  const label = `${target} (${n.online === false ? 'Offline' : 'Online'})`;
                  return html`<option value="${target}">${label}</option>`.key(String(n.id));
                })}
            </select>
          </label>
          <div
            class="tac-pwa-tip"
            style="${() => (state.notificationsEnabled ? 'display:block;' : 'display:none;')}"
          >
            Upload alerts are turned on for this device.
          </div>
          <button
            class="tac-btn"
            data-testid="btn-enable-notifications"
            style="${() => (!state.notificationsEnabled && typeof Notification !== 'undefined' ? 'display:inline-flex;' : 'display:none;')}"
            @click="${() => void requestUploadNotifications()}"
          >
            Notify when uploads finish
          </button>
          <button
            class="tac-btn primary tac-btn-cta"
            data-testid="btn-install-pwa"
            style="${() => (state.canInstallPwa ? 'display:inline-flex;' : 'display:none;')}"
            @click="${() => void triggerPwaInstall()}"
          >
            Install Tailbox App
          </button>
          <div
            class="tac-pwa-tip"
            style="${() => (!state.canInstallPwa && state.isIosSafariInstallable ? 'display:block;' : 'display:none;')}"
          >
            To save as an app on iPhone/iPad: tap <strong>Share</strong>, then
            <strong>Add to Home Screen</strong>.
          </div>
          <div class="tac-row" style="justify-content:space-between;margin-top:4px;">
            <button
              class="tac-btn primary"
              data-testid="btn-open-files"
              @click="${() => {
                state.connectionDrawerOpen = false;
              }}"
            >
              Open my files
            </button>
            <button
              data-testid="btn-wipe-logout"
              class="tac-btn danger"
              @click="${() => void wipeAndLogout()}"
            >
              Sign out
            </button>
          </div>
        </div>

        <div
          class="tac-card"
          data-testid="account-search-index"
          style="${() => (state.quad100Ok ? 'display:flex;flex-direction:column;gap:8px;' : 'display:none;')}"
        >
          <div class="tac-row" style="justify-content:space-between;">
            <span class="tac-micro-label">${svgEl('database', 12)} Search Index</span>
            <span class="tac-mono" style="font-size:11px;color:var(--tac-text-muted);">
              ${() => (state.indexing ? 'Indexing...' : state.indexTotalItems > 0 ? 'Ready' : 'Not built')}
            </span>
          </div>
          <p class="tac-step-desc" style="margin:0;">
            Choose which Taildrive shares to index for fast cross-folder and tag search. Indexing never starts automatically.
          </p>
          <div data-testid="index-share-picker" style="display:flex;flex-direction:column;gap:5px;">
            <div class="tac-row" style="justify-content:space-between;align-items:center;">
              <span class="tac-micro-label">Taildrives to index</span>
              <div class="tac-row" style="gap:4px;">
                <button
                  type="button"
                  class="tac-btn tac-btn-xs"
                  data-testid="btn-index-select-all"
                  disabled="${() => state.indexing || state.availableIndexShares.length === 0}"
                  @click="${() => setAllIndexShares(true)}"
                >
                  All
                </button>
                <button
                  type="button"
                  class="tac-btn tac-btn-xs"
                  data-testid="btn-index-select-none"
                  disabled="${() => state.indexing || state.selectedIndexShares.length === 0}"
                  @click="${() => setAllIndexShares(false)}"
                >
                  None
                </button>
                <button
                  type="button"
                  class="tac-btn tac-btn-xs"
                  data-testid="btn-index-refresh-shares"
                  title="Refresh Taildrive shares"
                  disabled="${() => state.indexing || state.loadingIndexShares}"
                  @click="${() => void discoverIndexableShares()}"
                >
                  ${svgEl('refresh', 11)}
                </button>
              </div>
            </div>
            <div class="tac-index-share-list" data-testid="index-share-list">
              ${() => {
                if (state.loadingIndexShares) {
                  return [
                    html`<div class="tac-mono" style="font-size:11px;color:var(--tac-text-muted);padding:4px;">Discovering Taildrive shares...</div>`.key(
                      '__discovering__',
                    ),
                  ];
                }
                if (state.availableIndexShares.length === 0) {
                  return [
                    html`<div class="tac-mono" style="font-size:11px;color:var(--tac-text-muted);padding:4px;">No Taildrive shares found yet.</div>`.key(
                      '__no_shares__',
                    ),
                  ];
                }
                return state.availableIndexShares.map((s) =>
                  html`<label class="tac-index-share-item"><input type="checkbox" data-testid="${`index-share-${s.share}`}" checked="${() => state.selectedIndexShares.includes(s.path)}" disabled="${() => state.indexing}" @change="${() => toggleIndexShare(s.path)}" /><span class="tac-mono tac-truncate" style="flex:1;" title="${s.path}">${s.machine} / ${s.share}</span>${s.access === 'ro' ? html`<wa-badge variant="warning" class="tac-access-badge">RO</wa-badge>` : s.access === 'rw' ? html`<wa-badge variant="success" class="tac-access-badge">RW</wa-badge>` : ''}</label>`.key(s.path),
                );
              }}
            </div>
          </div>
          <div class="tac-kv tac-mono" data-testid="index-stats">
            <span>Shares</span><span>${() => `${state.selectedIndexShares.length} / ${state.availableIndexShares.length} selected`}</span>
            <span>Files</span><span>${() => state.indexFileCount.toLocaleString()}</span>
            <span>Folders</span><span>${() => state.indexFolderCount.toLocaleString()}</span>
            <span>Content size</span><span>${() => (state.indexContentBytes > 0 ? formatBytes(state.indexContentBytes) : '--')}</span>
            <span>Tags</span><span>${() => (state.indexTagCount > 0 ? `${state.indexTagCount} (${state.indexTaggedItemCount} ${state.indexTaggedItemCount === 1 ? 'item' : 'items'})` : '0')}</span>
            <span>Descriptions</span><span>${() => state.indexDescribedCount.toLocaleString()}</span>
            <span>Index storage</span><span>${() => (state.indexByteLength > 0 ? formatBytes(state.indexByteLength) : '--')}</span>
            <span>Last updated</span><span>${() => (state.indexLastUpdated ? new Date(state.indexLastUpdated).toLocaleString() : 'Never')}</span>
          </div>
          <div
            data-testid="index-progress-box"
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
          <div class="tac-row" style="gap:6px;margin-top:2px;">
            <button
              class="${() => `tac-btn tac-btn-xs ${state.indexing ? 'danger' : 'primary'}`}"
              data-testid="btn-build-index"
              disabled="${() => !state.indexing && state.selectedIndexShares.length === 0}"
              @click="${() => {
                if (state.indexing) cancelBuildSearchIndex();
                else void buildFullSearchIndex();
              }}"
            >
              ${svgEl('database', 12)}
              <span>${() =>
                state.indexing
                  ? 'Stop Indexing'
                  : state.selectedIndexShares.length === 0
                    ? 'Build Search Index'
                    : state.indexTotalItems > 0
                      ? `Rebuild Index (${state.selectedIndexShares.length})`
                      : `Build Index (${state.selectedIndexShares.length})`}</span>
            </button>
            <button
              class="tac-btn tac-btn-xs"
              data-testid="btn-clear-index"
              disabled="${() => state.indexing || state.indexTotalItems === 0}"
              @click="${() => void clearLocalSearchIndex(true)}"
            >
              <span>Clear Index</span>
            </button>
          </div>
          <div class="tac-row" style="gap:6px;flex-wrap:wrap;">
            <button
              type="button"
              class="tac-btn tac-btn-xs"
              data-testid="btn-export-index"
              disabled="${() => state.indexing || (state.indexTotalItems === 0 && state.indexTagCount === 0 && state.indexDescribedCount === 0)}"
              @click="${() => void exportSearchIndexFile()}"
            >
              ${svgEl('download', 12)}
              <span>Export Index</span>
            </button>
            <label
              class="tac-btn tac-btn-xs"
              data-testid="btn-import-index"
              style="cursor:pointer;"
            >
              ${svgEl('upload', 12)}
              <span>Import Index</span>
              <input
                type="file"
                accept=".tbidx,.tailbox-index,.db,.sqlite,.bin"
                data-testid="input-import-index"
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

        <div
          style="${() => (!state.quad100Ok ? 'display:flex;flex-direction:column;gap:14px;' : 'display:none;')}"
        >
          <div class="tac-stepper">
            <div class="${() => `tac-step-pill ${step1Done() ? 'done' : activeStep() === 1 ? 'active' : ''}`}">
              ${() => (step1Done() ? '✓' : '1.')} Sign in
            </div>
            <div
              class="${() => `tac-step-pill ${step2Done() ? 'done' : activeStep() === 2 ? 'active' : ''}`}"
              style="cursor:pointer;"
              @click="${() => {
                if (step1Done()) state.exitNodePickerForced = true;
              }}"
            >
              ${() => (step2Done() ? '✓' : '2.')} Home device
            </div>
            <div class="${() => `tac-step-pill ${step3Done() ? 'done' : activeStep() === 3 ? 'active' : ''}`}">
              ${() => (step3Done() ? '✓' : '3.')} Unlock files
            </div>
          </div>

          <div
            style="${() => (activeStep() === 1 ? 'display:flex;flex-direction:column;gap:12px;' : 'display:none;')}"
          >
            <h3 class="tac-welcome-heading">
              ${() => (state.booting && state.outerStateBlob ? 'Reconnecting...' : 'Welcome to Tailbox')}
            </h3>
            <p class="tac-step-desc">
              ${() =>
                state.booting && state.outerStateBlob
                  ? 'Signing you back in automatically. Your folders will open in a moment.'
                  : 'Access your shared Tailscale folders privately from any phone or computer, right in this app.'}
            </p>
            <div
              class="tac-banner warn"
              data-testid="session-expired-banner"
              style="${() => (state.sessionExpiredReason ? 'display:block;' : 'display:none;')}"
            >
              ${() => state.sessionExpiredReason}
            </div>
            <label
              class="tac-field"
              style="${() => (state.booting && state.outerStateBlob ? 'display:none;' : 'display:flex;')}"
            >
              <span class="tac-micro-label">Your device name</span>
              <input
                data-testid="input-device-name"
                class="tac-input"
                type="text"
                placeholder="e.g. alex-iphone"
                value="${() => state.outerHostname}"
                @input="${(e: Event) => {
                  const val = (e.target as HTMLInputElement).value;
                  state.outerHostname = val;
                  state.innerHostname = val.trim() ? `${val.trim()}-drive` : 'tailbox-drive';
                }}"
              />
              <span style="font-size:11.5px;color:var(--tac-text-muted);">
                Rename this so your device is easy to recognize in Tailscale.
              </span>
            </label>
            <div
              class="tac-callout"
              data-testid="outer-auth-url"
              style="${() => (state.outerAuthUrl ? 'display:flex;' : 'display:none;')}"
            >
              <div class="tac-callout-title">Finish signing in</div>
              <a
                class="tac-btn primary tac-btn-cta"
                href="${() => state.outerAuthUrl}"
                target="_blank"
                rel="noreferrer"
              >
                Continue to Tailscale Login →
              </a>
              <div class="tac-step-hint">
                Tap above to sign in with Tailscale (or return here if a tab already opened).
              </div>
              <div class="tac-callout-url tac-mono">${() => state.outerAuthUrl}</div>
            </div>
            <button
              data-testid="btn-connect"
              class="tac-btn primary tac-btn-cta"
              style="${() => (!state.outerAuthUrl ? 'display:inline-flex;' : 'display:none;')}"
              disabled="${() => state.booting}"
              @click="${() => void bootDoubleHop({ fromUserGesture: true })}"
            >
              ${() =>
                state.booting
                  ? state.outerStateBlob
                    ? html`<wa-spinner style="font-size:14px;"></wa-spinner> Reconnecting to your files...`
                    : html`<wa-spinner style="font-size:14px;"></wa-spinner> Starting Tailbox...`
                  : 'Sign in with Tailscale'}
            </button>
            <div
              class="wo-loader-wrap"
              style="${() => (state.booting && !state.outerAuthUrl ? 'display:flex;' : 'display:none;')}"
            >
              <div class="wo-loader" role="status" aria-live="polite">
                ${wipeoutSpinnerSvgTemplate()}
                <div class="wo-loader-label" data-testid="boot-stage-label">
                  ${() =>
                    state.outerState === 'needs-machine-auth'
                      ? 'APPROVAL NEEDED'
                      : state.outerState === 'connecting'
                        ? 'CONNECTING RELAY'
                        : 'SIGNING IN'}
                </div>
                <div class="wo-loader-sub" data-testid="boot-stage-detail">
                  ${() => state.bootDetail || 'CONNECTING TO TAILSCALE'}
                </div>
              </div>
            </div>
            <button
              type="button"
              class="tac-btn"
              data-testid="btn-cancel-reconnect"
              style="${() => (state.booting ? 'display:inline-flex;' : 'display:none;')}"
              @click="${() => cancelReconnect()}"
            >
              Cancel / Choose device
            </button>
            <button
              type="button"
              class="tac-btn danger"
              data-testid="btn-step1-signout"
              style="${() => (state.outerStateBlob ? 'display:inline-flex;' : 'display:none;')}"
              @click="${() => void wipeAndLogout()}"
            >
              Sign out
            </button>
          </div>

          <div
            style="${() => (activeStep() === 2 ? 'display:flex;flex-direction:column;gap:12px;' : 'display:none;')}"
          >
            <h3 class="tac-welcome-heading">Pick your home device</h3>
            <p class="tac-step-desc">
              Choose an online device on your Tailscale network (like your home Mac or router) so Tailbox can reach your files.
            </p>
            <div
              class="tac-banner warn"
              data-testid="exit-unavailable-banner"
              style="${() => (Boolean(state.exitNode) && !state.outerExitUsable ? 'display:block;' : 'display:none;')}"
            >
              ${() =>
                `${state.exitNode} is offline or unavailable${state.outerExitReason ? ` (${state.outerExitReason})` : ''}. Choose another online home device below.`}
            </div>
            <div
              class="tac-device-list"
              data-testid="exit-device-list"
              style="${() => (state.exitNodes.length > 0 ? 'display:flex;' : 'display:none;')}"
            >
              ${() => {
                const sorted = [...state.exitNodes].sort(
                  (a, b) => Number(a.online === false) - Number(b.online === false),
                );
                return sorted.map((n) => {
                  const target = n.hostname || n.name;
                  const online = n.online !== false;
                  return html`<button type="button" class="${`tac-device-btn ${state.exitNode === target ? 'selected' : ''}`}" data-exit-target="${target}" data-testid="${`exit-device-${target}`}" @click="${() => applyExitNode(target, { fromUserGesture: true })}"><span>${target}</span><span class="tac-device-meta"><span class="${online ? 'tac-dot ok' : 'tac-dot'}"></span><span>${online ? 'Online' : 'Offline'}</span></span></button>`.key(String(n.id));
                });
              }}
            </div>
            <div
              class="tac-banner warn"
              data-testid="outer-exit-guidance"
              style="${() => (state.exitNodes.length === 0 ? 'display:block;' : 'display:none;')}"
            >
              No Exit Nodes are advertised on your tailnet yet. On the machine hosting your Taildrive share, run
              <code class="tac-mono">tailscale set --advertise-exit-node</code> and approve it in Tailscale Admin
              (Mullvad exit nodes are not supported in browser mode).
            </div>
            <div class="tac-row" style="justify-content:flex-end;">
              <button
                type="button"
                class="tac-btn danger"
                @click="${() => void wipeAndLogout()}"
              >
                Sign out
              </button>
            </div>
          </div>

          <div
            style="${() => (activeStep() === 3 ? 'display:flex;flex-direction:column;gap:12px;' : 'display:none;')}"
          >
            <h3 class="tac-welcome-heading">Unlock your shared folders</h3>
            <p class="tac-step-desc">
              One quick approval lets Tailbox open your photos, documents, and videos securely.
            </p>
            <div
              class="tac-callout"
              data-testid="inner-auth-url"
              style="${() => (state.innerAuthUrl ? 'display:flex;' : 'display:none;')}"
            >
              <div class="tac-callout-title">Final step</div>
              <a
                class="tac-btn primary tac-btn-cta"
                href="${() => state.innerAuthUrl}"
                target="_blank"
                rel="noreferrer"
              >
                Unlock Shared Folders →
              </a>
              <div class="tac-step-hint">
                Opens in a new tab. Your folders will appear automatically once approved.
              </div>
              <div class="tac-callout-url tac-mono">${() => state.innerAuthUrl}</div>
            </div>
            <div
              class="wo-loader-wrap"
              style="${() => (!state.innerAuthUrl ? 'display:flex;' : 'display:none;')}"
            >
              <div class="wo-loader" role="status" aria-live="polite">
                ${wipeoutSpinnerSvgTemplate()}
                <div class="wo-loader-label" data-testid="guest-stage-label">
                  ${() => (state.bootStage.startsWith('guest-') ? 'BOOTING GUEST' : 'UNLOCKING FILES')}
                </div>
                <div class="wo-loader-sub" data-testid="guest-stage-detail">
                  ${() => state.bootDetail || `Preparing secure folder access (${state.innerState})...`}
                </div>
                <div class="wo-loader-progress-track">
                  <div
                    class="${() => `wo-loader-progress-fill ${state.bootPercent === null ? 'indeterminate' : ''}`}"
                    style="${() => (state.bootPercent !== null ? `width:${state.bootPercent}%;` : 'width:38%;')}"
                  ></div>
                </div>
              </div>
            </div>
            <div
              class="tac-banner err"
              style="${() => (state.quad100Error ? 'display:block;' : 'display:none;')}"
            >
              ${() => state.quad100Error}
            </div>
            <div class="tac-row" style="gap:8px;flex-wrap:wrap;">
              <button class="tac-btn" @click="${() => retryInnerLogin()}">
                Try again
              </button>
              <button
                type="button"
                class="tac-btn"
                data-testid="btn-step3-change-exit"
                @click="${() => {
                  state.exitNodePickerForced = true;
                }}"
              >
                Change home device
              </button>
            </div>
          </div>

          <div
            class="tac-banner err"
            data-testid="drawer-error"
            style="${() => (state.lastError ? 'display:block;' : 'display:none;')}"
          >
            ${() => state.lastError}
          </div>

          <button
            class="tac-btn"
            style="${() => (state.canInstallPwa ? 'display:inline-flex;' : 'display:none;')}"
            @click="${() => void triggerPwaInstall()}"
          >
            Install Tailbox App
          </button>
          <div
            class="tac-pwa-tip"
            style="${() => (!state.canInstallPwa && state.isIosSafariInstallable ? 'display:block;' : 'display:none;')}"
          >
            Save as an app on iPhone/iPad: tap <strong>Share</strong>, then
            <strong>Add to Home Screen</strong>.
          </div>
        </div>

        <wa-details summary="Advanced settings">
          <div style="display:flex;flex-direction:column;gap:10px;padding-top:10px;">
            <label class="tac-field">
              <span class="tac-micro-label">Session expiry</span>
              <select
                data-testid="select-session-ttl"
                class="tac-select"
                value="${() => String(state.sessionTtlHours)}"
                @change="${(e: Event) => {
                  const hours = Number((e.target as HTMLSelectElement).value) || 24;
                  state.sessionTtlHours = hours;
                  void persistIfEnabled();
                }}"
              >
                <option value="24" selected="${() => state.sessionTtlHours === 24}">1 day (Default)</option>
                <option value="12" selected="${() => state.sessionTtlHours === 12}">12 hours</option>
                <option value="168" selected="${() => state.sessionTtlHours === 168}">7 days</option>
              </select>
            </label>

            <label class="tac-field">
              <span class="tac-micro-label">Exit node hostname (manual)</span>
              <input
                data-testid="input-exit-node"
                class="tac-input"
                type="text"
                placeholder="e.g. home-mac"
                value="${() => state.exitNode}"
                @input="${(e: Event) => {
                  state.exitNode = (e.target as HTMLInputElement).value;
                }}"
              />
            </label>

            <label class="tac-row" style="font-size:12.5px;color:var(--tac-text-secondary);cursor:pointer;">
              <input
                type="checkbox"
                checked="${() => state.persistState}"
                @change="${(e: Event) => {
                  state.persistState = (e.target as HTMLInputElement).checked;
                  void persistIfEnabled();
                }}"
              />
              <span>Remember this device (never stores auth keys)</span>
            </label>

            <div style="font-size:12px;color:var(--tac-text-secondary);">
              Optional: a reusable auth key from
              <a class="tac-link" href="https://login.tailscale.com/admin/settings/keys" target="_blank" rel="noreferrer">
                Tailscale Admin Keys
              </a>
              signs in both devices automatically.
            </div>

            <label class="tac-field">
              <span class="tac-micro-label">Outer pre-auth key</span>
              <input
                data-testid="input-outer-key"
                class="tac-input"
                type="password"
                placeholder="tskey-auth-..."
                value="${() => state.outerAuthKey}"
                @input="${(e: Event) => {
                  state.outerAuthKey = (e.target as HTMLInputElement).value;
                }}"
              />
            </label>

            <label class="tac-field">
              <span class="tac-micro-label">Inner pre-auth key</span>
              <input
                data-testid="input-inner-key"
                class="tac-input"
                type="password"
                placeholder="tskey-auth-... (defaults to outer)"
                value="${() => state.innerAuthKey}"
                @input="${(e: Event) => {
                  state.innerAuthKey = (e.target as HTMLInputElement).value;
                }}"
              />
            </label>

            <label class="tac-field">
              <span class="tac-micro-label">Control server URL (Headscale)</span>
              <input
                data-testid="input-control-url"
                class="tac-input"
                type="text"
                placeholder="https://controlplane.tailscale.com"
                value="${() => state.controlUrl}"
                @input="${(e: Event) => {
                  state.controlUrl = (e.target as HTMLInputElement).value;
                }}"
              />
            </label>

            <label class="tac-field">
              <span class="tac-micro-label">Inner control URL (optional)</span>
              <input
                data-testid="input-inner-control-url"
                class="tac-input"
                type="text"
                placeholder="Defaults to control server URL"
                value="${() => state.innerControlUrl}"
                @input="${(e: Event) => {
                  state.innerControlUrl = (e.target as HTMLInputElement).value;
                }}"
              />
            </label>

            <label class="tac-field">
              <span class="tac-micro-label">Control public key (Headscale mkey:...)</span>
              <input
                data-testid="input-control-pubkey"
                class="tac-input"
                type="text"
                placeholder="mkey:..."
                value="${() => state.controlPublicKey}"
                @input="${(e: Event) => {
                  state.controlPublicKey = (e.target as HTMLInputElement).value;
                }}"
              />
            </label>

            <label class="tac-field">
              <span class="tac-micro-label">Test harness CA cert PEM</span>
              <textarea
                data-testid="input-ca-cert"
                class="tac-input"
                rows="2"
                placeholder="Local Headscale test only"
                @input="${(e: Event) => {
                  state.caCertPem = (e.target as HTMLTextAreaElement).value;
                }}"
              ></textarea>
            </label>

            <label class="tac-field">
              <span class="tac-micro-label">Inner routing strategy</span>
              <select
                data-testid="select-strategy"
                class="tac-select"
                value="${() => state.strategy}"
                @change="${(e: Event) => {
                  state.strategy = (e.target as HTMLSelectElement).value as typeof state.strategy;
                }}"
              >
                <option value="auto" selected="${() => state.strategy === 'auto'}">auto (default: path-b1-tun)</option>
                <option value="path-b1-tun" selected="${() => state.strategy === 'path-b1-tun'}">path-b1-tun (tailscale1 + fwmark 0x52)</option>
                <option value="path-a-http" selected="${() => state.strategy === 'path-a-http'}">path-a-http (userspace HTTP proxy)</option>
                <option value="path-a-socks5" selected="${() => state.strategy === 'path-a-socks5'}">path-a-socks5 (userspace SOCKS5)</option>
              </select>
            </label>

            <div class="tac-row">
              <button
                class="tac-btn primary"
                disabled="${() => state.booting}"
                @click="${() => void bootDoubleHop({ fromUserGesture: true })}"
              >
                Connect with settings
              </button>
              <button
                class="tac-btn danger"
                @click="${() => void wipeAndLogout()}"
              >
                Reset &amp; Sign out
              </button>
            </div>

            <div class="tac-field">
              <span class="tac-micro-label">Connection log</span>
              <div class="tac-log" data-testid="connection-log">
                ${() => state.logs.slice(-10).join('\n') || 'Idle.'}
              </div>
            </div>
          </div>
        </wa-details>
      </div>
    </div>
  </div>
`;
