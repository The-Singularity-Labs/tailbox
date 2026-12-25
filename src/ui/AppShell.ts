import { html } from '@arrow-js/core';
import { state } from '../state/store.ts';
import { TelemetryBar } from './TelemetryBar.ts';
import { ShareTree } from './ShareTree.ts';
import { FileTable } from './FileTable.ts';
import { ViewerWell } from './ViewerWell.ts';
import { ConnectionDrawer } from './ConnectionDrawer.ts';
import { InspectorDrawer } from './InspectorDrawer.ts';
import { IndexPromptModal } from './IndexPromptModal.ts';
import { AmbientBackdrop } from './MotionGraphics.ts';
import { svgEl } from './icons.ts';

export const AppShell = () => html`
  <div class="tac-console">
    ${AmbientBackdrop()}
    <div class="sr-only" aria-live="polite" data-testid="aria-live">${() => state.announcement}</div>

    ${TelemetryBar()}

    <div class="${() => `tac-workspace mobile-pane-${state.mobilePane} ${state.viewerMaximized ? 'viewer-max' : ''}`}">
      <wa-split-panel position="20" class="tac-split-outer">
        <div slot="start" class="tac-slot-fill">
          ${ShareTree()}
        </div>
        <div slot="end" class="tac-slot-fill">
          <wa-split-panel position="54" class="tac-split-inner">
            <div slot="start" class="tac-slot-fill">
              ${FileTable()}
            </div>
            <div slot="end" class="tac-slot-fill">
              ${ViewerWell()}
            </div>
          </wa-split-panel>
        </div>
      </wa-split-panel>
    </div>

    <nav class="tac-mobile-nav" aria-label="Workspace sections" data-testid="mobile-nav">
      <button
        class="${() => `tac-mobile-tab ${state.mobilePane === 'shares' ? 'active' : ''}`}"
        data-testid="mobile-tab-shares"
        @click="${() => {
          state.mobilePane = 'shares';
        }}"
      >
        ${svgEl('drive', 16)}
        <span>Shares</span>
      </button>
      <button
        class="${() => `tac-mobile-tab ${state.mobilePane === 'files' ? 'active' : ''}`}"
        data-testid="mobile-tab-files"
        @click="${() => {
          state.mobilePane = 'files';
        }}"
      >
        ${svgEl('folder', 16)}
        <span>Files</span>
      </button>
      <button
        class="${() => `tac-mobile-tab ${state.mobilePane === 'viewer' ? 'active' : ''}`}"
        data-testid="mobile-tab-viewer"
        @click="${() => {
          state.mobilePane = 'viewer';
        }}"
      >
        ${svgEl('text', 16)}
        <span>${() => (state.openTabs.length > 0 ? `Viewer (${state.openTabs.length})` : 'Viewer')}</span>
      </button>
    </nav>

    ${ConnectionDrawer()}
    ${InspectorDrawer()}
    ${IndexPromptModal()}
  </div>
`;
