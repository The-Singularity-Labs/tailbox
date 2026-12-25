#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const BASE_URL = 'http://127.0.0.1:4173';

async function waitForServer(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  const server = spawn('npm', ['run', 'preview'], {
    cwd: ROOT,
    stdio: 'ignore',
    detached: false,
  });

  const externalRequests = [];

  try {
    await waitForServer(BASE_URL);
    const browser = await chromium.launch();

    const trackRequests = (page) => {
      page.on('request', (req) => {
        const u = req.url();
        if (/^https?:\/\//i.test(u) && !u.startsWith(BASE_URL)) {
          externalRequests.push(u);
        }
      });
    };

    // 1. Desktop Light (1440x900) - 3-pane workspace with expanded tree, file list, and Markdown viewer
    {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      trackRequests(page);
      await page.addInitScript(() => {
        localStorage.setItem('tailbox_index_prompt_seen_v1', '1');
      });

      await page.goto(`${BASE_URL}/?mock=1`, { waitUntil: 'networkidle' });
      const tree = page.getByTestId('share-tree');
      await tree.getByText('taildrive.test').click();
      await tree.getByText('nas-01').click();
      await tree.getByText('mediarw').click();

      await page.getByTestId('row-bridge.ts').dblclick();
      await page.getByTestId('row-notes.md').dblclick();
      await page.getByTestId('viewer-body').waitFor({ state: 'visible' });
      await page.waitForTimeout(300);

      await page.screenshot({ path: path.join(OUT_DIR, 'desktop-light.png') });

      // 2. Desktop Dark + Thumbnail Grid View
      await page.getByTestId('btn-toggle-theme').click();
      await page.getByTestId('btn-view-grid').click();
      await page.getByTestId('btn-load-all-thumbs').click();
      await page.getByTestId('card-cover.png').locator('img.tac-thumb-media').waitFor({ state: 'visible' });
      await page.getByTestId('tab-bridge.ts').click();
      await page.waitForTimeout(300);

      await page.screenshot({ path: path.join(OUT_DIR, 'desktop-dark-grid.png') });
      await context.close();
    }

    // 3 & 4. Mobile (390x844) - Files view and Viewer view
    {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      });
      const page = await context.newPage();
      trackRequests(page);
      await page.addInitScript(() => {
        localStorage.setItem('tailbox_index_prompt_seen_v1', '1');
      });

      await page.goto(`${BASE_URL}/?mock=1`, { waitUntil: 'networkidle' });
      await page.getByTestId('mobile-tab-shares').click();
      const tree = page.getByTestId('share-tree');
      await tree.getByText('taildrive.test').click();
      await tree.getByText('nas-01').click();
      await tree.getByText('mediarw').click();
      await page.getByTestId('entry-table').waitFor({ state: 'visible' });
      await page.waitForTimeout(250);

      await page.screenshot({ path: path.join(OUT_DIR, 'mobile-files.png') });

      await page.getByTestId('row-notes.md').click();
      await page.getByTestId('btn-side-open').waitFor({ state: 'visible' });
      await page.getByTestId('btn-side-open').click();
      await page.getByTestId('viewer-body').waitFor({ state: 'visible' });
      await page.waitForTimeout(250);

      await page.screenshot({ path: path.join(OUT_DIR, 'mobile-viewer.png') });
      await context.close();
    }

    await browser.close();

    if (externalRequests.length > 0) {
      throw new Error(`Unexpected external network requests detected:\n${externalRequests.join('\n')}`);
    }

    console.log(`Captured 4 screenshots in ${OUT_DIR} with 0 external requests.`);
  } finally {
    server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
