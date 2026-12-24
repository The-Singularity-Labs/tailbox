import { html, type ArrowTemplate } from '@arrow-js/core';
import {
  Folder,
  FolderOpen,
  File,
  FileCode2,
  FileText,
  FileImage,
  FileVideo,
  FileAudio,
  FileJson,
  FileSpreadsheet,
  HardDrive,
  Server,
  Upload,
  Download,
  RefreshCw,
  FolderPlus,
  Trash2,
  Pencil,
  Maximize2,
  Minimize2,
  Info,
  Settings,
  Search,
  X,
  ChevronRight,
  ChevronDown,
  Shield,
  ShieldAlert,
  ArrowUp,
  ExternalLink,
  Copy,
  Check,
  Terminal,
  Binary,
  Sun,
  Moon,
  LayoutGrid,
  List,
  Play,
  Eye,
  Share2,
  Database,
  Tag,
  type IconNode,
} from 'lucide';

function renderNode(nodes: IconNode, size = 14, strokeWidth = 1.5, cls = ''): string {
  const inner = nodes
    .map(([tag, attrs]) => {
      const a = Object.entries(attrs)
        .map(([k, v]) => `${k}="${String(v)}"`)
        .join(' ');
      return `<${tag} ${a}></${tag}>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" class="tac-icon ${cls}" aria-hidden="true">${inner}</svg>`;
}

export const iconNodes = {
  folder: Folder,
  folderOpen: FolderOpen,
  file: File,
  code: FileCode2,
  text: FileText,
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  json: FileJson,
  spreadsheet: FileSpreadsheet,
  drive: HardDrive,
  server: Server,
  upload: Upload,
  download: Download,
  refresh: RefreshCw,
  folderPlus: FolderPlus,
  trash: Trash2,
  edit: Pencil,
  maximize: Maximize2,
  minimize: Minimize2,
  info: Info,
  settings: Settings,
  search: Search,
  close: X,
  chevronRight: ChevronRight,
  chevronDown: ChevronDown,
  shield: Shield,
  shieldAlert: ShieldAlert,
  arrowUp: ArrowUp,
  externalLink: ExternalLink,
  copy: Copy,
  check: Check,
  terminal: Terminal,
  binary: Binary,
  sun: Sun,
  moon: Moon,
  grid: LayoutGrid,
  list: List,
  play: Play,
  eye: Eye,
  share: Share2,
  database: Database,
  tag: Tag,
} as const;

export type IconName = keyof typeof iconNodes;

const iconTemplateStrings = new Map<string, string[]>();

export function svgEl(name: IconName, size = 14, cls = ''): ArrowTemplate {
  const key = `${name}:${size}:${cls}`;
  let strings = iconTemplateStrings.get(key);
  if (!strings) {
    strings = [renderNode(iconNodes[name], size, 1.5, cls)];
    iconTemplateStrings.set(key, strings);
  }
  return html(strings);
}

export function iconForEntry(name: string, isDir: boolean, depth = 4): IconName {
  if (isDir) {
    if (depth === 1) return 'shield';
    if (depth === 2) return 'server';
    if (depth === 3) return 'drive';
    return 'folder';
  }
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'go', 'py', 'rs', 'sh', 'css', 'html', 'sql', 'c', 'h', 'cpp', 'java', 'nix', 'toml', 'yaml', 'yml'].includes(ext)) return 'code';
  if (['md', 'markdown', 'txt', 'log', 'epub', 'docx', 'doc', 'pptx', 'ppt'].includes(ext)) return 'text';
  if (['json', 'jsonc'].includes(ext)) return 'json';
  if (['csv', 'tsv', 'xlsx', 'xls', 'ods'].includes(ext)) return 'spreadsheet';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) return 'image';
  if (['mp4', 'webm', 'mov', 'mkv', 'wmv', 'flv', 'avi', 'mpeg', 'mpg', '3gp'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'ogg', 'flac', 'm4a'].includes(ext)) return 'audio';
  if (['bin', 'wasm', 'erofs', 'iso', 'exe'].includes(ext)) return 'binary';
  return 'file';
}
