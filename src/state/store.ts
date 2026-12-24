import { reactive } from '@arrow-js/core';
import {
  MockWebDavTransport,
  decodeHrefPath,
  encodeTaildriveHref,
  normalizePath,
  pathDepth,
} from '../transport/webdav.ts';
import { UnkernelVsockTransport } from '../transport/unkernel-transport.ts';
import { TaildriveHttpError, type TaildriveEntry, type TaildriveTransport } from '../transport/types.ts';
import {
  DEFAULT_SESSION_TTL_HOURS,
  isSessionExpired,
  loadSessionState,
  saveSessionState,
  wipeAllVaultData,
} from '../storage/vault.ts';
import {
  generateThumbnailBlob,
  getCachedThumbUrl,
  isPreviewableThumbEntry,
  peekMemoryThumbUrl,
  putCachedThumbBlob,
  thumbCacheKey,
} from '../storage/thumbs.ts';
import { resolveViewerPlugin } from '../viewers/registry.ts';
import type { FileAccessBridge, FileMetadataDTO } from '../viewers/types.ts';

export interface ExitNodeOption {
  id: number;
  name: string;
  hostname: string;
  address: string;
  online: boolean | null;
}

export interface TransferItem {
  id: string;
  name: string;
  path: string;
  bytesSent: number;
  totalBytes: number;
  bytesPerSec: number;
  status: 'uploading' | 'done' | 'error' | 'cancelled';
  error?: string;
}

export interface ViewerTab {
  path: string;
  name: string;
  meta: FileMetadataDTO;
  pluginId: string;
}

export interface TreeNodeState {
  path: string;
  name: string;
  depth: number;
  expanded: boolean;
  loading: boolean;
  loaded: boolean;
  access: 'ro' | 'rw' | 'unknown';
  childPaths: string[];
}

export type AppState = {
  mode: 'live' | 'mock';
  crossOriginIsolated: boolean;
  swStatus: 'registering' | 'active' | 'error';
  swError: string;
  sessionToken: string;

  // Dual Auth & connection config
  exitNode: string;
  outerAuthKey: string;
  innerAuthKey: string;
  controlUrl: string;
  innerControlUrl: string;
  controlPublicKey: string;
  caCertPem: string;
  strategy: 'auto' | 'path-a-http' | 'path-a-socks5' | 'path-b1-tun';
  persistState: boolean;
  outerHostname: string;
  innerHostname: string;
  outerStateBlob: unknown;
  innerStateB64: string;
  sessionTtlHours: number;
  authenticatedAt: number;
  sessionExpiredReason: string;
  notificationsEnabled: boolean;

  // Tunnel telemetry
  booting: boolean;
  bootReady: boolean;
  outerState: string;
  outerIp: string;
  outerExitUsable: boolean;
  outerExitReason: string;
  outerDerpRttMs: string;
  outerAuthUrl: string;
  exitNodes: ExitNodeOption[];

  innerState: string;
  innerIp: string;
  innerStrategy: string;
  innerAuthUrl: string;
  quad100Ok: boolean;
  quad100Status: number;
  quad100Error: string;

  vsockTransport: string;
  kernelRelease: string;
  hasDevNetTun: boolean;
  hasIpRule: boolean;
  hasNetNs: boolean;

  // Share tree (keyed list + lookup via plain Map for performance)
  treeVersion: number;
  treeRootPaths: string[];

  // File browser
  currentPath: string;
  entries: TaildriveEntry[];
  loadingDir: boolean;
  filterQuery: string;
  sortField: 'name' | 'size' | 'lastModified';
  sortDir: 'asc' | 'desc';
  viewMode: 'list' | 'grid';
  thumbVersion: number;
  loadingAllThumbs: boolean;
  focusedIndex: number;
  selectedPath: string;
  dragOver: boolean;

  // Dialogs
  activeDialog: 'none' | 'mkdir' | 'rename' | 'delete' | 'conflict';
  dialogTarget: string;
  dialogInput: string;
  conflictFile: File | null;

  // Transfers
  transfers: TransferItem[];

  // Multi-tab viewer well
  openTabs: ViewerTab[];
  activeTabPath: string;
  viewerMaximized: boolean;
  mobilePane: 'shares' | 'files' | 'viewer';

  // Chrome & accessibility
  theme: 'light' | 'dark';
  connectionDrawerOpen: boolean;
  inspectorDrawerOpen: boolean;
  canInstallPwa: boolean;
  isIosSafariInstallable: boolean;
  lastError: string;
  lastSuccess: string;
  announcement: string;
  logs: string[];
};

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;

function detectIosSafariInstallable(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua);
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return isIos && !isStandalone;
}

const isMockParam =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mock') === '1';

const sessionToken =
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().replace(/-/g, '')
    : String(Date.now());

const BASE_URL = ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL || '/').replace(/\/?$/, '/');

function random4Hex(): string {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = new Uint8Array(2);
    crypto.getRandomValues(arr);
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, '0');
}

const defaultOuterHostname = `tailbox-${random4Hex()}`;
const initialNotifGranted =
  typeof Notification !== 'undefined' && Notification.permission === 'granted';

const THEME_STORAGE_KEY = 'tailbox_theme_v1';
const VIEW_MODE_STORAGE_KEY = 'tailbox_view_mode_v1';

function loadInitialTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore storage errors
  }
  return 'light';
}

function loadInitialViewMode(): 'list' | 'grid' {
  if (typeof window === 'undefined') return 'list';
  try {
    const saved = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (saved === 'grid' || saved === 'list') return saved;
  } catch {
    // ignore storage errors
  }
  return 'list';
}

function syncDocumentTheme(theme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('wa-dark', theme === 'dark');
  document.documentElement.classList.toggle('wa-light', theme === 'light');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', theme === 'dark' ? '#191816' : '#FAF9F5');
  }
}

const initialTheme = loadInitialTheme();
syncDocumentTheme(initialTheme);
const initialViewMode = loadInitialViewMode();

export const state = reactive<AppState>({
  mode: isMockParam ? 'mock' : 'live',
  crossOriginIsolated: typeof window !== 'undefined' ? Boolean(window.crossOriginIsolated) : false,
  swStatus: isMockParam ? 'active' : 'registering',
  swError: '',
  sessionToken,

  exitNode: '',
  outerAuthKey: '',
  innerAuthKey: '',
  controlUrl: '',
  innerControlUrl: '',
  controlPublicKey: '',
  caCertPem: '',
  strategy: 'auto',
  persistState: true,
  outerHostname: defaultOuterHostname,
  innerHostname: `${defaultOuterHostname}-drive`,
  outerStateBlob: undefined,
  innerStateB64: '',
  sessionTtlHours: DEFAULT_SESSION_TTL_HOURS,
  authenticatedAt: 0,
  sessionExpiredReason: '',
  notificationsEnabled: initialNotifGranted,

  booting: false,
  bootReady: isMockParam,
  outerState: isMockParam ? 'running' : 'idle',
  outerIp: isMockParam ? '100.64.0.10' : '',
  outerExitUsable: isMockParam,
  outerExitReason: '',
  outerDerpRttMs: isMockParam ? '18ms' : '',
  outerAuthUrl: '',
  exitNodes: isMockParam
    ? [{ id: 1, name: 'exit-home.taildrive.test', hostname: 'exit-home', address: '100.64.0.1', online: true }]
    : [],

  innerState: isMockParam ? 'Running' : 'Stopped',
  innerIp: isMockParam ? '100.64.0.11' : '',
  innerStrategy: isMockParam ? 'path-b1-tun' : '',
  innerAuthUrl: '',
  quad100Ok: isMockParam,
  quad100Status: isMockParam ? 207 : 0,
  quad100Error: '',

  vsockTransport: isMockParam ? 'mock' : '',
  kernelRelease: isMockParam ? '7.3.8+' : '',
  hasDevNetTun: isMockParam,
  hasIpRule: isMockParam,
  hasNetNs: isMockParam,

  treeVersion: 0,
  treeRootPaths: [],

  currentPath: '/',
  entries: [],
  loadingDir: false,
  filterQuery: '',
  sortField: 'name',
  sortDir: 'asc',
  viewMode: initialViewMode,
  thumbVersion: 0,
  loadingAllThumbs: false,
  focusedIndex: -1,
  selectedPath: '',
  dragOver: false,

  activeDialog: 'none',
  dialogTarget: '',
  dialogInput: '',
  conflictFile: null,

  transfers: [],

  openTabs: [],
  activeTabPath: '',
  viewerMaximized: false,
  mobilePane: 'files',

  theme: initialTheme,
  connectionDrawerOpen: !isMockParam,
  inspectorDrawerOpen: false,
  canInstallPwa: false,
  isIosSafariInstallable: detectIosSafariInstallable(),
  lastError: '',
  lastSuccess: '',
  announcement: 'Tailbox ready.',
  logs: [],
});

export function setDeferredInstallPrompt(ev: Event | null): void {
  deferredInstallPrompt = ev as BeforeInstallPromptEvent | null;
  state.canInstallPwa = Boolean(deferredInstallPrompt);
}

export function toggleTheme(): void {
  const next: 'light' | 'dark' = state.theme === 'dark' ? 'light' : 'dark';
  state.theme = next;
  syncDocumentTheme(next);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  announce(`Switched to ${next} mode`);
}

export function setViewMode(mode: 'list' | 'grid'): void {
  state.viewMode = mode;
  try {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
  if (mode === 'grid') {
    void warmCachedThumbs(state.entries);
  }
  announce(`Switched to ${mode} view`);
}

export async function triggerPwaInstall(): Promise<void> {
  if (!deferredInstallPrompt) return;
  await deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  state.canInstallPwa = false;
}

export const treeNodeMap = new Map<string, TreeNodeState>();
const transferAborts = new Map<string, AbortController>();
const thumbLoadingKeys = new Set<string>();
const thumbErrorKeys = new Set<string>();
let thumbBatchRunId = 0;

export function getEntryThumbUrl(entry: TaildriveEntry): string | undefined {
  // Touch thumbVersion so reactive callers subscribe to cache updates
  void state.thumbVersion;
  return peekMemoryThumbUrl(thumbCacheKey(entry));
}

export function isEntryThumbLoading(entry: TaildriveEntry): boolean {
  void state.thumbVersion;
  return thumbLoadingKeys.has(thumbCacheKey(entry));
}

export function hasEntryThumbFailed(entry: TaildriveEntry): boolean {
  void state.thumbVersion;
  return thumbErrorKeys.has(thumbCacheKey(entry));
}

export function uncachedThumbEntries(entries: TaildriveEntry[]): TaildriveEntry[] {
  void state.thumbVersion;
  return entries.filter((e) => isPreviewableThumbEntry(e) && !peekMemoryThumbUrl(thumbCacheKey(e)));
}

/**
 * Hydrates already-cached thumbnails from local IndexedDB LRU without making any network requests.
 */
export async function warmCachedThumbs(entries: TaildriveEntry[]): Promise<void> {
  const candidates = entries.filter((e) => isPreviewableThumbEntry(e) && !peekMemoryThumbUrl(thumbCacheKey(e)));
  if (candidates.length === 0) return;
  let promoted = 0;
  for (const entry of candidates) {
    const hit = await getCachedThumbUrl(thumbCacheKey(entry));
    if (hit) promoted++;
  }
  if (promoted > 0) {
    state.thumbVersion++;
  }
}

export async function loadSingleThumbnail(entry: TaildriveEntry): Promise<void> {
  if (!isPreviewableThumbEntry(entry)) return;
  const key = thumbCacheKey(entry);
  if (thumbLoadingKeys.has(key)) return;
  const existing = await getCachedThumbUrl(key);
  if (existing) {
    state.thumbVersion++;
    return;
  }
  const t = getTransport();
  if (!t) return;

  thumbErrorKeys.delete(key);
  thumbLoadingKeys.add(key);
  state.thumbVersion++;
  try {
    const canStream = state.mode === 'mock' || state.swStatus === 'active';
    const streamUrl = canStream ? t.getStreamUrl(entry.path) : '';
    const blob = await generateThumbnailBlob(entry, streamUrl, (offset, length) =>
      t.readRange(entry.path, offset, length),
    );
    await putCachedThumbBlob(key, blob);
  } catch (err) {
    thumbErrorKeys.add(key);
    pushLog(`[thumb] Failed ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    thumbLoadingKeys.delete(key);
    state.thumbVersion++;
  }
}

export function cancelLoadAllThumbnails(): void {
  thumbBatchRunId++;
  state.loadingAllThumbs = false;
}

export async function loadAllFolderThumbnails(): Promise<void> {
  const runId = ++thumbBatchRunId;
  const queue = [...uncachedThumbEntries(filteredEntries())];
  if (queue.length === 0) {
    state.loadingAllThumbs = false;
    return;
  }
  state.loadingAllThumbs = true;
  const concurrency = Math.min(2, queue.length);
  const workers = Array.from({ length: concurrency }, async () => {
    while (runId === thumbBatchRunId && queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      await loadSingleThumbnail(next);
    }
  });
  await Promise.all(workers);
  if (runId === thumbBatchRunId) {
    state.loadingAllThumbs = false;
  }
}

let worker: Worker | null = null;
let liveTransport: UnkernelVsockTransport | null = null;
const mockTransport = new MockWebDavTransport();
let outerStateRaw: unknown = undefined;
let pendingAuthWindow: Window | null = null;
let lastOpenedAuthUrl = '';
let sessionExpiryTimer: ReturnType<typeof setInterval> | null = null;

function clonePlain<T>(val: T): T | undefined {
  if (val === undefined || val === null) return undefined;
  try {
    return JSON.parse(JSON.stringify(val)) as T;
  } catch {
    return undefined;
  }
}

function openPendingAuthWindow(): void {
  if (typeof window === 'undefined') return;
  try {
    if (pendingAuthWindow && !pendingAuthWindow.closed) {
      pendingAuthWindow.focus();
      return;
    }
    const win = window.open('', 'tailbox-auth');
    if (!win) return;
    pendingAuthWindow = win;
    try {
      win.document.open();
      win.document.write(
        '<!doctype html><html><head><meta charset="utf-8"><title>Tailbox Sign In</title></head>' +
          '<body style="font-family:-apple-system,system-ui,sans-serif;background:#FAF9F5;color:#1F1E1D;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">' +
          '<div><h2 style="margin:0 0 8px;">Opening Tailscale login...</h2>' +
          '<p style="margin:0;color:#5C5852;">One moment while Tailbox prepares your secure sign-in link.</p></div>' +
          '</body></html>',
      );
      win.document.close();
    } catch {
      // Even if writing the placeholder fails, keep pendingAuthWindow so deliverAuthUrlToWindow can navigate it.
    }
  } catch {
    // Popup blocked; fallback CTA link stays visible in the modal.
  }
}

function deliverAuthUrlToWindow(url: string): void {
  if (typeof window === 'undefined' || !url || url === lastOpenedAuthUrl) return;
  lastOpenedAuthUrl = url;
  try {
    if (pendingAuthWindow && !pendingAuthWindow.closed) {
      try {
        pendingAuthWindow.location.replace(url);
        pendingAuthWindow.focus();
        return;
      } catch {
        pendingAuthWindow = null;
      }
    }
    const opened = window.open(url, '_blank', 'noopener,noreferrer');
    if (!opened) {
      pendingAuthWindow = null;
    }
  } catch {
    // Fallback link remains visible in the modal.
  }
}

function closeBlankPendingAuthWindow(): void {
  try {
    if (pendingAuthWindow && !pendingAuthWindow.closed && pendingAuthWindow.location.href === 'about:blank') {
      pendingAuthWindow.close();
      pendingAuthWindow = null;
    }
  } catch {
    // Cross-origin means it already navigated to Tailscale login; leave it open!
  }
}

function startSessionExpiryMonitor(): void {
  if (sessionExpiryTimer || typeof window === 'undefined') return;
  sessionExpiryTimer = setInterval(() => {
    if (state.mode !== 'live' || !state.authenticatedAt) return;
    if (isSessionExpired({ authenticatedAt: state.authenticatedAt, sessionTtlHours: state.sessionTtlHours })) {
      void expireSession();
    }
  }, 60_000);
}

async function expireSession(): Promise<void> {
  state.sessionExpiredReason = 'Your daily Tailbox session expired. Sign in again to continue.';
  outerStateRaw = undefined;
  state.outerStateBlob = undefined;
  state.innerStateB64 = '';
  state.authenticatedAt = 0;
  state.outerAuthUrl = '';
  state.innerAuthUrl = '';
  state.connectionDrawerOpen = true;
  lastOpenedAuthUrl = '';
  if (worker) {
    worker.postMessage({ type: 'LOGOUT_WIPE' });
  }
  await persistIfEnabled();
}

export async function requestUploadNotifications(): Promise<void> {
  if (typeof Notification === 'undefined') return;
  try {
    const res = await Notification.requestPermission();
    state.notificationsEnabled = res === 'granted';
  } catch {
    state.notificationsEnabled = false;
  }
}

async function notifyUploadComplete(fileName: string): Promise<void> {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return;
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification('Upload complete', {
      body: fileName,
      icon: `${BASE_URL}icons/icon-192.png`,
    });
  } catch {
    // ignore unsupported notification environments
  }
}

export function getTransport(): TaildriveTransport | null {
  return state.mode === 'mock' ? mockTransport : liveTransport;
}

export function pushLog(line: string): void {
  const ts = new Date().toISOString().slice(11, 23);
  state.logs = [...state.logs.slice(-199), `[${ts}] ${line}`];
}

export function announce(msg: string): void {
  state.announcement = msg;
}

export function parseHashPath(): string {
  if (typeof window === 'undefined') return '';
  const raw = window.location.hash.replace(/^#/, '').trim();
  if (!raw || raw === '/') return '';
  const decoded = decodeHrefPath(raw.startsWith('/') ? raw : `/${raw}`);
  return decoded === '/' ? '' : decoded;
}

export function syncHashToPath(path: string): void {
  if (typeof window === 'undefined') return;
  const target = !path || path === '/' ? '' : `#${encodeTaildriveHref(path)}`;
  if (window.location.hash === target) return;
  try {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${target}`);
  } catch {
    // ignore restricted history environments
  }
}

export function buildShareLink(path: string): string {
  if (typeof window === 'undefined') return `#${encodeTaildriveHref(path)}`;
  const cleanPath = path && path !== '/' ? `#${encodeTaildriveHref(path)}` : '';
  return `${window.location.origin}${window.location.pathname}${window.location.search}${cleanPath}`;
}

export async function copyShareLink(path: string): Promise<void> {
  const url = buildShareLink(path);
  const label = path.split('/').filter(Boolean).pop() || 'folder';
  try {
    await navigator.clipboard.writeText(url);
    state.lastSuccess = `Copied share link for ${label}`;
    announce(`Copied share link for ${label}`);
  } catch {
    state.lastSuccess = url;
  }
}

export function buildDirectTaildriveUrl(path: string): string {
  return `http://100.100.100.100:8080${encodeTaildriveHref(path)}`;
}

export async function copyDirectLink(path: string): Promise<void> {
  const url = buildDirectTaildriveUrl(path);
  const label = path.split('/').filter(Boolean).pop() || 'folder';
  try {
    await navigator.clipboard.writeText(url);
    state.lastSuccess = `Copied direct Taildrive link for ${label}`;
    announce(`Copied direct Taildrive link for ${label}`);
  } catch {
    state.lastSuccess = url;
  }
}

export async function openDeepLink(targetPath: string): Promise<void> {
  const t = getTransport();
  if (!t) return;
  const norm = normalizePath(targetPath);
  if (!norm || norm === '/') {
    await navigateTo('/');
    return;
  }
  if (norm.endsWith('/')) {
    await navigateTo(norm);
    return;
  }
  const segs = norm.split('/').filter(Boolean);
  segs.pop();
  const parentDir = segs.length > 0 ? `/${segs.join('/')}/` : '/';
  await navigateTo(parentDir, { skipHash: true });
  const cached = state.entries.find((e) => e.path === norm || e.path === `${norm}/`);
  if (cached) {
    if (cached.isDirectory) {
      await navigateTo(cached.path);
    } else {
      openFileTab(cached);
    }
    return;
  }
  try {
    const entry = await t.stat(norm);
    if (entry.isDirectory) {
      await navigateTo(entry.path);
    } else {
      openFileTab(entry);
    }
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
  }
}

export async function rebootTunnel(): Promise<void> {
  pushLog('[ui] Rebooting Tailscale guest VM and tailscaled...');
  state.quad100Ok = false;
  state.innerState = 'Restarting';
  state.outerState = 'restarting';
  state.lastError = '';
  state.lastSuccess = 'Rebooting Tailscale tunnel...';
  announce('Rebooting Tailscale tunnel.');
  await bootDoubleHop({ fromUserGesture: false });
}

export function formatBytes(n: number): string {
  if (!n || n <= 0) return '--';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function filteredEntries(): TaildriveEntry[] {
  const q = state.filterQuery.trim().toLowerCase();
  const base = q ? state.entries.filter((e) => e.name.toLowerCase().includes(q)) : [...state.entries];
  const dir = state.sortDir === 'asc' ? 1 : -1;
  base.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    if (state.sortField === 'size') return (a.size - b.size) * dir;
    if (state.sortField === 'lastModified') return a.lastModified.localeCompare(b.lastModified) * dir;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) * dir;
  });
  return base;
}

export async function persistIfEnabled(): Promise<void> {
  if (!state.persistState || state.mode === 'mock') return;
  await saveSessionState({
    persistEnabled: true,
    outerState: clonePlain(outerStateRaw),
    innerStateB64: state.innerStateB64 || undefined,
    exitNode: state.exitNode || undefined,
    controlUrl: state.controlUrl || undefined,
    controlPublicKey: state.controlPublicKey || undefined,
    outerHostname: state.outerHostname || undefined,
    innerHostname: state.innerHostname || undefined,
    authenticatedAt: state.authenticatedAt || undefined,
    sessionTtlHours: state.sessionTtlHours || DEFAULT_SESSION_TTL_HOURS,
  });
}

function handleWorkerMessage(ev: MessageEvent): void {
  const m = ev.data;
  if (!m || typeof m !== 'object') return;
  switch (m.type) {
    case 'LOG':
      pushLog(m.line);
      break;
    case 'OUTER_STATE':
      outerStateRaw = clonePlain(m.state);
      state.outerStateBlob = outerStateRaw ? true : undefined;
      void persistIfEnabled();
      break;
    case 'OUTER_AUTH_URL':
      state.outerAuthUrl = m.url;
      state.lastError = '';
      state.connectionDrawerOpen = true;
      deliverAuthUrlToWindow(m.url);
      announce('Outer Hop requires Tailscale sign-in.');
      break;
    case 'OUTER_WAITING_EXIT':
      state.booting = false;
      announce('Guest ready. Sign in and select an Exit Node.');
      break;
    case 'OUTER_STATUS': {
      const st = m.status;
      if (!st) break;
      state.outerState = st.state || 'unknown';
      state.outerIp = st.addresses?.[0] || '';
      state.outerExitUsable = Boolean(st.exitNode?.usable);
      state.outerExitReason = st.exitNode?.reason || '';
      const home = st.derp?.find((d: any) => d.home);
      state.outerDerpRttMs = home?.rttMs != null ? `${Math.round(home.rttMs)}ms` : '';
      if (st.state === 'running' || st.state === 'connecting' || st.state === 'logged-out') {
        state.outerAuthUrl = '';
      }
      if (st.state === 'running') {
        state.lastError = '';
        closeBlankPendingAuthWindow();
      } else if (st.error) {
        const msg = String(st.error);
        if (/410|auth path not found/i.test(msg)) {
          state.lastError =
            'Outer login link expired (HTTP 410: auth path not found). Open the new Outer Login Link once it refreshes, or paste a Tailscale Auth Key below.';
        } else {
          state.lastError = msg;
        }
        pushLog(`[outer] error: ${msg}`);
      }
      if (Array.isArray(st.exitNodes)) {
        state.exitNodes = st.exitNodes.map((n: any) => ({
          id: n.id,
          name: n.name,
          hostname: n.hostname || n.name,
          address: n.address || '',
          online: n.online ?? null,
        }));
      }
      if (st.state === 'running') {
        if (!state.exitNode.trim()) {
          state.booting = false;
          const online = state.exitNodes.filter((n) => n.online !== false);
          if (online.length === 1) {
            const pick = online[0].hostname || online[0].name || online[0].address;
            if (pick) {
              pushLog(`[ui] Auto-selected Exit Node: ${pick}`);
              applyExitNode(pick);
            }
          }
        }
        if (st.exitNode?.usable) {
          announce(`Outer Hop connected via ${state.exitNode}`);
        }
      }
      break;
    }
    case 'KERNEL_PROBE':
      state.vsockTransport = m.transport || '';
      if (m.probe) {
        state.kernelRelease = m.probe.kernelRelease || '';
        state.hasDevNetTun = Boolean(m.probe.hasDevNetTun);
        state.hasIpRule = Boolean(m.probe.hasIpRule);
        state.hasNetNs = Boolean(m.probe.hasNetNs);
      }
      pushLog(`Kernel probe: ${JSON.stringify(m.probe)}`);
      break;
    case 'INNER_STATE':
      state.innerStateB64 = m.stateB64 || '';
      void persistIfEnabled();
      break;
    case 'INNER_STATUS': {
      const st = m.status;
      if (!st) break;
      const wasOk = state.quad100Ok;
      state.innerState = st.backendState || 'Unknown';
      state.innerStrategy = st.strategy || '';
      state.innerIp = st.selfIps?.[0] || '';
      state.innerAuthUrl = st.backendState === 'Running' || st.quad100Ok ? '' : (st.authUrl || '');
      state.quad100Ok = Boolean(st.quad100Ok);
      state.quad100Status = st.quad100Status || 0;
      state.quad100Error = st.quad100Error || st.lastError || '';
      if (st.authUrl && st.backendState !== 'Running' && !st.quad100Ok) {
        state.connectionDrawerOpen = true;
        deliverAuthUrlToWindow(st.authUrl);
      }
      if (st.quad100Ok && !wasOk) {
        closeBlankPendingAuthWindow();
        state.authenticatedAt = state.authenticatedAt || Date.now();
        state.sessionExpiredReason = '';
        state.lastError = '';
        pushLog('Taildrive Quad100 connected.');
        state.connectionDrawerOpen = false;
        void persistIfEnabled();
        startSessionExpiryMonitor();
        announce('Connected. Loading shares.');
        void refreshTreeRoot();
        const deepLink = parseHashPath();
        void (deepLink ? openDeepLink(deepLink) : navigateTo('/'));
      }
      break;
    }
    case 'BOOT_READY':
      state.booting = false;
      state.bootReady = true;
      pushLog('Double-Hop worker ready.');
      break;
    case 'LOGOUT_DONE':
      state.booting = false;
      state.bootReady = false;
      state.outerState = 'logged-out';
      state.outerIp = '';
      state.outerExitUsable = false;
      state.outerAuthUrl = '';
      state.exitNodes = [];
      state.innerState = 'Stopped';
      state.innerIp = '';
      state.innerAuthUrl = '';
      state.quad100Ok = false;
      state.entries = [];
      state.openTabs = [];
      state.activeTabPath = '';
      treeNodeMap.clear();
      state.treeRootPaths = [];
      state.treeVersion++;
      state.lastSuccess = 'Logged out and wiped all persisted browser state.';
      announce('Logged out and wiped all state.');
      break;
    case 'FATAL':
      state.booting = false;
      state.lastError = m.message || 'Fatal worker error';
      closeBlankPendingAuthWindow();
      pushLog(`FATAL: ${state.lastError}`);
      announce(`Tunnel error: ${state.lastError}`);
      break;
  }
}

export async function registerServiceWorker(): Promise<void> {
  if (state.mode === 'mock') return;
  if (!('serviceWorker' in navigator)) {
    state.swStatus = 'error';
    state.swError = 'Service Worker unsupported in this browser';
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register(`${BASE_URL}sw.js`, { scope: BASE_URL });
    await navigator.serviceWorker.ready;
    const sw = reg.active || navigator.serviceWorker.controller;
    if (!sw) throw new Error('Service Worker registered without active worker');

    if (!window.crossOriginIsolated && !sessionStorage.getItem('td_coi_reloaded')) {
      sessionStorage.setItem('td_coi_reloaded', '1');
      pushLog('Page not crossOriginIsolated; reloading once for SW COOP/COEP fallback...');
      window.location.reload();
      return;
    }

    const ch = new MessageChannel();
    await new Promise<void>((resolve) => {
      ch.port1.onmessage = () => resolve();
      sw.postMessage({ type: 'REGISTER_CLIENT', sessionToken: state.sessionToken }, [ch.port2]);
      setTimeout(resolve, 1000);
    });

    navigator.serviceWorker.addEventListener('message', (ev) => {
      const m = ev.data;
      if (m?.type === 'SW_STREAM_OPEN' && ev.ports?.[0] && liveTransport) {
        liveTransport.attachServiceWorkerStream(m.method, m.path, m.headers ?? {}, ev.ports[0]);
      }
    });

    state.swStatus = 'active';
    pushLog('Service Worker active (/__taildrive/* Range 206 proxy + COOP/COEP fallback)');
  } catch (err) {
    state.swStatus = 'error';
    state.swError = err instanceof Error ? err.message : String(err);
    pushLog(`SW registration failed: ${state.swError}`);
  }
}

export async function bootDoubleHop(opts?: { fromUserGesture?: boolean }): Promise<void> {
  if (opts?.fromUserGesture && !outerStateRaw && !state.outerAuthKey.trim()) {
    openPendingAuthWindow();
  }
  state.mode = 'live';
  state.lastError = '';
  state.lastSuccess = '';
  state.sessionExpiredReason = '';
  state.booting = true;
  state.bootReady = false;
  state.outerAuthUrl = '';
  state.innerAuthUrl = '';
  lastOpenedAuthUrl = '';

  if (!worker) {
    worker = new Worker(new URL('../worker/unkernel.worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', handleWorkerMessage);
    worker.addEventListener('error', (err) => {
      state.lastError = `Worker error: ${err.message}`;
      state.booting = false;
      closeBlankPendingAuthWindow();
      pushLog(state.lastError);
    });
    liveTransport = new UnkernelVsockTransport(worker, state.sessionToken);
  }

  let rootfsUrl = `${BASE_URL}images/taildrive-rootfs.erofs`;
  try {
    const manifestRes = await fetch(`${BASE_URL}images/manifest.json`, { cache: 'no-cache' });
    if (manifestRes.ok) {
      const manifest = (await manifestRes.json()) as { url?: string; sha256?: string };
      if (manifest.url) {
        const cleanUrl = manifest.url.replace(/^\/+/, '');
        rootfsUrl = /^https?:\/\//i.test(manifest.url) ? manifest.url : `${BASE_URL}${cleanUrl}`;
      }
      if (manifest.sha256) {
        const sep = rootfsUrl.includes('?') ? '&' : '?';
        rootfsUrl = `${rootfsUrl}${sep}v=${manifest.sha256.slice(0, 12)}`;
      }
    }
  } catch {
    // default
  }

  worker.postMessage({
    type: 'BOOT',
    config: {
      rootfsUrl,
      controlUrl: state.controlUrl.trim() || undefined,
      innerControlUrl: state.innerControlUrl.trim() || undefined,
      controlPublicKey: state.controlPublicKey.trim() || undefined,
      caCertPem: state.caCertPem.trim() || undefined,
      exitNode: state.exitNode.trim() || undefined,
      outerAuthKey: state.outerAuthKey.trim() || undefined,
      innerAuthKey: (state.innerAuthKey.trim() || state.outerAuthKey.trim()) || undefined,
      outerHostname: state.outerHostname.trim() || undefined,
      innerHostname: state.innerHostname.trim() || undefined,
      outerState: state.persistState ? clonePlain(outerStateRaw) : undefined,
      innerStateB64: state.persistState && state.innerStateB64 ? state.innerStateB64 : undefined,
      strategy: state.strategy,
      memoryMiB: 512,
    },
  });
}

export function applyExitNode(name: string, opts?: { fromUserGesture?: boolean }): void {
  const clean = name.trim();
  state.exitNode = clean;
  void persistIfEnabled();
  if (worker && clean) {
    if (
      opts?.fromUserGesture &&
      !state.quad100Ok &&
      !state.innerStateB64 &&
      !state.innerAuthKey.trim() &&
      !state.outerAuthKey.trim()
    ) {
      openPendingAuthWindow();
    }
    worker.postMessage({ type: 'SET_EXIT_NODE', exitNode: clean });
    announce(`Selected Exit Node: ${clean}`);
  }
}

export function retryInnerLogin(): void {
  if (!worker) return;
  openPendingAuthWindow();
  lastOpenedAuthUrl = '';
  state.innerAuthUrl = '';
  worker.postMessage({
    type: 'INNER_LOGIN_RETRY',
    authKey: (state.innerAuthKey.trim() || state.outerAuthKey.trim()) || undefined,
    strategy: state.strategy,
  });
}

export async function wipeAndLogout(): Promise<void> {
  state.lastError = '';
  cancelLoadAllThumbnails();
  await wipeAllVaultData();
  state.thumbVersion++;
  outerStateRaw = undefined;
  state.outerStateBlob = undefined;
  state.innerStateB64 = '';
  state.outerAuthKey = '';
  state.innerAuthKey = '';
  state.authenticatedAt = 0;
  state.sessionExpiredReason = '';
  state.persistState = true;
  lastOpenedAuthUrl = '';
  if (worker) {
    worker.postMessage({ type: 'LOGOUT_WIPE' });
  } else {
    state.lastSuccess = 'Signed out.';
  }
}

export async function restoreSavedSession(): Promise<void> {
  if (state.mode === 'mock') {
    await refreshTreeRoot();
    const deepLink = parseHashPath();
    if (deepLink) {
      await openDeepLink(deepLink);
    } else {
      await navigateTo('/');
    }
    return;
  }
  const saved = await loadSessionState();
  if (saved?.persistEnabled) {
    state.persistState = true;
    state.exitNode = saved.exitNode || '';
    state.controlUrl = saved.controlUrl || '';
    state.controlPublicKey = saved.controlPublicKey || '';
    state.outerHostname = saved.outerHostname || defaultOuterHostname;
    state.innerHostname = saved.innerHostname || `${state.outerHostname}-drive`;
    state.sessionTtlHours = saved.sessionTtlHours || DEFAULT_SESSION_TTL_HOURS;

    if (isSessionExpired(saved)) {
      outerStateRaw = undefined;
  state.outerStateBlob = undefined;
      state.innerStateB64 = '';
      state.authenticatedAt = 0;
      state.sessionExpiredReason = 'Your daily Tailbox session expired. Sign in again to continue.';
      state.connectionDrawerOpen = true;
      await persistIfEnabled();
      pushLog('Daily session TTL expired; cleared node state and requested fresh sign-in.');
      return;
    }

    outerStateRaw = clonePlain(saved.outerState);
    state.outerStateBlob = outerStateRaw ? true : undefined;
    state.innerStateB64 = saved.innerStateB64 || '';
    state.authenticatedAt = saved.authenticatedAt || 0;
    pushLog(`Restored persisted session state (${saved.savedAt})`);

    if (saved.outerState) {
      startSessionExpiryMonitor();
      void bootDoubleHop({ fromUserGesture: false });
    }
  }
}

// --- Tree & Directory Navigation ---

export async function refreshTreeRoot(): Promise<void> {
  const t = getTransport();
  if (!t) return;
  try {
    const items = await t.listDirectory('/');
    const dirs = items.filter((e) => e.isDirectory);
    state.treeRootPaths = dirs.map((d) => d.path);
    for (const d of dirs) {
      const existing = treeNodeMap.get(d.path);
      treeNodeMap.set(d.path, {
        path: d.path,
        name: d.name,
        depth: d.depth,
        expanded: existing?.expanded ?? false,
        loading: false,
        loaded: existing?.loaded ?? false,
        access: d.access ?? 'unknown',
        childPaths: existing?.childPaths ?? [],
      });
    }
    state.treeVersion++;
  } catch (err) {
    pushLog(`Tree root error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function toggleTreeNode(path: string, forceExpand?: boolean): Promise<void> {
  const t = getTransport();
  const node = treeNodeMap.get(path);
  if (!t || !node) return;
  const next = forceExpand !== undefined ? forceExpand : !node.expanded;
  node.expanded = next;
  if (next && !node.loaded) {
    node.loading = true;
    state.treeVersion++;
    try {
      const items = await t.listDirectory(path);
      const dirs = items.filter((e) => e.isDirectory);
      node.childPaths = dirs.map((d) => d.path);
      for (const d of dirs) {
        if (!treeNodeMap.has(d.path)) {
          treeNodeMap.set(d.path, {
            path: d.path,
            name: d.name,
            depth: d.depth,
            expanded: false,
            loading: false,
            loaded: false,
            access: d.access ?? 'unknown',
            childPaths: [],
          });
        }
      }
      node.loaded = true;
    } catch (err) {
      pushLog(`Tree expand error on ${path}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      node.loading = false;
    }
  }
  state.treeVersion++;
}

export async function navigateTo(target: string, opts?: { skipHash?: boolean }): Promise<void> {
  const t = getTransport();
  if (!t) return;
  cancelLoadAllThumbnails();
  const norm = normalizePath(target);
  const dir = norm.endsWith('/') ? norm : norm + '/';
  state.loadingDir = true;
  state.lastError = '';
  try {
    const list = await t.listDirectory(dir);
    state.currentPath = dir;
    state.entries = list;
    state.focusedIndex = list.length > 0 ? 0 : -1;
    state.selectedPath = '';
    if (!opts?.skipHash) {
      syncHashToPath(dir);
    }
    if (state.viewMode === 'grid') {
      void warmCachedThumbs(list);
    }
    announce(`Loaded ${list.length} items in ${dir}`);
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
    pushLog(`PROPFIND ${dir} error: ${state.lastError}`);
  } finally {
    state.loadingDir = false;
  }
}

export async function navigateUp(): Promise<void> {
  const segs = state.currentPath.split('/').filter(Boolean);
  if (segs.length === 0) return;
  segs.pop();
  await navigateTo('/' + (segs.length ? segs.join('/') + '/' : ''));
}

// --- CRUD Operations ---

export async function createFolder(name: string): Promise<void> {
  const t = getTransport();
  const clean = name.trim();
  if (!t || !clean) return;
  const base = state.currentPath.endsWith('/') ? state.currentPath : state.currentPath + '/';
  const target = `${base}${clean}/`;
  state.lastError = '';
  try {
    await t.mkdir(target);
    state.lastSuccess = `Created folder ${clean}`;
    state.activeDialog = 'none';
    await navigateTo(base);
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
    state.activeDialog = 'none';
  }
}

export async function renameEntry(srcPath: string, newNameOrPath: string): Promise<void> {
  const t = getTransport();
  const clean = newNameOrPath.trim();
  if (!t || !srcPath || !clean) return;
  let dst = clean;
  if (!clean.startsWith('/')) {
    const isDir = srcPath.endsWith('/');
    const segs = srcPath.split('/').filter(Boolean);
    segs.pop();
    dst = '/' + [...segs, clean].join('/') + (isDir ? '/' : '');
  }
  state.lastError = '';
  try {
    await t.move(srcPath, dst);
    state.lastSuccess = `Moved to ${dst}`;
    state.activeDialog = 'none';
    state.selectedPath = dst;
    await navigateTo(state.currentPath);
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
    state.activeDialog = 'none';
  }
}

export async function deleteEntry(targetPath: string): Promise<void> {
  const t = getTransport();
  if (!t || !targetPath) return;
  state.lastError = '';
  try {
    await t.remove(targetPath);
    state.lastSuccess = `Deleted ${targetPath}`;
    state.activeDialog = 'none';
    if (state.selectedPath === targetPath) state.selectedPath = '';
    closeTab(targetPath);
    await navigateTo(state.currentPath);
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
    state.activeDialog = 'none';
  }
}

export async function uploadFiles(files: FileList | File[], forceOverwrite = false): Promise<void> {
  const t = getTransport();
  if (!t) return;
  const list = Array.from(files);
  const base = state.currentPath.endsWith('/') ? state.currentPath : state.currentPath + '/';

  for (const file of list) {
    const id = `tx-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const target = `${base}${file.name}`;
    const abort = new AbortController();
    transferAborts.set(id, abort);
    state.transfers = [
      {
        id,
        name: file.name,
        path: target,
        bytesSent: 0,
        totalBytes: file.size,
        bytesPerSec: 0,
        status: 'uploading',
      },
      ...state.transfers.slice(0, 29),
    ];

    try {
      await t.uploadStream(target, file.stream(), file.size, {
        contentType: file.type || 'application/octet-stream',
        ifNoneMatch: forceOverwrite ? undefined : '*',
        signal: abort.signal,
        onProgress: ({ bytesSent, totalBytes, bytesPerSec }) => {
          state.transfers = state.transfers.map((tx) =>
            tx.id === id ? { ...tx, bytesSent, totalBytes, bytesPerSec } : tx,
          );
        },
      });
      let remoteSize: number | null = null;
      try {
        const st = await t.stat(target);
        remoteSize = st.size;
        pushLog(`[upload] Verified ${file.name}: local=${file.size} B, remote=${st.size} B`);
      } catch (statErr) {
        pushLog(
          `[upload] Post-upload stat failed for ${file.name}: ${statErr instanceof Error ? statErr.message : String(statErr)}`,
        );
      }
      if (remoteSize !== null && remoteSize > 0 && remoteSize !== file.size) {
        const mismatchMsg = `Upload size mismatch for ${file.name}: sent ${file.size.toLocaleString()} B, remote has ${remoteSize.toLocaleString()} B.`;
        state.lastError = mismatchMsg;
        state.transfers = state.transfers.map((tx) =>
          tx.id === id ? { ...tx, status: 'error', error: mismatchMsg } : tx,
        );
        announce(mismatchMsg);
        await navigateTo(base);
        continue;
      }
      state.transfers = state.transfers.map((tx) =>
        tx.id === id ? { ...tx, bytesSent: tx.totalBytes, status: 'done' } : tx,
      );
      state.lastSuccess = `Uploaded ${file.name} (${formatBytes(file.size)})`;
      announce(`Uploaded ${file.name}`);
      void notifyUploadComplete(file.name);
      await navigateTo(base);
    } catch (err) {
      if (err instanceof TaildriveHttpError && err.status === 412) {
        state.conflictFile = file;
        state.dialogTarget = target;
        state.activeDialog = 'conflict';
        state.transfers = state.transfers.map((tx) =>
          tx.id === id ? { ...tx, status: 'error', error: 'Already exists (412)' } : tx,
        );
      } else if (err instanceof DOMException && err.name === 'AbortError') {
        state.transfers = state.transfers.map((tx) =>
          tx.id === id ? { ...tx, status: 'cancelled' } : tx,
        );
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        state.lastError = msg;
        state.transfers = state.transfers.map((tx) =>
          tx.id === id ? { ...tx, status: 'error', error: msg } : tx,
        );
      }
    } finally {
      transferAborts.delete(id);
    }
  }
}

export function cancelTransfer(id: string): void {
  transferAborts.get(id)?.abort();
}

// --- Viewer Well Tabs & Bridge ---

export function createFileBridge(meta: FileMetadataDTO): FileAccessBridge {
  return {
    async stat() {
      const t = getTransport();
      if (!t) throw new Error('Transport offline');
      const e = await t.stat(meta.path);
      return {
        path: e.path,
        name: e.name,
        size: e.size,
        mimeType: e.contentType,
        etag: e.etag,
        lastModified: e.lastModified,
        writable: e.access === 'rw',
      };
    },
    async readRange(offset: number, length: number) {
      const t = getTransport();
      if (!t) throw new Error('Transport offline');
      return t.readRange(meta.path, offset, length);
    },
    async readText(maxBytes?: number) {
      const t = getTransport();
      if (!t) throw new Error('Transport offline');
      const limit = maxBytes ?? Math.max(meta.size, 1);
      const len = meta.size > 0 ? Math.min(meta.size, limit) : limit;
      const bytes = await t.readRange(meta.path, 0, len);
      const text = new TextDecoder().decode(bytes);
      return { text, truncated: Boolean(maxBytes && meta.size > maxBytes) };
    },
    getStreamUrl(opts?: { download?: boolean }) {
      const t = getTransport();
      if (!t) return '';
      return t.getStreamUrl(meta.path, opts);
    },
  };
}

export function openFileTab(entry: TaildriveEntry): void {
  if (entry.isDirectory) return;
  const existing = state.openTabs.find((t) => t.path === entry.path);
  if (existing) {
    state.activeTabPath = existing.path;
    state.mobilePane = 'viewer';
    syncHashToPath(existing.path);
    return;
  }
  const meta: FileMetadataDTO = {
    path: entry.path,
    name: entry.name,
    size: entry.size,
    mimeType: entry.contentType,
    etag: entry.etag,
    lastModified: entry.lastModified,
    writable: pathDepth(entry.path) > 3 && entry.access !== 'ro',
  };
  const plugin = resolveViewerPlugin(meta);
  state.openTabs = [
    ...state.openTabs,
    { path: entry.path, name: entry.name, meta, pluginId: plugin.id },
  ];
  state.activeTabPath = entry.path;
  state.mobilePane = 'viewer';
  syncHashToPath(entry.path);
  announce(`Opened ${entry.name} in ${plugin.label} viewer`);
}

export function closeTab(path: string): void {
  const idx = state.openTabs.findIndex((t) => t.path === path);
  if (idx < 0) return;
  const next = state.openTabs.filter((t) => t.path !== path);
  state.openTabs = next;
  if (state.activeTabPath === path) {
    state.activeTabPath = next[Math.max(0, idx - 1)]?.path ?? '';
  }
  if (next.length === 0) {
    state.mobilePane = 'files';
  }
  syncHashToPath(state.activeTabPath || state.currentPath);
}

export function switchTabPlugin(path: string, pluginId: string): void {
  state.openTabs = state.openTabs.map((t) => (t.path === path ? { ...t, pluginId } : t));
}
