import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';

const LEGACY_VIDEO_EXTS = new Set(['wmv', 'flv', 'avi', 'mkv', 'mpeg', 'mpg', '3gp', 'm2ts', 'mts']);
const REMUX_FIRST_EXTS = new Set(['flv', 'mkv', 'm2ts', 'mts', 'ts']);
const MAX_RECOMMENDED_BYTES = 150 * 1024 * 1024;

type FFmpegInstance = {
  load: (opts: { coreURL: string; wasmURL: string }) => Promise<unknown>;
  on: (event: string, cb: (ev: { progress?: number; message?: string }) => void) => void;
  off?: (event: string, cb: (ev: { progress?: number; message?: string }) => void) => void;
  writeFile: (path: string, data: Uint8Array) => Promise<boolean>;
  readFile: (path: string) => Promise<Uint8Array | string>;
  deleteFile: (path: string) => Promise<boolean>;
  exec: (args: string[]) => Promise<number>;
  terminate: () => void;
};

let cachedFfmpeg: FFmpegInstance | null = null;
let ffmpegLoading: Promise<FFmpegInstance> | null = null;

async function getFFmpeg(): Promise<FFmpegInstance> {
  if (cachedFfmpeg) return cachedFfmpeg;
  if (ffmpegLoading) return ffmpegLoading;
  ffmpegLoading = (async () => {
    const [{ FFmpeg }, coreMod, wasmMod] = await Promise.all([
      import('@ffmpeg/ffmpeg'),
      import('@ffmpeg/core?url'),
      import('@ffmpeg/core/wasm?url'),
    ]);
    const ff = new FFmpeg() as unknown as FFmpegInstance;
    await ff.load({
      coreURL: coreMod.default,
      wasmURL: wasmMod.default,
    });
    cachedFfmpeg = ff;
    return ff;
  })().finally(() => {
    ffmpegLoading = null;
  });
  return ffmpegLoading;
}

function resetFFmpeg(): void {
  try {
    cachedFfmpeg?.terminate();
  } catch {
    // ignore
  }
  cachedFfmpeg = null;
  ffmpegLoading = null;
}

export const LegacyVideoViewerPlugin: FileViewerPlugin = {
  id: 'legacy-video',
  label: 'Video (Compat)',
  priority: 92,
  executionMode: 'host',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    if (LEGACY_VIDEO_EXTS.has(ext)) return true;
    // Only treat .ts as MPEG-TS video when the MIME type says video (never hijack TypeScript files)
    return ext === 'ts' && (meta.mimeType === 'video/mp2t' || meta.mimeType === 'video/mpeg');
  },
  mount(container, { meta, bridge }) {
    let disposed = false;
    let cancelled = false;
    let objectUrl = '';
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? 'video';

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const label = document.createElement('span');
    label.className = 'tac-micro-label';
    label.textContent = `${ext.toUpperCase()} Video`;
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'tac-btn tac-btn-xs danger';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.style.display = 'none';
    const dlLink = document.createElement('a');
    dlLink.className = 'tac-btn tac-btn-xs';
    dlLink.href = bridge.getStreamUrl({ download: true });
    dlLink.target = '_blank';
    dlLink.rel = 'noreferrer';
    dlLink.textContent = 'Download';
    bar.append(label, cancelBtn, dlLink);

    const stage = document.createElement('div');
    stage.className = 'tac-media-stage';

    const statusBox = document.createElement('div');
    statusBox.className = 'tac-compat-box';
    const statusText = document.createElement('div');
    statusText.className = 'tac-compat-title';
    statusText.textContent = `Preparing ${ext.toUpperCase()} playback...`;
    const statusSub = document.createElement('div');
    statusSub.className = 'tac-compat-sub';
    statusSub.textContent = 'Loading local video converter (runs privately in your browser).';
    const progressWrap = document.createElement('div');
    progressWrap.className = 'tac-progress-track';
    const progressFill = document.createElement('div');
    progressFill.className = 'tac-progress-fill';
    progressWrap.append(progressFill);
    statusBox.append(statusText, statusSub, progressWrap);
    stage.append(statusBox);

    root.append(bar, stage);
    container.replaceChildren(root);

    const startConvert = async () => {
      cancelled = false;
      cancelBtn.style.display = 'inline-flex';
      progressWrap.style.display = 'block';
      progressFill.style.width = '8%';

      try {
        statusText.textContent = 'Loading video converter...';
        const ff = await getFFmpeg();
        if (disposed || cancelled) return;

        const onProgress = (ev: { progress?: number }) => {
          if (disposed || cancelled) return;
          const pct = Math.max(0, Math.min(100, Math.round((ev.progress ?? 0) * 100)));
          progressFill.style.width = `${Math.max(10, pct)}%`;
          statusSub.textContent = `Converting locally: ${pct}%`;
        };
        ff.on('progress', onProgress);

        statusText.textContent = 'Downloading video from Taildrive...';
        const maxLen = meta.size > 0 ? meta.size : 250 * 1024 * 1024;
        const inputBytes = await bridge.readRange(0, maxLen);
        if (disposed || cancelled) return;

        const inFile = `in_${Date.now()}.${ext}`;
        const outFile = `out_${Date.now()}.mp4`;
        await ff.writeFile(inFile, inputBytes);

        let code = 1;
        if (REMUX_FIRST_EXTS.has(ext)) {
          statusText.textContent = 'Quick-remuxing to MP4...';
          statusSub.textContent = 'No re-encoding needed if codecs are compatible.';
          code = await ff.exec(['-i', inFile, '-c', 'copy', '-movflags', '+faststart', outFile]);
        }

        if (code !== 0 && !disposed && !cancelled) {
          statusText.textContent = `Converting ${ext.toUpperCase()} to MP4...`;
          statusSub.textContent = 'Fast local conversion so your browser can play it smoothly.';
          code = await ff.exec([
            '-i', inFile,
            '-c:v', 'libx264',
            '-preset', 'ultrafast',
            '-crf', '26',
            '-c:a', 'aac',
            '-movflags', '+faststart',
            outFile,
          ]);
        }

        ff.off?.('progress', onProgress);
        if (disposed || cancelled) {
          await ff.deleteFile(inFile).catch(() => undefined);
          await ff.deleteFile(outFile).catch(() => undefined);
          return;
        }
        if (code !== 0) {
          throw new Error(`Could not convert this ${ext.toUpperCase()} video (exit code ${code}).`);
        }

        const outData = await ff.readFile(outFile);
        await ff.deleteFile(inFile).catch(() => undefined);
        await ff.deleteFile(outFile).catch(() => undefined);

        const rawBytes = typeof outData === 'string' ? new TextEncoder().encode(outData) : outData;
        objectUrl = URL.createObjectURL(new Blob([new Uint8Array(rawBytes)], { type: 'video/mp4' }));

        const video = document.createElement('video');
        video.controls = true;
        video.setAttribute('playsinline', '');
        video.src = objectUrl;
        video.className = 'tac-video';

        cancelBtn.style.display = 'none';
        label.textContent = `${ext.toUpperCase()} · Playing as MP4`;
        stage.replaceChildren(video);
      } catch (err) {
        if (disposed || cancelled) return;
        cancelBtn.style.display = 'none';
        progressWrap.style.display = 'none';
        statusText.textContent = 'Playback unavailable';
        statusSub.textContent = `${err instanceof Error ? err.message : String(err)} Use Download to open it in a local player.`;
      }
    };

    cancelBtn.onclick = () => {
      cancelled = true;
      resetFFmpeg();
      cancelBtn.style.display = 'none';
      progressWrap.style.display = 'none';
      statusText.textContent = 'Conversion cancelled';
      statusSub.textContent = 'Use Download to open this video locally.';
    };

    if (meta.size > MAX_RECOMMENDED_BYTES) {
      const mb = Math.round(meta.size / (1024 * 1024));
      progressWrap.style.display = 'none';
      statusText.textContent = `Large ${ext.toUpperCase()} file (${mb} MB)`;
      statusSub.textContent =
        'Converting very large videos in a browser can be slow on phones. Download is recommended, or tap Convert Anyway.';
      const goBtn = document.createElement('button');
      goBtn.className = 'tac-btn primary';
      goBtn.textContent = 'Convert Anyway';
      goBtn.onclick = () => {
        goBtn.remove();
        void startConvert();
      };
      statusBox.append(goBtn);
    } else {
      void startConvert();
    }

    return () => {
      disposed = true;
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  },
};
