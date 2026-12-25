import { test, expect } from '@playwright/test';

test('3-zone Tactical Console UI, keyboard nav, CRUD, RO 403, and multi-tab viewers (?mock=1)', async ({ page }) => {
  const errors: string[] = [];
  const externalRequests: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('request', (req) => {
    const u = req.url();
    if (/^https?:\/\//i.test(u) && !u.startsWith('http://127.0.0.1:4173')) {
      externalRequests.push(u);
    }
  });

  await page.addInitScript(() => {
    localStorage.setItem('tailbox_index_prompt_seen_v1', '1');
  });
  await page.goto('/?mock=1');

  // Top bar friendly status pill & mock state
  await expect(page.getByTestId('pill-status')).toContainText('Connected');

  // Verify PWA manifest is served cleanly with standalone display and versioned icons
  const manifest = await page.evaluate(async () => {
    const res = await fetch('/manifest.webmanifest?v=2');
    const json = await res.json();
    const iconStatuses = await Promise.all(
      (json.icons || []).map(async (ic: { src: string }) => {
        const r = await fetch(`/${ic.src}`);
        return { src: ic.src, status: r.status };
      }),
    );
    return { status: res.status, json, iconStatuses };
  });
  expect(manifest.status).toBe(200);
  expect(manifest.json.display).toBe('standalone');
  expect(manifest.json.short_name).toBe('Tailbox');
  for (const ic of manifest.iconStatuses) {
    expect(ic.src).toContain('?v=2');
    expect(ic.status).toBe(200);
  }

  // Lazy Share Tree expansion: taildrive.test -> nas-01 -> mediarw / docsro
  const tree = page.getByTestId('share-tree');
  await expect(tree).toContainText('taildrive.test');
  await tree.getByText('taildrive.test').click();
  await expect(tree).toContainText('nas-01');
  await tree.getByText('nas-01').click();
  await expect(tree).toContainText('mediarw');
  await expect(tree).toContainText('docsro');

  // Navigate to mediarw share and open Markdown, Code, Image, and Hex viewers in tabs
  await tree.getByText('mediarw').click();
  await expect(page.getByTestId('entry-table')).toContainText('notes.md');
  await expect(page.getByTestId('entry-table')).toContainText('bridge.ts');

  // Single click shows metadata in the right side pane; Enter / double-click opens preview tab
  await page.getByTestId('row-notes.md').click();
  await expect(page.getByTestId('side-file-metadata')).toContainText('notes.md');
  await expect(page.getByTestId('btn-side-copy-direct-link')).toBeVisible();
  await page.getByTestId('btn-side-copy-direct-link').click();
  await expect(page.getByTestId('banner-ok')).toContainText(/Copied direct Taildrive link|100\.100\.100\.100:8080/);
  await page.getByTestId('file-table-wrap').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tab-notes.md')).toBeVisible();
  await expect(page.getByTestId('viewer-body')).toContainText('Tactical Field Notes');

  // Open TypeScript code viewer tab
  await page.getByTestId('row-bridge.ts').dblclick();
  await expect(page.getByTestId('tab-bridge.ts')).toBeVisible();
  await expect(page.getByTestId('viewer-body')).toContainText('FrameHeader');

  // Open binary hex viewer tab
  await page.getByTestId('row-sample-range.bin').dblclick();
  await expect(page.getByTestId('tab-sample-range.bin')).toBeVisible();
  await expect(page.getByTestId('viewer-body')).toContainText('00000000');

  // Maximize & restore viewer
  await page.getByTestId('btn-toggle-maximize').click();
  await page.keyboard.press('Escape');

  // Dark mode toggle & persistence in classList + localStorage
  await expect(page.locator('html')).toHaveClass(/wa-light/);
  await page.getByTestId('btn-toggle-theme').click();
  await expect(page.locator('html')).toHaveClass(/wa-dark/);
  const savedTheme = await page.evaluate(() => localStorage.getItem('tailbox_theme_v1'));
  expect(savedTheme).toBe('dark');
  await page.getByTestId('btn-toggle-theme').click();
  await expect(page.locator('html')).toHaveClass(/wa-light/);

  // Thumbnail grid view: zero auto-fetches by default; per-card Preview + top-bar Load Previews + LRU cache
  await page.getByTestId('btn-view-grid').click();
  await expect(page.getByTestId('entry-grid')).toBeVisible();
  await expect(page.getByTestId('card-pixel.png')).toBeVisible();
  await expect(page.getByTestId('card-pixel.png').locator('img.tac-thumb-media')).toBeHidden();
  await expect(page.getByTestId('btn-load-thumb-pixel.png')).toBeVisible();
  await expect(page.getByTestId('btn-load-all-thumbs')).toContainText('Load Previews (2)');

  // Per-file button loads only pixel.png; cover.png stays unloaded
  await page.getByTestId('btn-load-thumb-pixel.png').click();
  await expect(page.getByTestId('card-pixel.png').locator('img.tac-thumb-media')).toBeVisible();
  await expect(page.getByTestId('card-cover.png').locator('img.tac-thumb-media')).toBeHidden();
  await expect(page.getByTestId('btn-load-all-thumbs')).toContainText('Load Previews (1)');

  // Top-bar Load Previews loads remaining folder thumbnails and caches them in LRU
  await page.getByTestId('btn-load-all-thumbs').click();
  await expect(page.getByTestId('card-cover.png').locator('img.tac-thumb-media')).toBeVisible();
  await expect(page.getByTestId('btn-load-all-thumbs')).toBeHidden();

  await page.getByTestId('card-pixel.png').click();
  await expect(page.getByTestId('side-file-metadata')).toContainText('pixel.png');
  await page.getByTestId('btn-view-list').click();
  await expect(page.getByTestId('entry-table')).toBeVisible();

  // CRUD: create folder in mediarw
  await page.getByTestId('btn-mkdir-open').click();
  await page.getByTestId('dialog-mkdir-input').fill('ops-logs');
  await page.getByTestId('dialog-mkdir-confirm').click();
  await expect(page.getByTestId('entry-table')).toContainText('ops-logs');

  // Navigate to docsro and verify JSON + CSV viewers and RO 403 enforcement
  await tree.getByText('docsro').click();
  await expect(page.getByTestId('entry-table')).toContainText('policy.json');
  await page.getByTestId('row-policy.json').dblclick();
  await expect(page.getByTestId('viewer-body')).toContainText('tailscale.com/cap/drive');

  await page.getByTestId('row-telemetry.csv').dblclick();
  await expect(page.getByTestId('viewer-body')).toContainText('exit-home');

  await page.getByTestId('btn-mkdir-open').click();
  await page.getByTestId('dialog-mkdir-input').fill('should-fail');
  await page.getByTestId('dialog-mkdir-confirm').click();
  await expect(page.getByTestId('banner-error')).toContainText(/403|denied/i);

  // Open Inspector Drawer and verify rich metadata readout & Reboot Tunnel button
  await page.getByTestId('btn-open-inspector').click();
  await expect(page.getByTestId('drawer-inspector')).toHaveClass(/open/);
  await expect(page.getByTestId('file-details-card')).toContainText('telemetry.csv');
  await expect(page.getByTestId('btn-reboot-tunnel')).toBeVisible();
  await page.keyboard.press('Escape');

  // Copy share link button sets success banner
  await page.getByTestId('btn-copy-folder-link').click();
  await expect(page.getByTestId('banner-ok')).toContainText(/Copied share link|http/);

  // Open Spreadsheet (.xlsx) viewer and switch sheets
  await tree.getByText('mediarw').click();
  await expect(page.getByTestId('entry-table')).toContainText('budget.xlsx');
  await page.getByTestId('row-budget.xlsx').dblclick();
  await expect(page.getByTestId('sheet-tabs')).toContainText('Summary', { timeout: 10_000 });
  await expect(page.getByTestId('sheet-host')).toContainText('Groceries');
  await page.getByTestId('sheet-tabs').getByText('Devices').click();
  await expect(page.getByTestId('sheet-host')).toContainText('Home exit node');

  // Open EPUB reader, verify render and last-page persistence in localStorage
  await page.getByTestId('row-story.epub').dblclick();
  await expect(page.getByTestId('epub-status')).not.toContainText('Loading book...', { timeout: 10_000 });
  await expect(page.getByTestId('epub-host').locator('iframe')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('epub-next').click();
  await page.waitForTimeout(400);
  const savedCfi = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('tailbox_epub_pos_v1:') && k.includes('story.epub'));
    return key ? JSON.parse(localStorage.getItem(key) || '{}').cfi : '';
  });
  expect(savedCfi).toBeTruthy();

  // Regression: open Connected modal, click "Open my files", and close all viewer tabs (zero expressionPool errors)
  await page.getByTestId('btn-open-connect').click();
  await expect(page.getByTestId('drawer-connection')).toHaveClass(/open/);
  await page.getByTestId('btn-open-files').click();
  await expect(page.getByTestId('drawer-connection')).not.toHaveClass(/open/);
  while ((await page.locator('.tac-tab-close').count()) > 0) {
    await page.locator('.tac-tab-close').first().click();
  }
  await expect(page.getByTestId('select-viewer-plugin')).toBeHidden();

  // Verify zero app console/page errors (ignore harmless epubjs sandbox/unload notices)
  const unexpectedErrors = errors.filter(
    (msg) =>
      !msg.includes('Permissions policy violation: unload') &&
      !msg.includes("Blocked script execution in 'about:srcdoc'"),
  );
  expect(unexpectedErrors).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test('Hash deep-link opens target folder and file directly (?mock=1#/path)', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('tailbox_index_prompt_seen_v1', '1');
  });
  await page.goto('/?mock=1#/taildrive.test/nas-01/mediarw/notes.md');
  await expect(page.getByTestId('entry-table')).toContainText('notes.md');
  await expect(page.getByTestId('tab-notes.md')).toBeVisible();
  await expect(page.getByTestId('viewer-body')).toContainText('Tactical Field Notes');
});

test('Live onboarding shows editable tailbox-<hex> device name on Step 1', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('drawer-connection')).toHaveClass(/open/);
  const nameInput = page.getByTestId('input-device-name');
  await expect(nameInput).toBeVisible();
  const initialName = await nameInput.inputValue();
  expect(initialName).toMatch(/^tailbox-[0-9a-f]{4}$/);
  await nameInput.fill('mom-iphone');
  await expect(nameInput).toHaveValue('mom-iphone');
});

test('Mobile viewport (390x844): single-pane nav, single-tap open, drawer fit, no horizontal overflow', async ({ page }) => {
  const errors: string[] = [];
  const externalRequests: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('request', (req) => {
    const u = req.url();
    if (/^https?:\/\//i.test(u) && !u.startsWith('http://127.0.0.1:4173')) {
      externalRequests.push(u);
    }
  });

  await page.addInitScript(() => {
    localStorage.setItem('tailbox_index_prompt_seen_v1', '1');
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?mock=1');

  await expect(page.getByTestId('mobile-nav')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  expect(overflow).toBe(true);

  // Switch to Shares pane and drill down to mediarw (auto-switches to Files)
  await page.getByTestId('mobile-tab-shares').click();
  const tree = page.getByTestId('share-tree');
  await expect(tree).toContainText('taildrive.test');
  await tree.getByText('taildrive.test').click();
  await expect(tree).toContainText('nas-01');
  await tree.getByText('nas-01').click();
  await expect(tree).toContainText('mediarw');
  await tree.getByText('mediarw').click();

  // Single-tap file opens metadata first on mobile (does NOT auto-preview)
  await expect(page.getByTestId('entry-table')).toContainText('notes.md');
  await page.getByTestId('row-notes.md').click();
  await expect(page.getByTestId('side-file-metadata')).toBeVisible();
  await expect(page.getByTestId('side-file-metadata')).toContainText('notes.md');
  await expect(page.getByTestId('tab-notes.md')).toHaveCount(0);
  await expect(page.getByTestId('btn-side-open')).toBeVisible();
  await page.getByTestId('btn-side-open').click();
  await expect(page.getByTestId('viewer-body')).toBeVisible();
  await expect(page.getByTestId('viewer-body')).toContainText('Tactical Field Notes');
  await expect(page.getByTestId('mobile-tab-viewer')).toContainText('Viewer (1)');

  // Onboarding modal fits within 390px viewport
  await page.getByTestId('btn-open-connect').click();
  await expect(page.getByTestId('drawer-connection')).toHaveClass(/open/);
  const cardWidth = await page
    .getByTestId('drawer-connection')
    .locator('.tac-modal-card')
    .evaluate((el) => el.getBoundingClientRect().width);
  expect(cardWidth).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');

  const overflowAfter = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  expect(overflowAfter).toBe(true);
  expect(errors).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test('Home button, browser Back history, ?open= deep link, and native Share File', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('tailbox_index_prompt_seen_v1', '1');
    (window as any).__sharedCalls = [];
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: (data: any) => Boolean(data?.files?.length),
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: any) => {
        (window as any).__sharedCalls.push({
          title: data?.title,
          fileCount: data?.files?.length ?? 0,
          fileName: data?.files?.[0]?.name ?? '',
          fileSize: data?.files?.[0]?.size ?? 0,
        });
      },
    });
  });

  // ?open= query deep-link opens target file directly
  await page.goto('/?mock=1&open=/taildrive.test/nas-01/mediarw/notes.md');
  await expect(page.getByTestId('entry-table')).toContainText('notes.md');
  await expect(page.getByTestId('viewer-body')).toContainText('Tactical Field Notes');

  // Open File Details and trigger native Share File
  await page.getByTestId('btn-open-inspector').click();
  await expect(page.getByTestId('drawer-inspector')).toHaveClass(/open/);
  await page.getByTestId('btn-inspector-share-file').click();
  await expect(page.getByTestId('banner-ok')).toContainText('Shared notes.md');
  const shared = await page.evaluate(() => (window as any).__sharedCalls);
  expect(shared).toHaveLength(1);
  expect(shared[0].fileName).toBe('notes.md');
  expect(shared[0].fileSize).toBeGreaterThan(0);

  // Clicking Tailbox brand returns home and closes inspector
  await page.getByTestId('btn-brand-home').click();
  await expect(page.getByTestId('drawer-inspector')).not.toHaveClass(/open/);
  await expect(page.getByTestId('entry-table')).toContainText('taildrive.test');

  // Browser Back returns to the previous folder/file
  await page.goBack();
  await expect(page.getByTestId('entry-table')).toContainText('notes.md');
});

test('EPUB fullscreen + tap-to-navigate, viewer Share File button, narrow-mobile zero scroll, and unified search index/tags', async ({ page }) => {
  const errors: string[] = [];
  const externalRequests: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (req) => {
    const u = req.url();
    if (/^https?:\/\//i.test(u) && !u.startsWith('http://127.0.0.1:4173')) {
      externalRequests.push(u);
    }
  });

  // 1. Narrow mobile viewport (412x915): single-item root folder has zero outer scroll & zero horizontal table scroll
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto('/?mock=1');
  await expect(page.getByTestId('entry-table')).toContainText('taildrive.test');
  const metrics = await page.evaluate(() => {
    const tableWrap = document.querySelector('.tac-table-scroll') as HTMLElement | null;
    return {
      docScrollH: document.documentElement.scrollHeight,
      docClientH: document.documentElement.clientHeight,
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
      wrapScrollW: tableWrap?.scrollWidth ?? 0,
      wrapClientW: tableWrap?.clientWidth ?? 0,
      wrapScrollH: tableWrap?.scrollHeight ?? 0,
      wrapClientH: tableWrap?.clientHeight ?? 0,
    };
  });
  expect(metrics.docScrollH).toBeLessThanOrEqual(metrics.docClientH);
  expect(metrics.docScrollW).toBeLessThanOrEqual(metrics.docClientW);
  expect(metrics.wrapScrollW).toBeLessThanOrEqual(metrics.wrapClientW);
  expect(metrics.wrapScrollH).toBeLessThanOrEqual(metrics.wrapClientH);

  // 2. First-load one-time Search Index setup prompt opens automatically and runs live indexing
  await expect(page.getByTestId('btn-toggle-global-search')).toHaveCount(0);
  await expect(page.getByTestId('modal-index-prompt')).toHaveClass(/open/);
  await expect(page.getByTestId('modal-index-prompt')).not.toContainText(/sqlite|fts/i);
  await expect(page.getByTestId('btn-prompt-start-index')).toBeDisabled();
  await expect(page.getByTestId('prompt-index-share-mediarw')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('prompt-index-share-docsro')).toBeVisible();

  // Opt in ONLY mediarw inside the first-load prompt and watch live progress to 100%
  await page.getByTestId('prompt-index-share-mediarw').check();
  await expect(page.getByTestId('btn-prompt-start-index')).toBeEnabled();
  await expect(page.getByTestId('btn-prompt-start-index')).toContainText('Start Indexing (1)');
  await page.getByTestId('btn-prompt-start-index').click();
  await expect(page.getByTestId('prompt-index-progress')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('prompt-index-progress')).toContainText('100%', { timeout: 15_000 });
  await expect(page.getByTestId('btn-prompt-done')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('btn-prompt-done').click();
  await expect(page.getByTestId('modal-index-prompt')).not.toHaveClass(/open/);
  await expect(page.getByTestId('banner-ok')).toContainText('Search index ready', { timeout: 15_000 });

  // Verify Account settings shows useful stats without SQLite/FTS jargon
  await page.getByTestId('btn-open-connect').click();
  await expect(page.getByTestId('account-search-index')).toBeVisible();
  await expect(page.getByTestId('account-search-index')).toContainText('Ready');
  await expect(page.getByTestId('account-search-index')).not.toContainText(/sqlite|fts/i);
  const statsText = await page.getByTestId('index-stats').textContent();
  expect(statsText).toContain('Shares');
  expect(statsText).toContain('1 / 2 selected');
  expect(statsText).toContain('Files');
  expect(statsText).toContain('Folders');
  expect(statsText).toContain('Content size');
  expect(statsText).toContain('Descriptions');
  expect(statsText).toContain('Index storage');
  expect(statsText).not.toMatch(/Content size--/);
  expect(statsText).not.toMatch(/Index storage--/);
  await page.getByTestId('btn-open-files').click();

  // Verify reloading does NOT re-show the one-time prompt
  await page.reload();
  await expect(page.getByTestId('entry-table')).toContainText('taildrive.test');
  await expect(page.getByTestId('modal-index-prompt')).not.toHaveClass(/open/);

  // Unified search: navigate to unindexed docsro and verify both in-view (unindexed) & indexed mediarw hits appear together
  await page.goto('/?mock=1#/taildrive.test/nas-01/docsro/');
  await expect(page.getByTestId('row-policy.json')).toBeVisible();
  await page.getByTestId('input-filter').fill('policy');
  await expect(page.getByTestId('row-policy.json')).toBeVisible();
  await expect(page.getByTestId('search-row-policy.json')).toHaveCount(0);
  await page.getByTestId('input-filter').fill('notes');
  await expect(page.getByTestId('search-row-notes.md')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('input-filter').fill('me');
  await expect(page.getByTestId('row-telemetry.csv')).toBeVisible();
  await expect(page.getByTestId('search-row-notes.md')).toBeVisible({ timeout: 10_000 });

  // Now opt in docsro as well and rebuild
  await page.getByTestId('btn-open-connect').click();
  await page.getByTestId('index-share-docsro').check();
  await expect(page.getByTestId('btn-build-index')).toContainText('Rebuild Index (2)');
  await page.getByTestId('btn-build-index').click();
  await expect(page.getByTestId('btn-build-index')).toContainText('Rebuild Index (2)', { timeout: 15_000 });
  await expect(page.getByTestId('index-progress-box')).toContainText('100%', { timeout: 15_000 });
  await expect(page.getByTestId('index-stats')).toContainText('2 / 2 selected');
  await page.getByTestId('btn-open-files').click();
  await page.getByTestId('input-filter').fill('');

  // 3. Navigate to notes.md, verify separate viewer Share File & Copy Link buttons, add custom tags & searchable description
  await page.goto('/?mock=1#/taildrive.test/nas-01/mediarw/notes.md');
  await expect(page.getByTestId('btn-viewer-share-file')).toBeVisible();
  await expect(page.getByTestId('btn-copy-file-link')).toBeVisible();

  await page.getByTestId('btn-open-inspector').click();
  await expect(page.getByTestId('drawer-inspector')).toHaveClass(/open/);
  await expect(page.getByTestId('drawer-inspector')).not.toContainText(/sqlite|fts/i);
  await page.getByTestId('input-inspector-description').fill('Annual homestead backup inventory');
  await page.getByTestId('btn-inspector-save-description').click();
  await expect(page.getByTestId('banner-ok')).toContainText('Saved file description.');
  await page.getByTestId('input-add-tag').fill('family');
  await page.getByTestId('btn-add-tag').click();
  await expect(page.getByTestId('inspector-tag-family')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('input-add-tag').fill('finance');
  await page.getByTestId('btn-add-tag').click();
  await expect(page.getByTestId('inspector-tag-finance')).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Escape');

  // Switch to Files pane on mobile and test description search + tag type-ahead filter
  await page.getByTestId('mobile-tab-files').click();
  await page.getByTestId('input-filter').fill('homestead');
  await expect(page.getByTestId('row-notes.md')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('input-filter').fill('');

  await expect(page.getByTestId('tag-filter-bar')).toBeVisible();
  await page.getByTestId('input-tag-filter').focus();
  await page.getByTestId('input-tag-filter').fill('fi');
  await expect(page.getByTestId('tag-typeahead-menu')).toBeVisible();
  await expect(page.getByTestId('tag-suggestion-finance')).toBeVisible();
  await page.getByTestId('input-tag-filter').press('Enter');
  await expect(page.getByTestId('row-notes.md')).toBeVisible();
  await page.getByTestId('btn-clear-tag-filter').click();

  await page.getByTestId('input-filter').fill('policy');
  await expect(page.getByTestId('search-row-policy.json')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('input-filter').fill('');

  // 4. Export search index, wipe local index state, re-import, and verify files/tags/descriptions restored
  await page.getByTestId('btn-open-connect').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('btn-export-index').click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^tailbox-search-index-.*\.tbidx$/);
  const downloadedPath = await download.path();
  expect(downloadedPath).toBeTruthy();

  // Simulate a fresh user who already sees an existing index prompt flag set, importing the shared index
  await page.evaluate(async () => {
    localStorage.removeItem('tailbox_sqlite_meta_v1');
    localStorage.removeItem('tailbox_sqlite_db_v1');
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('tailbox_sqlite_idb_v1');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });
  await page.reload();
  await expect(page.getByTestId('entry-table')).toContainText('notes.md');
  await page.getByTestId('btn-open-connect').click();
  await page.getByTestId('input-import-index').setInputFiles(downloadedPath!);
  await expect(page.getByTestId('banner-ok')).toContainText('Imported search index:', { timeout: 15_000 });
  await expect(page.getByTestId('index-stats')).toContainText('Descriptions');
  await page.getByTestId('btn-open-files').click();
  await page.goto('/?mock=1#/taildrive.test/nas-01/docsro/');
  await expect(page.getByTestId('row-policy.json')).toBeVisible();
  await page.getByTestId('input-filter').fill('homestead');
  await expect(page.getByTestId('search-row-notes.md')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('input-filter').fill('');

  // 5. Open EPUB, test Full Screen + Exit Full Screen, and tap-right page navigation
  await page.goto('/?mock=1#/taildrive.test/nas-01/mediarw/story.epub');
  await expect(page.getByTestId('epub-status')).not.toContainText('Loading book...', { timeout: 10_000 });
  await expect(page.getByTestId('epub-host').locator('iframe')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('epub-fullscreen').click();
  await expect(page.locator('.tac-epub-fullscreen')).toBeVisible();
  await expect(page.getByTestId('epub-exit-fullscreen')).toBeVisible();

  // Tap right edge inside visible EPUB reader viewport to turn page
  await page.waitForTimeout(300);
  const hostBox = await page.getByTestId('epub-host').boundingBox();
  expect(hostBox).toBeTruthy();
  if (hostBox) {
    expect(hostBox.height).toBeGreaterThanOrEqual(850);
    await page.mouse.click(hostBox.x + hostBox.width * 0.88, hostBox.y + hostBox.height * 0.5);
    await page.waitForTimeout(400);
    const savedCfi = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('tailbox_epub_pos_v1:') && k.includes('story.epub'));
      return key ? JSON.parse(localStorage.getItem(key) || '{}').cfi : '';
    });
    expect(savedCfi).toBeTruthy();
  }

  await page.getByTestId('epub-exit-fullscreen').click();
  await expect(page.locator('.tac-epub-fullscreen')).toHaveCount(0);

  expect(errors).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test('First-load index prompt shows once even when an existing index meta is present and Skip dismisses permanently', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__seeded_prompt_test')) {
      sessionStorage.setItem('__seeded_prompt_test', '1');
      localStorage.removeItem('tailbox_index_prompt_seen_v1');
      localStorage.setItem(
        'tailbox_sqlite_meta_v1',
        JSON.stringify({ fileCount: 3, folderCount: 1, totalItems: 4, tagCount: 0, byteLength: 4096, lastIndexedAt: Date.now() }),
      );
    }
  });
  await page.goto('/?mock=1');
  await expect(page.getByTestId('modal-index-prompt')).toHaveClass(/open/);
  await page.getByTestId('btn-prompt-skip').click();
  await expect(page.getByTestId('modal-index-prompt')).not.toHaveClass(/open/);

  await page.reload();
  await expect(page.getByTestId('entry-table')).toContainText('taildrive.test');
  await expect(page.getByTestId('modal-index-prompt')).not.toHaveClass(/open/);
});

test('PWA mobile (390x844): unavailable saved exit node lets user navigate UI and switch to an online device', async ({ page }) => {
  const errors: string[] = [];
  const externalRequests: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (req) => {
    const u = req.url();
    if (/^https?:\/\//i.test(u) && !u.startsWith('http://127.0.0.1:4173')) {
      externalRequests.push(u);
    }
  });
  await page.addInitScript(() => {
    localStorage.setItem('tailbox_index_prompt_seen_v1', '1');
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?mock=1&offlineExit=1');

  await expect(page.getByTestId('modal-index-prompt')).not.toHaveClass(/open/);
  await expect(page.getByTestId('drawer-connection')).toHaveClass(/open/);
  await expect(page.getByTestId('exit-unavailable-banner')).toContainText('old-mac');

  // Online devices appear before offline devices
  const order = await page.getByTestId('exit-device-list').locator('button').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-exit-target')),
  );
  expect(order).toEqual(['exit-home', 'old-mac']);

  // Dismiss modal and verify user can freely navigate UI and reopen picker from workspace banner
  await page.getByTestId('btn-close-connection').click();
  await expect(page.getByTestId('drawer-connection')).not.toHaveClass(/open/);
  await expect(page.getByTestId('pill-status')).toContainText('Pick device');
  await expect(page.getByTestId('banner-exit-offline')).toBeVisible();
  await page.getByTestId('mobile-tab-shares').click();
  await page.getByTestId('mobile-tab-files').click();

  await page.getByTestId('btn-banner-switch-exit').click();
  await expect(page.getByTestId('drawer-connection')).toHaveClass(/open/);
  await page.getByTestId('exit-device-exit-home').click();

  await expect(page.getByTestId('drawer-connection')).not.toHaveClass(/open/);
  await expect(page.getByTestId('pill-status')).toContainText('Connected');
  await expect(page.getByTestId('entry-table')).toContainText('taildrive.test');
  expect(errors).toEqual([]);
  expect(externalRequests).toEqual([]);
});
