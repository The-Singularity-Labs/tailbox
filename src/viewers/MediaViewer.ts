import type { FileMetadataDTO, FileViewerPlugin } from './types.ts';

const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus']);

export const MediaViewerPlugin: FileViewerPlugin = {
  id: 'media',
  label: 'Audio / Video Stream',
  priority: 90,
  executionMode: 'host',
  canView(meta: FileMetadataDTO): boolean {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    return (
      VIDEO_EXTS.has(ext) ||
      AUDIO_EXTS.has(ext) ||
      meta.mimeType.startsWith('video/') ||
      meta.mimeType.startsWith('audio/')
    );
  },
  mount(container, { meta, bridge }) {
    const ext = meta.name.split('.').pop()?.toLowerCase() ?? '';
    const isAudio = AUDIO_EXTS.has(ext) || meta.mimeType.startsWith('audio/');
    const url = bridge.getStreamUrl();

    const root = document.createElement('div');
    root.className = 'tac-viewer-pane';

    const bar = document.createElement('div');
    bar.className = 'tac-viewer-bar';
    const label = document.createElement('span');
    label.className = 'tac-mono';
    label.textContent = `${isAudio ? 'AUDIO' : 'VIDEO'} · 206 range stream`;
    bar.append(label);

    const stage = document.createElement('div');
    stage.className = 'tac-media-stage';
    const media = document.createElement(isAudio ? 'audio' : 'video') as HTMLMediaElement;
    media.controls = true;
    media.preload = 'metadata';
    media.src = url;
    media.className = isAudio ? 'tac-audio-el' : 'tac-video';

    const notice = document.createElement('div');
    notice.className = 'tac-banner warn';
    notice.style.display = 'none';
    notice.textContent = 'Browser cannot play this media format directly. Use Download to open locally.';

    const updateBuf = () => {
      if (media.buffered.length > 0 && media.duration > 0) {
        const end = media.buffered.end(media.buffered.length - 1);
        label.textContent = `${isAudio ? 'AUDIO' : 'VIDEO'} · buffered ${end.toFixed(1)}s / ${media.duration.toFixed(1)}s`;
      }
    };
    media.addEventListener('progress', updateBuf);
    media.addEventListener('loadedmetadata', updateBuf);
    media.addEventListener('error', () => {
      notice.style.display = 'block';
      label.textContent = `${isAudio ? 'AUDIO' : 'VIDEO'} · unsupported format or stream error`;
    });

    stage.append(notice, media);
    root.append(bar, stage);
    container.replaceChildren(root);

    return () => {
      media.pause();
      media.removeAttribute('src');
      media.load();
    };
  },
};
