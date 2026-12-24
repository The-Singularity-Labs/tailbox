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
import {
  addTag,
  clearSearchIndex,
  exportDbBytes,
  getAllDescriptions,
  getAllTagEntries,
  getTagsForPath,
  importDbBytes,
  initSearchIndex,
  listAllTags,
  parseSearchQuery,
  removeIndexedPath,
  removeTag,
  searchIndex,
  setDescription,
  upsertEntries,
  type IndexStats,
  type ParsedSearchQuery,
  type SearchHit,
  type TagSummary,
} from '../storage/search-index.ts';
import { resolveViewerPlugin } from '../viewers/registry.ts';
import type { FileAccessBridge, FileMetadataDTO } from '../viewers/types.ts';

export interface ExitNodeOption {
  id: number;
  name: string;
  hostname: string;
  address: string;
  online: boolean | null;
}

export interface IndexShareOption {
  path: string;
  tailnet: string;
  machine: string;
  share: string;
  access: 'ro' | 'rw' | 'unknown';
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
  bootStage: string;
  bootDetail: string;
  bootPercent: number | null;
  outerState: string;
  outerIp: string;
  outerExitUsable: boolean;
  outerExitReason: string;
  exitNodePickerForced: boolean;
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
  sharingPath: string;
  readyShareFilePath: string;
  canInstallPwa: boolean;
  isIosSafariInstallable: boolean;
  lastError: string;
  lastSuccess: string;
  announcement: string;
  logs: string[];

  // Local search index, descriptions & custom tags
  indexFileCount: number;
  indexFolderCount: number;
  indexTotalItems: number;
  indexContentBytes: number;
  indexTagCount: number;
  indexTaggedItemCount: number;
  indexDescribedCount: number;
  indexLastUpdated: number;
  indexByteLength: number;
  indexFoldersScanned: number;
  indexFoldersTotal: number;
  indexCurrentPath: string;
  indexPercent: number;
  indexing: boolean;
  indexingProgress: string;
  indexPromptOpen: boolean;
  availableIndexShares: IndexShareOption[];
  loadingIndexShares: boolean;
  selectedIndexShares: string[];
  activeTagFilters: string[];
  tagFilterQuery: string;
  tagTypeaheadOpen: boolean;
  tagTypeaheadIndex: number;
  allTags: TagSummary[];
  tagsVersion: number;
  selectedItemTags: string[];
  searchResults: SearchHit[];
  tagInputValue: string;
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
const isOfflineExitMockParam =
  isMockParam &&
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('offlineExit') === '1';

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

const INDEX_SHARES_KEY = 'tailbox_index_shares_v1';
const INDEX_PROMPT_SEEN_KEY = 'tailbox_index_prompt_seen_v1';

function loadSelectedIndexShares(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(INDEX_SHARES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.startsWith('/')) : [];
  } catch {
    return [];
  }
}

function saveSelectedIndexShares(paths: string[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(INDEX_SHARES_KEY, JSON.stringify(paths));
  } catch {
    // ignore quota errors
  }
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

  exitNode: isOfflineExitMockParam ? 'old-mac' : '',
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
  bootStage: '',
  bootDetail: '',
  bootPercent: null,
  outerState: isMockParam ? 'running' : 'idle',
  outerIp: isMockParam ? '100.64.0.10' : '',
  outerExitUsable: isMockParam && !isOfflineExitMockParam,
  outerExitReason: isOfflineExitMockParam ? 'exit node offline' : '',
  exitNodePickerForced: false,
  outerDerpRttMs: isMockParam ? '18ms' : '',
  outerAuthUrl: '',
  exitNodes: isOfflineExitMockParam
    ? [
        { id: 1, name: 'old-mac.taildrive.test', hostname: 'old-mac', address: '100.64.0.9', online: false },
        { id: 2, name: 'exit-home.taildrive.test', hostname: 'exit-home', address: '100.64.0.1', online: true },
      ]
    : isMockParam
      ? [{ id: 1, name: 'exit-home.taildrive.test', hostname: 'exit-home', address: '100.64.0.1', online: true }]
      : [],

  innerState: isMockParam && !isOfflineExitMockParam ? 'Running' : 'Stopped',
  innerIp: isMockParam && !isOfflineExitMockParam ? '100.64.0.11' : '',
  innerStrategy: isMockParam && !isOfflineExitMockParam ? 'path-b1-tun' : '',
  innerAuthUrl: '',
  quad100Ok: isMockParam && !isOfflineExitMockParam,
  quad100Status: isMockParam && !isOfflineExitMockParam ? 207 : 0,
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
  connectionDrawerOpen: !isMockParam || isOfflineExitMockParam,
  inspectorDrawerOpen: false,
  sharingPath: '',
  readyShareFilePath: '',
  canInstallPwa: false,
  isIosSafariInstallable: detectIosSafariInstallable(),
  lastError: '',
  lastSuccess: '',
  announcement: 'Tailbox ready.',
  logs: [],

  indexFileCount: 0,
  indexFolderCount: 0,
  indexTotalItems: 0,
  indexContentBytes: 0,
  indexTagCount: 0,
  indexTaggedItemCount: 0,
  indexDescribedCount: 0,
  indexLastUpdated: 0,
  indexByteLength: 0,
  indexFoldersScanned: 0,
  indexFoldersTotal: 0,
  indexCurrentPath: '',
  indexPercent: 0,
  indexing: false,
  indexingProgress: '',
  indexPromptOpen: false,
  availableIndexShares: [],
  loadingIndexShares: false,
  selectedIndexShares: loadSelectedIndexShares(),
  activeTagFilters: [],
  tagFilterQuery: '',
  tagTypeaheadOpen: false,
  tagTypeaheadIndex: 0,
  allTags: [],
  tagsVersion: 0,
  selectedItemTags: [],
  searchResults: [],
  tagInputValue: '',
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

function deliverAuthUrlToWindow(url: string): void {
  if (typeof window === 'undefined' || !/^https?:\/\//i.test(url) || url === lastOpenedAuthUrl) return;
  lastOpenedAuthUrl = url;
  try {
    window.open(url, '_blank', 'noopener,noreferrer');
  } catch {
    // Fallback CTA link remains visible in the modal.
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
  const hashRaw = window.location.hash.replace(/^#/, '').trim();
  const queryRaw = new URLSearchParams(window.location.search).get('open')?.trim() || '';
  const raw = hashRaw || queryRaw;
  if (!raw || raw === '/') return '';
  const decoded = decodeHrefPath(raw.startsWith('/') ? raw : `/${raw}`);
  return decoded === '/' ? '' : decoded;
}

export function syncHashToPath(path: string, opts?: { replace?: boolean }): void {
  if (typeof window === 'undefined') return;
  const target = !path || path === '/' ? '' : `#${encodeTaildriveHref(path)}`;
  if (window.location.hash === target) return;
  try {
    const nextUrl = `${window.location.pathname}${window.location.search}${target}`;
    if (opts?.replace) {
      window.history.replaceState({ tailboxPath: path || '/' }, '', nextUrl);
    } else {
      window.history.pushState({ tailboxPath: path || '/' }, '', nextUrl);
    }
  } catch {
    // ignore restricted history environments
  }
}

export async function goHome(): Promise<void> {
  state.activeDialog = 'none';
  if (state.indexPromptOpen) dismissIndexPrompt();
  state.inspectorDrawerOpen = false;
  state.connectionDrawerOpen = false;
  state.viewerMaximized = false;
  state.activeTabPath = '';
  state.selectedPath = '';
  state.mobilePane = 'files';
  if (state.quad100Ok || state.mode === 'mock') {
    await navigateTo('/');
  } else {
    syncHashToPath('/');
  }
}

export async function handlePopState(): Promise<void> {
  if (state.activeDialog !== 'none') {
    state.activeDialog = 'none';
    return;
  }
  if (state.indexPromptOpen) {
    dismissIndexPrompt();
    return;
  }
  if (state.inspectorDrawerOpen) {
    state.inspectorDrawerOpen = false;
    return;
  }
  if (state.connectionDrawerOpen) {
    state.connectionDrawerOpen = false;
    return;
  }
  if (state.viewerMaximized) {
    state.viewerMaximized = false;
    return;
  }
  if (!state.quad100Ok && state.mode !== 'mock') return;
  const target = parseHashPath();
  if (!target || target === '/') {
    state.activeTabPath = '';
    state.mobilePane = 'files';
    await navigateTo('/', { skipHash: true });
    return;
  }
  if (target.endsWith('/')) {
    state.activeTabPath = '';
    state.mobilePane = 'files';
    await navigateTo(target, { skipHash: true });
    return;
  }
  await openDeepLink(target, { skipHash: true });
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

let cachedShareFile: { path: string; file: File } | null = null;
const MAX_NATIVE_SHARE_BYTES = 50 * 1024 * 1024;

export async function shareNativeFile(item: {
  path: string;
  name: string;
  size: number;
  mimeType: string;
}): Promise<void> {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (!nav || typeof nav.share !== 'function') {
    await copyDirectLink(item.path);
    return;
  }

  // If the file was already downloaded and is awaiting a fresh user gesture, share it synchronously.
  if (cachedShareFile && cachedShareFile.path === item.path && state.readyShareFilePath === item.path) {
    const file = cachedShareFile.file;
    try {
      await nav.share({ files: [file], title: item.name });
      cachedShareFile = null;
      state.readyShareFilePath = '';
      state.lastSuccess = `Shared ${item.name}`;
      return;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      cachedShareFile = null;
      state.readyShareFilePath = '';
    }
  }

  if (item.size > MAX_NATIVE_SHARE_BYTES) {
    state.lastError = 'File exceeds 50 MB native share limit. Use Download instead.';
    return;
  }

  const tr = getTransport();
  if (!tr) return;

  state.sharingPath = item.path;
  state.lastError = '';
  try {
    const readLen = item.size > 0 ? item.size : MAX_NATIVE_SHARE_BYTES;
    const bytes = await tr.readRange(item.path, 0, readLen);
    const file = new File([new Uint8Array(bytes)], item.name, {
      type: item.mimeType || 'application/octet-stream',
    });

    const canShareFiles = typeof nav.canShare === 'function' && nav.canShare({ files: [file] });
    if (canShareFiles) {
      try {
        await nav.share({ files: [file], title: item.name });
        cachedShareFile = null;
        state.readyShareFilePath = '';
        state.lastSuccess = `Shared ${item.name}`;
        announce(`Shared ${item.name}`);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        if (err instanceof Error && err.name === 'NotAllowedError') {
          cachedShareFile = { path: item.path, file };
          state.readyShareFilePath = item.path;
          state.lastSuccess = `File ready. Tap "Tap to Share Ready File" to open share sheet.`;
          return;
        }
        throw err;
      }
      return;
    }

    await nav.share({
      title: item.name,
      url: buildDirectTaildriveUrl(item.path),
    });
    state.lastSuccess = `Shared link for ${item.name}`;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') return;
    state.lastError = err instanceof Error ? err.message : String(err);
  } finally {
    state.sharingPath = '';
  }
}

export async function openDeepLink(targetPath: string, opts?: { skipHash?: boolean }): Promise<void> {
  const t = getTransport();
  if (!t) return;
  const norm = normalizePath(targetPath);
  if (!norm || norm === '/') {
    await navigateTo('/', opts);
    return;
  }
  if (norm.endsWith('/')) {
    await navigateTo(norm, opts);
    return;
  }
  const segs = norm.split('/').filter(Boolean);
  segs.pop();
  const parentDir = segs.length > 0 ? `/${segs.join('/')}/` : '/';
  await navigateTo(parentDir, { skipHash: true });
  const cached = state.entries.find((e) => e.path === norm || e.path === `${norm}/`);
  if (cached) {
    if (cached.isDirectory) {
      await navigateTo(cached.path, opts);
    } else {
      openFileTab(cached, opts);
    }
    return;
  }
  try {
    const entry = await t.stat(norm);
    if (entry.isDirectory) {
      await navigateTo(entry.path, opts);
    } else {
      openFileTab(entry, opts);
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

function detectMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { deviceMemory?: number };
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(pointer: coarse)').matches) return true;
  }
  if (/Android|iPhone|iPad|iPod|Mobi/i.test(nav.userAgent || '')) return true;
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4) return true;
  return false;
}

const pendingPings = new Map<string, () => void>();

function handleWorkerMessage(ev: MessageEvent): void {
  const m = ev.data;
  if (!m || typeof m !== 'object') return;
  switch (m.type) {
    case 'PONG': {
      const done = m.pingId ? pendingPings.get(String(m.pingId)) : undefined;
      if (done) {
        pendingPings.delete(String(m.pingId));
        done();
      }
      break;
    }
    case 'BOOT_STAGE':
      state.bootStage = String(m.stage || '');
      state.bootDetail = String(m.detail || '');
      state.bootPercent = typeof m.percent === 'number' ? m.percent : null;
      break;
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
      const wasExitUsable = state.outerExitUsable;
      state.outerState = st.state || 'unknown';
      state.outerIp = st.addresses?.[0] || '';
      state.outerExitUsable = Boolean(st.exitNode?.usable);
      state.outerExitReason = st.exitNode?.reason || '';
      const home = st.derp?.find((d: any) => d.home);
      state.outerDerpRttMs = home?.rttMs != null ? `${Math.round(home.rttMs)}ms` : '';
      if (st.state === 'needs-login' && st.authURL) {
        state.outerAuthUrl = st.authURL;
      } else if (st.state === 'running' || st.state === 'connecting' || st.state === 'logged-out') {
        state.outerAuthUrl = '';
      }
      if (st.state === 'stopped' || st.state === 'logged-out') {
        state.booting = false;
      }
      if (st.state === 'running') {
        state.lastError = '';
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
        if (!st.exitNode?.usable) {
          state.booting = false;
          if (state.quad100Ok || wasExitUsable) {
            state.quad100Ok = false;
            state.connectionDrawerOpen = true;
            state.lastError = '';
            announce(`Home device ${state.exitNode || ''} is unavailable. Choose another home device.`);
          }
          if (!state.exitNode.trim()) {
            const online = state.exitNodes.filter((n) => n.online !== false);
            if (online.length === 1) {
              const pick = online[0].hostname || online[0].name || online[0].address;
              if (pick) {
                pushLog(`[ui] Auto-selected Exit Node: ${pick}`);
                applyExitNode(pick);
              }
            }
          }
        } else {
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
        maybeOpenFirstLoadIndexPrompt();
        if (hasSavedIndexMeta()) {
          setTimeout(() => {
            void refreshIndexState();
          }, 0);
        }
      }
      break;
    }
    case 'BOOT_READY':
      state.booting = false;
      state.bootReady = true;
      state.bootStage = '';
      state.bootDetail = '';
      state.bootPercent = null;
      pushLog('Double-Hop worker ready.');
      break;
    case 'LOGOUT_DONE':
      state.booting = false;
      state.bootReady = false;
      state.bootStage = '';
      state.bootDetail = '';
      state.bootPercent = null;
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
      state.bootStage = '';
      state.bootDetail = '';
      state.bootPercent = null;
      state.lastError = m.message || 'Fatal worker error';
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
    await Promise.race([
      navigator.serviceWorker.ready.then(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 3000)),
    ]);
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

export async function bootDoubleHop(_opts?: { fromUserGesture?: boolean }): Promise<void> {
  state.mode = 'live';
  state.lastError = '';
  state.lastSuccess = '';
  state.sessionExpiredReason = '';
  state.booting = true;
  state.bootReady = false;
  state.bootStage = 'outer-connecting';
  state.bootDetail = 'Connecting to Tailscale...';
  state.bootPercent = null;
  state.outerAuthUrl = '';
  state.innerAuthUrl = '';
  lastOpenedAuthUrl = '';

  let activeWorker = worker;
  if (!activeWorker) {
    const w = new Worker(new URL('../worker/unkernel.worker.ts', import.meta.url), { type: 'module' });
    w.addEventListener('message', handleWorkerMessage);
    w.addEventListener('error', (err) => {
      const ev = err as ErrorEvent;
      const detail =
        ev.message ||
        (ev.error instanceof Error ? ev.error.message : '') ||
        (ev.filename ? `${ev.filename}:${ev.lineno}` : '') ||
        'Failed to load background worker. If Tailbox was just updated, please reload the page.';
      state.lastError = `Worker error: ${detail}`;
      state.booting = false;
      pushLog(state.lastError);
      if (worker === w) {
        try {
          w.terminate();
        } catch {
          // ignore
        }
        worker = null;
        liveTransport = null;
      }
    });
    w.addEventListener('messageerror', () => {
      state.lastError = 'Worker message deserialization error.';
      state.booting = false;
      pushLog(state.lastError);
    });
    worker = w;
    activeWorker = w;
    liveTransport = new UnkernelVsockTransport(w, state.sessionToken);
  }

  let rootfsUrl = `${BASE_URL}images/taildrive-rootfs.erofs`;
  const manifestAbort = new AbortController();
  const manifestTimer = setTimeout(() => manifestAbort.abort(), 4000);
  try {
    const manifestRes = await fetch(`${BASE_URL}images/manifest.json`, {
      cache: 'no-cache',
      signal: manifestAbort.signal,
    });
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
  } finally {
    clearTimeout(manifestTimer);
  }

  if (!worker || worker !== activeWorker) return;

  activeWorker.postMessage({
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
      memoryMiB: detectMobileDevice() ? 256 : 512,
    },
  });
}

export function openExitNodePicker(): void {
  state.exitNodePickerForced = true;
  state.connectionDrawerOpen = true;
}

export function cancelReconnect(): void {
  if (worker) {
    try {
      worker.terminate();
    } catch {
      // ignore
    }
    worker = null;
    liveTransport = null;
  }
  pendingPings.clear();
  state.booting = false;
  state.bootReady = false;
  state.bootStage = '';
  state.bootDetail = '';
  state.bootPercent = null;
  state.outerAuthUrl = '';
  state.innerAuthUrl = '';
  if (state.outerState === 'running') {
    state.exitNodePickerForced = true;
  } else {
    state.outerState = 'idle';
    state.exitNodePickerForced = false;
  }
  state.connectionDrawerOpen = true;
}

export async function checkWorkerHealthOnResume(): Promise<void> {
  if (state.mode === 'mock' || !worker || state.quad100Ok) return;
  if (!(state.booting || state.outerAuthUrl || state.innerAuthUrl)) return;
  const activeWorker = worker;
  const pingId = `ping-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  const alive = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      pendingPings.delete(pingId);
      resolve(false);
    }, 3000);
    pendingPings.set(pingId, () => {
      clearTimeout(timer);
      resolve(true);
    });
    try {
      activeWorker.postMessage({ type: 'PING', pingId });
    } catch {
      clearTimeout(timer);
      pendingPings.delete(pingId);
      resolve(false);
    }
  });
  if (!alive && worker === activeWorker) {
    try {
      activeWorker.terminate();
    } catch {
      // ignore
    }
    worker = null;
    liveTransport = null;
    state.booting = false;
    state.bootStage = '';
    state.bootDetail = '';
    state.bootPercent = null;
    state.outerState = 'idle';
    state.outerAuthUrl = '';
    state.innerAuthUrl = '';
    state.lastError = 'Connection paused while in the background. Tap Sign in with Tailscale to reconnect.';
    pushLog('[ui] Worker stopped responding after returning from background; reset for clean reconnect.');
  }
}

export function applyExitNode(name: string, _opts?: { fromUserGesture?: boolean }): void {
  const clean = name.trim();
  state.exitNode = clean;
  state.exitNodePickerForced = false;
  state.lastError = '';
  state.quad100Error = '';
  void persistIfEnabled();
  if (state.mode === 'mock') {
    const match = state.exitNodes.find((n) => n.hostname === clean || n.name === clean);
    if (match && match.online !== false) {
      state.outerExitUsable = true;
      state.outerExitReason = '';
      state.quad100Ok = true;
      state.connectionDrawerOpen = false;
      announce(`Connected via ${clean}`);
      void refreshTreeRoot();
      void navigateTo('/');
    } else {
      state.outerExitUsable = false;
      state.outerExitReason = 'exit node offline';
      state.quad100Ok = false;
      announce(`Home device ${clean} is offline.`);
    }
    return;
  }
  if (worker && clean) {
    worker.postMessage({ type: 'SET_EXIT_NODE', exitNode: clean });
    announce(`Selected Exit Node: ${clean}`);
  } else if (!worker && clean) {
    void bootDoubleHop({ fromUserGesture: true });
  }
}

export function retryInnerLogin(): void {
  if (!worker) {
    void bootDoubleHop({ fromUserGesture: true });
    return;
  }
  lastOpenedAuthUrl = '';
  state.innerAuthUrl = '';
  state.bootDetail = 'Retrying secure folder tunnel...';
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

function readSavedIndexMeta(): Partial<IndexStats> | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const rawMeta = localStorage.getItem('tailbox_sqlite_meta_v1');
    if (!rawMeta) return null;
    const parsed = JSON.parse(rawMeta) as Partial<IndexStats>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function hasSavedIndexMeta(): boolean {
  const meta = readSavedIndexMeta();
  if (!meta) return false;
  return (
    (meta.totalItems ?? meta.fileCount ?? 0) > 0 ||
    (meta.tagCount ?? 0) > 0 ||
    (meta.describedItemCount ?? 0) > 0
  );
}

function hydrateIndexStatsFromMeta(): boolean {
  const meta = readSavedIndexMeta();
  if (!meta) return false;
  const hasData =
    (meta.totalItems ?? meta.fileCount ?? 0) > 0 ||
    (meta.tagCount ?? 0) > 0 ||
    (meta.describedItemCount ?? 0) > 0;
  if (!hasData) return false;
  applyIndexStats({
    fileCount: Number(meta.fileCount) || 0,
    folderCount: Number(meta.folderCount) || 0,
    totalItems: Number(meta.totalItems) || (Number(meta.fileCount) || 0) + (Number(meta.folderCount) || 0),
    totalContentBytes: Number(meta.totalContentBytes) || 0,
    tagCount: Number(meta.tagCount) || 0,
    taggedItemCount: Number(meta.taggedItemCount) || 0,
    describedItemCount: Number(meta.describedItemCount) || 0,
    byteLength: Number(meta.byteLength) || 0,
    lastIndexedAt: Number(meta.lastIndexedAt) || 0,
  });
  return true;
}

export async function restoreSavedSession(): Promise<void> {
  // Hydrate saved index stats immediately from localStorage without loading SQLite Wasm on boot.
  // In live mode, defer loading SQLite Wasm until after Tailscale sign-in finishes.
  const hasSavedIndex = hydrateIndexStatsFromMeta();
  if (state.mode === 'mock') {
    if (hasSavedIndex) {
      void refreshIndexState();
    }
    if (isOfflineExitMockParam) {
      return;
    }
    await refreshTreeRoot();
    const deepLink = parseHashPath();
    if (deepLink) {
      await openDeepLink(deepLink);
    } else {
      await navigateTo('/');
    }
    maybeOpenFirstLoadIndexPrompt();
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
    if (state.indexFileCount > 0 || state.indexTagCount > 0) {
      void removeIndexedPath(srcPath).catch(() => undefined);
    }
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
    if (state.indexTotalItems > 0 || state.indexTagCount > 0) {
      void removeIndexedPath(targetPath)
        .then((stats) => {
          applyIndexStats(stats);
          return listAllTags();
        })
        .then((tags) => {
          state.allTags = tags;
        })
        .catch(() => undefined);
    }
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
    async readRange(offset: number, length: number, opts?: import('../transport/types.ts').ReadRangeOptions) {
      const t = getTransport();
      if (!t) throw new Error('Transport offline');
      return t.readRange(meta.path, offset, length, opts);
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

export function openFileTab(entry: TaildriveEntry, opts?: { skipHash?: boolean }): void {
  if (entry.isDirectory) return;
  const existing = state.openTabs.find((t) => t.path === entry.path);
  if (existing) {
    state.activeTabPath = existing.path;
    state.mobilePane = 'viewer';
    if (!opts?.skipHash) syncHashToPath(existing.path);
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
  if (!opts?.skipHash) syncHashToPath(entry.path);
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

// --- Local Search Index, Descriptions & Custom Tags ---

export interface UnifiedSearchResult {
  path: string;
  name: string;
  parent: string;
  size: number;
  lastModified: string;
  isDirectory: boolean;
  tags: string[];
  description: string;
  inCurrentFolder: boolean;
  entry?: TaildriveEntry;
}

let indexAbortFlag = false;
let searchSeq = 0;
const itemTagsMap = new Map<string, string[]>();
const itemDescriptionsMap = new Map<string, string>();

function applyIndexStats(stats: IndexStats, opts?: { keepByteLengthIfZero?: boolean }): void {
  state.indexFileCount = stats.fileCount;
  state.indexFolderCount = stats.folderCount;
  state.indexTotalItems = stats.totalItems;
  state.indexContentBytes = stats.totalContentBytes;
  state.indexTagCount = stats.tagCount;
  state.indexTaggedItemCount = stats.taggedItemCount;
  state.indexDescribedCount = stats.describedItemCount;
  state.indexLastUpdated = stats.lastIndexedAt;
  if (!opts?.keepByteLengthIfZero || stats.byteLength > 0) {
    state.indexByteLength = stats.byteLength;
  }
}

function hasSeenIndexPrompt(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    return localStorage.getItem(INDEX_PROMPT_SEEN_KEY) === '1';
  } catch {
    return true;
  }
}

export function markIndexPromptSeen(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(INDEX_PROMPT_SEEN_KEY, '1');
  } catch {
    // ignore
  }
}

export function dismissIndexPrompt(): void {
  markIndexPromptSeen();
  state.indexPromptOpen = false;
}

export function maybeOpenFirstLoadIndexPrompt(): void {
  if (hasSeenIndexPrompt()) return;
  state.indexPromptOpen = true;
  if (state.availableIndexShares.length === 0 && !state.loadingIndexShares) {
    void discoverIndexableShares();
  }
}

export function getCachedTagsForPath(path: string): string[] {
  // Reading tagsVersion keeps callers reactive without nested selectedPath mutations
  void state.tagsVersion;
  return itemTagsMap.get(path) ?? [];
}

export function getCachedDescriptionForPath(path: string): string {
  void state.tagsVersion;
  return itemDescriptionsMap.get(path) ?? '';
}

export function isSearchActive(): boolean {
  return state.filterQuery.trim().length > 0 || state.activeTagFilters.length > 0;
}

export function matchingTagSuggestions(rawQuery?: string): TagSummary[] {
  const q = (rawQuery ?? state.tagFilterQuery).trim().toLowerCase().replace(/^#+/, '');
  const active = state.activeTagFilters;
  const list = state.allTags.filter((t) => !active.includes(t.tag) && (!q || t.tag.includes(q)));
  list.sort((a, b) => {
    if (q) {
      const aPrefix = a.tag.startsWith(q) ? 0 : 1;
      const bPrefix = b.tag.startsWith(q) ? 0 : 1;
      if (aPrefix !== bPrefix) return aPrefix - bPrefix;
    }
    return b.count - a.count || a.tag.localeCompare(b.tag);
  });
  return list.slice(0, 12);
}

function matchesInViewEntry(entry: TaildriveEntry, parsed: ParsedSearchQuery): boolean {
  const dot = entry.name.lastIndexOf('.');
  const ext = !entry.isDirectory && dot > 0 ? entry.name.slice(dot + 1).toLowerCase() : '';
  if (parsed.exts.length > 0 && (entry.isDirectory || !parsed.exts.includes(ext))) {
    return false;
  }
  const entryTags = getCachedTagsForPath(entry.path);
  if (parsed.tags.length > 0 && !parsed.tags.every((t) => entryTags.includes(t))) {
    return false;
  }
  const lowerName = entry.name.toLowerCase();
  const lowerDesc = getCachedDescriptionForPath(entry.path).toLowerCase();
  for (const tok of parsed.freeTokens) {
    if (!lowerName.includes(tok) && !lowerDesc.includes(tok) && !entryTags.some((tg) => tg.includes(tok))) {
      return false;
    }
  }
  return true;
}

export function unifiedSearchResults(): UnifiedSearchResult[] {
  const parsed = parseSearchQuery(state.filterQuery, state.activeTagFilters);
  const inView = state.entries.filter((e) => matchesInViewEntry(e, parsed));
  const dir = state.sortDir === 'asc' ? 1 : -1;
  inView.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    if (state.sortField === 'size') return (a.size - b.size) * dir;
    if (state.sortField === 'lastModified') return a.lastModified.localeCompare(b.lastModified) * dir;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) * dir;
  });

  const results: UnifiedSearchResult[] = [];
  const seen = new Set<string>();
  for (const e of inView) {
    seen.add(e.path);
    results.push({
      path: e.path,
      name: e.name,
      parent: state.currentPath,
      size: e.size,
      lastModified: e.lastModified,
      isDirectory: e.isDirectory,
      tags: getCachedTagsForPath(e.path),
      description: getCachedDescriptionForPath(e.path),
      inCurrentFolder: true,
      entry: e,
    });
  }
  for (const hit of state.searchResults) {
    if (seen.has(hit.path)) continue;
    seen.add(hit.path);
    results.push({
      path: hit.path,
      name: hit.name,
      parent: hit.parent,
      size: hit.size,
      lastModified: hit.lastModified,
      isDirectory: hit.isDir,
      tags: hit.tags,
      description: hit.description,
      inCurrentFolder: false,
    });
  }
  return results;
}

async function refreshIndexState(): Promise<void> {
  try {
    const stats = await initSearchIndex();
    applyIndexStats(stats);
    state.allTags = await listAllTags();
    const entries = await getAllTagEntries();
    itemTagsMap.clear();
    for (const row of entries) {
      const list = itemTagsMap.get(row.path) ?? [];
      list.push(row.tag);
      itemTagsMap.set(row.path, list);
    }
    const descs = await getAllDescriptions();
    itemDescriptionsMap.clear();
    for (const row of descs) {
      itemDescriptionsMap.set(row.path, row.description);
    }
    state.tagsVersion++;
  } catch (err) {
    pushLog(`Search index init warning: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function refreshSelectedItemTags(path?: string): Promise<void> {
  const target = path ?? (state.selectedPath || state.activeTabPath);
  if (!target) {
    state.selectedItemTags = [];
    return;
  }
  try {
    const tags = await getTagsForPath(target);
    itemTagsMap.set(target, tags);
    state.selectedItemTags = tags;
    state.tagsVersion++;
  } catch {
    state.selectedItemTags = [];
  }
}

export async function runUnifiedSearch(): Promise<void> {
  const seq = ++searchSeq;
  if (!isSearchActive()) {
    state.searchResults = [];
    return;
  }
  if (state.indexTotalItems === 0 && state.indexTagCount === 0 && state.indexDescribedCount === 0) {
    state.searchResults = [];
    return;
  }
  try {
    const hits = await searchIndex(state.filterQuery, { activeTags: state.activeTagFilters });
    if (seq !== searchSeq) return;
    state.searchResults = hits;
  } catch (err) {
    if (seq !== searchSeq) return;
    pushLog(`Search index query error: ${err instanceof Error ? err.message : String(err)}`);
    state.searchResults = [];
  }
}

export function toggleActiveTagFilter(tag: string): void {
  const clean = tag.trim().toLowerCase().replace(/^#+/, '');
  if (!clean) return;
  if (state.activeTagFilters.includes(clean)) {
    state.activeTagFilters = state.activeTagFilters.filter((t) => t !== clean);
  } else {
    state.activeTagFilters = [...state.activeTagFilters, clean];
  }
  state.tagFilterQuery = '';
  state.tagTypeaheadIndex = 0;
  void runUnifiedSearch();
}

export function clearActiveTagFilters(): void {
  state.activeTagFilters = [];
  state.tagFilterQuery = '';
  state.tagTypeaheadIndex = 0;
  void runUnifiedSearch();
}

export async function saveDescriptionForPath(
  path: string,
  rawDescription: string,
  entryMeta?: Partial<TaildriveEntry>,
): Promise<void> {
  if (!path) return;
  try {
    const { description, stats } = await setDescription(path, rawDescription, entryMeta);
    applyIndexStats(stats);
    if (description) {
      itemDescriptionsMap.set(path, description);
    } else {
      itemDescriptionsMap.delete(path);
    }
    state.tagsVersion++;
    if (isSearchActive()) {
      await runUnifiedSearch();
    }
    state.lastSuccess = description ? 'Saved file description.' : 'Cleared file description.';
    announce(state.lastSuccess);
  } catch (err) {
    state.lastError = `Description error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export async function exportSearchIndexFile(): Promise<void> {
  try {
    const bytes = await exportDbBytes();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tailbox-search-index-${dateStamp}.tbidx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    state.lastSuccess = 'Downloaded search index.';
    announce(state.lastSuccess);
  } catch (err) {
    state.lastError = `Export error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export async function importSearchIndexFile(file: File): Promise<boolean> {
  state.lastError = '';
  try {
    const buf = await file.arrayBuffer();
    const stats = await importDbBytes(new Uint8Array(buf));
    applyIndexStats(stats);
    await refreshIndexState();
    if (isSearchActive()) {
      await runUnifiedSearch();
    }
    state.indexPercent = state.indexTotalItems > 0 ? 100 : 0;
    state.lastSuccess = `Imported search index: ${state.indexFileCount} files, ${state.indexTagCount} tags, ${state.indexDescribedCount} descriptions.`;
    announce(state.lastSuccess);
    return true;
  } catch (err) {
    state.lastError = `Import error: ${err instanceof Error ? err.message : String(err)}`;
    return false;
  }
}

export async function addTagToPath(
  path: string,
  rawTag: string,
  entryMeta?: Partial<TaildriveEntry>,
): Promise<void> {
  const clean = rawTag.trim();
  if (!path || !clean) return;
  try {
    const { tags, stats } = await addTag(path, clean, entryMeta);
    applyIndexStats(stats);
    itemTagsMap.set(path, tags);
    state.tagsVersion++;
    state.allTags = await listAllTags();
    if ((state.selectedPath || state.activeTabPath) === path) {
      state.selectedItemTags = tags;
    }
    state.tagInputValue = '';
    if (isSearchActive()) {
      await runUnifiedSearch();
    }
    announce(`Added tag ${clean}`);
  } catch (err) {
    state.lastError = `Tag error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export async function removeTagFromPath(path: string, tag: string): Promise<void> {
  if (!path || !tag) return;
  try {
    const { tags, stats } = await removeTag(path, tag);
    applyIndexStats(stats);
    itemTagsMap.set(path, tags);
    state.tagsVersion++;
    state.allTags = await listAllTags();
    if (state.activeTagFilters.includes(tag) && !state.allTags.some((t) => t.tag === tag)) {
      state.activeTagFilters = state.activeTagFilters.filter((t) => t !== tag);
    }
    if ((state.selectedPath || state.activeTabPath) === path) {
      state.selectedItemTags = tags;
    }
    if (isSearchActive()) {
      await runUnifiedSearch();
    }
  } catch (err) {
    state.lastError = `Tag error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function cancelBuildSearchIndex(): void {
  indexAbortFlag = true;
}

export function toggleIndexShare(path: string): void {
  const norm = path.endsWith('/') ? path : `${path}/`;
  const next = state.selectedIndexShares.includes(norm)
    ? state.selectedIndexShares.filter((p) => p !== norm)
    : [...state.selectedIndexShares, norm];
  state.selectedIndexShares = next;
  saveSelectedIndexShares(next);
}

export function setAllIndexShares(selectAll: boolean): void {
  const next = selectAll ? state.availableIndexShares.map((s) => s.path) : [];
  state.selectedIndexShares = next;
  saveSelectedIndexShares(next);
}

export async function discoverIndexableShares(): Promise<void> {
  const t = getTransport();
  if (!t || (!state.quad100Ok && state.mode !== 'mock') || state.loadingIndexShares) return;
  state.loadingIndexShares = true;
  const found: IndexShareOption[] = [];
  try {
    const tailnets = (await t.listDirectory('/')).filter((e) => e.isDirectory);
    for (const tn of tailnets) {
      try {
        const machines = (await t.listDirectory(tn.path)).filter((e) => e.isDirectory);
        for (const m of machines) {
          try {
            const shares = (await t.listDirectory(m.path)).filter((e) => e.isDirectory);
            for (const s of shares) {
              found.push({
                path: s.path.endsWith('/') ? s.path : `${s.path}/`,
                tailnet: tn.name,
                machine: m.name,
                share: s.name,
                access: s.access ?? 'unknown',
              });
            }
          } catch {
            // skip unreadable machine
          }
        }
      } catch {
        // skip unreadable tailnet
      }
    }
    found.sort((a, b) => a.machine.localeCompare(b.machine) || a.share.localeCompare(b.share));
    state.availableIndexShares = found;
  } catch (err) {
    pushLog(`[index] Share discovery failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    state.loadingIndexShares = false;
  }
}

state.$on('connectionDrawerOpen', (open) => {
  if (open && (state.quad100Ok || state.mode === 'mock') && state.availableIndexShares.length === 0 && !state.loadingIndexShares) {
    void discoverIndexableShares();
  }
});

export async function buildFullSearchIndex(targetPaths?: string[]): Promise<void> {
  const t = getTransport();
  if (!t || state.indexing) return;
  const rawRoots = targetPaths && targetPaths.length > 0 ? targetPaths : state.selectedIndexShares;
  const roots = rawRoots
    .map((p) => (normalizePath(p).endsWith('/') ? normalizePath(p) : `${normalizePath(p)}/`))
    .filter((p) => p.length > 0);
  if (roots.length === 0) {
    state.lastError = 'Select at least one Taildrive share to index.';
    return;
  }

  indexAbortFlag = false;
  state.indexing = true;
  state.lastError = '';
  state.indexFoldersScanned = 0;
  state.indexFoldersTotal = roots.length;
  state.indexCurrentPath = roots[0];
  state.indexPercent = 0;
  state.indexingProgress = `0% · Scanning ${roots.length} share${roots.length === 1 ? '' : 's'}...`;

  // Clear previous file entries while preserving custom tags so unchecked shares are removed cleanly.
  try {
    const cleared = await clearSearchIndex(true);
    applyIndexStats(cleared);
  } catch {
    // proceed with fresh upsert
  }

  const queue: string[] = [...roots];
  const visited = new Set<string>();
  let foldersScanned = 0;

  try {
    const workerCount = 2;
    const crawlOne = async () => {
      while (!indexAbortFlag && queue.length > 0) {
        const dir = queue.shift();
        if (!dir || visited.has(dir)) continue;
        visited.add(dir);
        state.indexCurrentPath = dir;
        try {
          const items = await t.listDirectory(dir);
          foldersScanned++;
          if (items.length > 0) {
            const stats = await upsertEntries(items, { persist: false });
            applyIndexStats(stats, { keepByteLengthIfZero: true });
          }
          for (const item of items) {
            if (item.isDirectory && !visited.has(item.path)) {
              queue.push(item.path);
            }
          }
          const totalKnown = Math.max(1, visited.size + queue.length);
          const pct = Math.min(99, Math.round((foldersScanned / totalKnown) * 100));
          state.indexFoldersScanned = foldersScanned;
          state.indexFoldersTotal = totalKnown;
          state.indexPercent = pct;
          state.indexingProgress = `${pct}% · ${state.indexFileCount} files, ${state.indexFolderCount} folders (${foldersScanned}/${totalKnown} scanned)`;
        } catch (err) {
          pushLog(`[index] Skip ${dir}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => crawlOne()));
    const finalStats = await upsertEntries([]);
    applyIndexStats(finalStats);
    state.allTags = await listAllTags();

    if (indexAbortFlag) {
      state.indexCurrentPath = '';
      state.lastSuccess = `Indexing stopped (${finalStats.fileCount} files saved locally).`;
    } else {
      state.indexFoldersScanned = foldersScanned;
      state.indexFoldersTotal = Math.max(1, foldersScanned);
      state.indexPercent = 100;
      state.indexCurrentPath = '';
      state.lastSuccess = `Search index ready: ${finalStats.fileCount} files and ${finalStats.folderCount} folders across ${foldersScanned} scanned folders.`;
    }
    announce(state.lastSuccess);
    if (isSearchActive()) {
      await runUnifiedSearch();
    }
  } catch (err) {
    state.lastError = `Index error: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    state.indexing = false;
    state.indexingProgress = '';
    indexAbortFlag = false;
  }
}

export async function clearLocalSearchIndex(keepTags = true): Promise<void> {
  try {
    const stats = await clearSearchIndex(keepTags);
    applyIndexStats(stats);
    state.indexFoldersScanned = 0;
    state.indexFoldersTotal = 0;
    state.indexCurrentPath = '';
    state.indexPercent = 0;
    state.allTags = await listAllTags();
    state.searchResults = [];
    if (!keepTags) {
      itemTagsMap.clear();
      itemDescriptionsMap.clear();
      state.activeTagFilters = [];
      state.selectedItemTags = [];
      state.tagsVersion++;
    }
    state.lastSuccess = keepTags ? 'Cleared file index (kept tags & descriptions).' : 'Cleared search index, tags, and descriptions.';
  } catch (err) {
    state.lastError = `Clear index error: ${err instanceof Error ? err.message : String(err)}`;
  }
}
