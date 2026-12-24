import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

function loadEnvTest(): Record<string, string> {
  const envFile = path.resolve('test-harness/headscale/.env.test');
  const out: Record<string, string> = {};
  if (!fs.existsSync(envFile)) return out;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return out;
}

test('Double-Hop Taildrive CRUD + RO 403 + SW 206 range stream against local Headscale', async ({ page }) => {
  const env = loadEnvTest();
  test.skip(!env.TS_OUTER_AUTHKEY, 'Local Headscale harness not bootstrapped (.env.test missing)');

  const caPath = path.resolve('test-harness/headscale/.state/tls/server.crt');
  const caCertPem = fs.existsSync(caPath) ? fs.readFileSync(caPath, 'utf8') : '';

  page.on('console', (m) => {
    if (m.type() === 'error') console.error('[browser]', m.text());
  });
  page.on('pageerror', (e) => console.error('[pageerror]', e.message, e.stack));
  await page.goto('/');
  const coi = await page.evaluate(() => window.crossOriginIsolated);
  expect(coi).toBe(true);
  await expect(page.getByTestId('drawer-connection')).toHaveClass(/open/);

  await page.getByTestId('btn-open-inspector').click();
  await expect(page.getByTestId('drawer-inspector')).toContainText('isolated');
  await expect(page.getByTestId('drawer-inspector')).toContainText('active', { timeout: 15_000 });
  await page.keyboard.press('Escape');

  await page.getByTestId('btn-open-connect').click();
  await page.getByTestId('input-exit-node').fill(env.TS_EXIT_NODE);
  await page.locator('wa-details').click();
  await page.getByTestId('input-outer-key').fill(env.TS_OUTER_AUTHKEY);
  await page.getByTestId('input-inner-key').fill(env.TS_INNER_AUTHKEY || env.TS_OUTER_AUTHKEY);
  await page.getByTestId('input-control-url').fill(env.HEADSCALE_CONTROL_URL);
  await page.getByTestId('input-inner-control-url').fill(env.HEADSCALE_INTERNAL_URL || env.HEADSCALE_CONTROL_URL);
  await page.getByTestId('input-control-pubkey').fill(env.HEADSCALE_PUBLIC_KEY);
  if (caCertPem) {
    await page.getByTestId('input-ca-cert').fill(caCertPem);
  }
  await page.getByTestId('btn-connect').click();

  await expect(page.getByTestId('pill-status')).toContainText('Connected', { timeout: 120_000 });
  await page.keyboard.press('Escape');

  // Discover real tailnet folder via lazy Share Tree
  const tree = page.getByTestId('share-tree');
  await expect(tree.locator('[role="treeitem"]').first()).toBeVisible({ timeout: 15_000 });
  const tailnet = (await tree.locator('[role="treeitem"]').first().innerText()).trim();
  await tree.getByText(tailnet).click();
  await expect(tree).toContainText(env.TS_FILESERVER, { timeout: 15_000 });
  await tree.getByText(env.TS_FILESERVER).click();
  await expect(tree).toContainText(env.TS_SHARE_RW, { timeout: 15_000 });
  await expect(tree).toContainText(env.TS_SHARE_RO, { timeout: 15_000 });

  const rwDir = `/${tailnet}/${env.TS_FILESERVER}/${env.TS_SHARE_RW}/`;

  // Browse RW share
  await tree.getByText(env.TS_SHARE_RW).click();
  await expect(page.getByTestId('entry-table')).toContainText('notes.md', { timeout: 15_000 });

  // Verify RW upload via file input
  await page.getByTestId('input-file-upload').setInputFiles({
    name: 'pw-e2e.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('playwright-doublehop-ok'),
  });
  await expect(page.getByTestId('banner-ok')).toContainText('Uploaded', { timeout: 15_000 });
  await expect(page.getByTestId('entry-table')).toContainText('pw-e2e.txt');

  // Verify RO share enforces 403/405
  await tree.getByText(env.TS_SHARE_RO).click();
  await expect(page.getByTestId('entry-table')).toContainText('README.md', { timeout: 15_000 });
  await page.getByTestId('input-file-upload').setInputFiles({
    name: 'nope.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('should-fail'),
  });
  await expect(page.getByTestId('banner-error')).toContainText(/403|405|denied|read-only/i, { timeout: 15_000 });

  // Verify Range 206 through Service Worker /__taildrive/
  const sampleUrl = `${rwDir}sample-range.bin`;
  // 1. Unauthenticated request without session token must be rejected with 403
  const unauthStatus = await page.evaluate(async (p) => {
    const res = await fetch(`/__taildrive${p}`, { headers: { Range: 'bytes=0-1023' } });
    return res.status;
  }, sampleUrl);
  expect(unauthStatus).toBe(403);

  // 2. Open real seekable MP4 into MediaViewer tab and verify tokenized Range 206 stream
  await tree.getByText(env.TS_SHARE_RW).click();
  await expect(page.getByTestId('entry-table')).toContainText('clip.mp4', { timeout: 15_000 });
  await page.getByTestId('row-clip.mp4').dblclick();
  const video = page.getByTestId('viewer-body').locator('video');
  await expect(video).toHaveAttribute('src', /clip\.mp4\?t=/);
  const tokenizedSrc = await video.getAttribute('src');
  expect(tokenizedSrc).toContain('/__taildrive/');
  const rangeRes = await page.evaluate(async (src) => {
    const res = await fetch(src, { headers: { Range: 'bytes=0-1023' } });
    const buf = await res.arrayBuffer();
    return { status: res.status, len: buf.byteLength, contentRange: res.headers.get('content-range') };
  }, tokenizedSrc!);
  expect(rangeRes.status).toBe(206);
  expect(rangeRes.len).toBe(1024);

  // Clean up test file via UI DELETE dialog
  await page.getByTestId('row-pw-e2e.txt').click();
  await page.getByTestId('btn-delete-open').click();
  await page.getByTestId('dialog-delete-confirm').click();
  await expect(page.getByTestId('banner-ok')).toContainText('Deleted', { timeout: 15_000 });
});
