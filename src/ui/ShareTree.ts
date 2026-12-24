import { html, type ArrowTemplate } from '@arrow-js/core';
import { navigateTo, refreshTreeRoot, state, toggleTreeNode, treeNodeMap } from '../state/store.ts';
import { iconForEntry, svgEl } from './icons.ts';

function collectVisiblePaths(paths: string[], out: string[] = []): string[] {
  for (const p of paths) {
    const node = treeNodeMap.get(p);
    if (!node) continue;
    out.push(p);
    if (node.expanded && node.childPaths.length > 0) {
      collectVisiblePaths(node.childPaths, out);
    }
  }
  return out;
}

function renderNodeRow(path: string): ArrowTemplate {
  const getNode = () => {
    void state.treeVersion;
    return treeNodeMap.get(path);
  };
  return html`
    <div
      class="${() => `tac-tree-row ${state.currentPath === path ? 'active' : ''}`}"
      style="${() => {
        const n = getNode();
        const padLeft = 8 + Math.max(0, (n?.depth ?? 1) - 1) * 14;
        return `padding-left:${padLeft}px;`;
      }}"
      role="treeitem"
      aria-expanded="${() => String(Boolean(getNode()?.expanded))}"
      aria-selected="${() => String(state.currentPath === path)}"
      data-path="${path}"
      @click="${() => {
        void toggleTreeNode(path, true);
        void navigateTo(path);
        const node = treeNodeMap.get(path);
        if (node && node.depth >= 3) {
          state.mobilePane = 'files';
        }
      }}"
    >
      <button
        class="tac-tree-twisty"
        aria-label="Toggle folder"
        @click="${(e: Event) => {
          e.stopPropagation();
          void toggleTreeNode(path);
        }}"
      >
        ${() => {
          const n = getNode();
          if (n?.loading) return html`<wa-spinner style="font-size:10px;"></wa-spinner>`;
          return svgEl(n?.expanded ? 'chevronDown' : 'chevronRight', 12);
        }}
      </button>
      ${() => {
        const n = getNode();
        return svgEl(iconForEntry(n?.name ?? '', true, n?.depth ?? 1), 14, 'tac-tree-icon');
      }}
      <span class="tac-tree-label">${() => getNode()?.name ?? ''}</span>
      ${() => {
        const n = getNode();
        if (n?.access === 'ro') return html`<wa-badge variant="warning" class="tac-access-badge">RO</wa-badge>`;
        if (n?.access === 'rw' && n.depth === 3) return html`<wa-badge variant="success" class="tac-access-badge">RW</wa-badge>`;
        return '';
      }}
    </div>
  `.key(path);
}

export const ShareTree = () => html`
  <nav class="tac-sidebar" aria-label="Taildrive Shares">
    <div class="tac-pane-header">
      <span class="tac-pane-title">Folders</span>
      <button
        class="tac-icon-btn"
        title="Refresh folders"
        data-testid="btn-refresh-tree"
        @click="${() => void refreshTreeRoot()}"
      >
        ${svgEl('refresh', 13)}
      </button>
    </div>
    <div class="tac-tree-scroll" role="tree" data-testid="share-tree">
      ${() => {
        // Touch treeVersion so ArrowJS re-computes visible flattened tree on lazy expand
        void state.treeVersion;
        if (state.treeRootPaths.length === 0) {
          return [
            html`
              <div class="tac-empty-mini">
                ${() => (state.quad100Ok ? 'No shared folders yet.' : 'Sign in to browse your shared folders.')}
              </div>
            `.key('__empty__'),
          ];
        }
        return collectVisiblePaths(state.treeRootPaths).map((p) => renderNodeRow(p));
      }}
    </div>
  </nav>
`;
