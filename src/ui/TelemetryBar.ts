import { html } from '@arrow-js/core';
import { goHome, state, toggleTheme } from '../state/store.ts';
import { svgEl } from './icons.ts';

function statusText(): string {
  if (state.quad100Ok) return 'Connected';
  if (state.outerState === 'running' && !state.outerExitUsable) return 'Pick device';
  if (state.outerState === 'running' || state.innerAuthUrl || state.outerAuthUrl) return 'Finish setup';
  if (state.booting || state.outerState === 'connecting') return 'Connecting...';
  return 'Not signed in';
}

function statusDotClass(): string {
  if (state.quad100Ok) return 'tac-dot ok';
  if (state.booting || state.outerState === 'running' || state.outerState === 'connecting' || state.outerAuthUrl || state.innerAuthUrl) {
    return 'tac-dot warn';
  }
  return 'tac-dot';
}

export const TelemetryBar = () => html`
  <header class="tac-topbar" role="banner">
    <button
      type="button"
      class="tac-brand tac-brand-btn"
      data-testid="btn-brand-home"
      title="Return home"
      @click="${() => void goHome()}"
    >
      <img class="tac-brand-mark" src="${`${import.meta.env.BASE_URL}icons/tailbox.svg?v=2`}" alt="Tailbox" />
      <span>Tailbox</span>
      <wa-badge
        variant="neutral"
        class="tac-access-badge"
        style="${() => (state.mode === 'mock' ? 'display:inline-flex;' : 'display:none;')}"
      >Demo</wa-badge>
    </button>

    <button
      class="tac-pill tac-pill-btn tac-pill-compact-mobile"
      data-testid="pill-status"
      title="Connection status"
      @click="${() => {
        state.connectionDrawerOpen = true;
      }}"
    >
      <span class="${() => statusDotClass()}"></span>
      <span>${() => statusText()}</span>
    </button>

    <div style="flex:1;"></div>

    <button
      class="tac-pill tac-pill-btn"
      style="${() => (state.transfers.some((t) => t.status === 'uploading') ? 'display:inline-flex;' : 'display:none;')}"
      @click="${() => {
        state.inspectorDrawerOpen = true;
      }}"
    >
      <span class="tac-dot warn"></span>
      <span>${() => `Uploading ${state.transfers.filter((t) => t.status === 'uploading').length}`}</span>
    </button>

    <button
      class="tac-pill tac-pill-btn"
      data-testid="pill-indexing"
      title="View search indexing progress"
      style="${() => (state.indexing ? 'display:inline-flex;' : 'display:none;')}"
      @click="${() => {
        state.connectionDrawerOpen = true;
      }}"
    >
      <span class="tac-dot warn"></span>
      <span>${() => `Indexing ${state.indexPercent}% (${state.indexFileCount} files)`}</span>
    </button>

    <button
      class="tac-btn tac-btn-xs"
      data-testid="btn-toggle-theme"
      title="${() => (state.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode')}"
      aria-label="${() => (state.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode')}"
      @click="${() => toggleTheme()}"
    >
      ${() => svgEl(state.theme === 'dark' ? 'sun' : 'moon', 14)}
    </button>

    <button
      class="tac-btn tac-btn-xs"
      data-testid="btn-open-inspector"
      title="File details &amp; diagnostics"
      @click="${() => {
        state.inspectorDrawerOpen = !state.inspectorDrawerOpen;
      }}"
    >
      ${svgEl('info', 14)}
      <span class="tac-hide-mobile">Details</span>
    </button>

    <button
      class="tac-btn tac-btn-xs primary"
      data-testid="btn-open-connect"
      title="Account &amp; connection"
      @click="${() => {
        state.connectionDrawerOpen = true;
      }}"
    >
      ${svgEl('settings', 14)}
      <span>Account</span>
    </button>
  </header>
`;
