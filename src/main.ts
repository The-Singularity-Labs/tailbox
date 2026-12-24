import '@awesome.me/webawesome/dist/styles/themes/default.css';
import '@awesome.me/webawesome/dist/styles/native.css';
import '@awesome.me/webawesome/dist/components/split-panel/split-panel.js';
import '@awesome.me/webawesome/dist/components/breadcrumb/breadcrumb.js';
import '@awesome.me/webawesome/dist/components/breadcrumb-item/breadcrumb-item.js';
import '@awesome.me/webawesome/dist/components/dialog/dialog.js';
import '@awesome.me/webawesome/dist/components/badge/badge.js';
import '@awesome.me/webawesome/dist/components/skeleton/skeleton.js';
import '@awesome.me/webawesome/dist/components/spinner/spinner.js';
import '@awesome.me/webawesome/dist/components/details/details.js';
import { unregisterIconLibrary } from '@awesome.me/webawesome/dist/components/icon/library.js';
import './styles/tactical-theme.css';

// Disable Web Awesome's default Font Awesome CDN icon resolver so the build stays 100% self-hosted.
unregisterIconLibrary('default');

import { AppShell } from './ui/AppShell.ts';
import { bindViewerHostLoop } from './ui/ViewerWell.ts';
import {
  checkWorkerHealthOnResume,
  dismissIndexPrompt,
  handlePopState,
  openDeepLink,
  parseHashPath,
  registerServiceWorker,
  restoreSavedSession,
  setDeferredInstallPrompt,
  state,
} from './state/store.ts';

function bindGlobalShortcuts(): void {
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const input = document.getElementById('tac-filter-input') as HTMLInputElement | null;
      input?.focus();
      input?.select();
    } else if (e.key === 'Escape') {
      if (state.activeDialog !== 'none') {
        state.activeDialog = 'none';
      } else if (state.indexPromptOpen) {
        dismissIndexPrompt();
      } else if (state.inspectorDrawerOpen) {
        state.inspectorDrawerOpen = false;
      } else if (state.connectionDrawerOpen) {
        state.connectionDrawerOpen = false;
      } else if (state.viewerMaximized) {
        state.viewerMaximized = false;
      }
    }
  });
}

async function init(): Promise<void> {
  const root = document.getElementById('app');
  if (root) {
    AppShell()(root);
    bindViewerHostLoop();
  }
  bindGlobalShortcuts();
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    setDeferredInstallPrompt(e);
  });
  window.addEventListener('appinstalled', () => {
    setDeferredInstallPrompt(null);
  });
  window.addEventListener('hashchange', () => {
    if (!state.quad100Ok && state.mode !== 'mock') return;
    const target = parseHashPath();
    if (target) void openDeepLink(target, { skipHash: true });
  });
  window.addEventListener('popstate', () => {
    void handlePopState();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void checkWorkerHealthOnResume();
    }
  });
  await registerServiceWorker();
  await restoreSavedSession();
}

void init();
