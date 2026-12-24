import { html } from '@arrow-js/core';
import { goHome, state, toggleTheme } from '../state/store.ts';
import { svgEl } from './icons.ts';

function statusText(): string {
  if (state.quad100Ok) return 'Connected';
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
      <img class="tac-brand-mark" src="${`${import.meta.env.BASE_URL}icons/tailbox.svg`}" alt="Tailbox" />
      <span>Tailbox</span>
      ${() =>
        state.mode === 'mock'
          ? [html`<wa-badge variant="neutral" class="tac-access-badge">Demo</wa-badge>`.key('demo-badge')]
          : []}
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

    ${() => {
      const active = state.transfers.filter((t) => t.status === 'uploading').length;
      return active > 0
        ? [
            html`
              <button
                class="tac-pill tac-pill-btn"
                @click="${() => {
                  state.inspectorDrawerOpen = true;
                }}"
              >
                <span class="tac-dot warn"></span>
                <span>Uploading ${active}</span>
              </button>
            `.key('uploading-pill'),
          ]
        : [];
    }}

    ${() =>
      state.indexing
        ? [
            html`
              <button
                class="tac-pill tac-pill-btn"
                data-testid="pill-indexing"
                title="View search indexing progress"
                @click="${() => {
                  state.connectionDrawerOpen = true;
                }}"
              >
                <span class="tac-dot warn"></span>
                <span>${() => `Indexing ${state.indexPercent}% (${state.indexFileCount})`}</span>
              </button>
            `.key('indexing-pill'),
          ]
        : []}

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
