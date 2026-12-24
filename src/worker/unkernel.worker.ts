import {
  CONTROL_STREAM_ID,
  CreditWindow,
  DEFAULT_WINDOW,
  FrameDecoder,
  FrameFlags,
  FrameType,
  MAX_CHUNK_SIZE,
  decodeJsonPayload,
  decodeWindowUpdate,
  encodeFrame,
  encodeJsonFrame,
  encodeWindowUpdate,
  type ErrorPayloadDTO,
  type ReqHeadDTO,
  type RespHeadDTO,
} from '../protocol/frames.ts';

export interface WorkerBootConfig {
  rootfsUrl: string;
  controlUrl?: string;
  innerControlUrl?: string;
  controlPublicKey?: string;
  caCertPem?: string;
  /** Optional upfront Exit Node; if omitted, Outer Hop boots first and streams status.exitNodes */
  exitNode?: string;
  outerAuthKey?: string;
  innerAuthKey?: string;
  outerHostname?: string;
  innerHostname?: string;
  outerState?: unknown;
  innerStateB64?: string;
  strategy?: 'auto' | 'path-a-http' | 'path-a-socks5' | 'path-b1-tun';
  memoryMiB?: number;
}

interface StreamSink {
  onHead: (head: RespHeadDTO) => void;
  onChunk: (chunk: Uint8Array) => void;
  onEnd: () => void;
  onError: (err: ErrorPayloadDTO) => void;
}

class HostVsockMux {
  private writer: WritableStreamDefaultWriter<Uint8Array | string>;
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private decoder = new FrameDecoder();
  private nextStreamId = 1;
  private ctrlWaiters = new Map<string, { resolve: (m: any) => void; reject: (e: Error) => void }>();
  private ctrlListener: ((m: any) => void) | null = null;
  private streams = new Map<number, { sink: StreamSink; sendWin: CreditWindow }>();
  private closed = false;

  constructor(
    conn: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array | string> },
    onCtrlEvent?: (m: any) => void,
  ) {
    this.writer = conn.writable.getWriter();
    this.reader = conn.readable.getReader();
    this.ctrlListener = onCtrlEvent ?? null;
    void this.readLoop();
  }

  private async readLoop(): Promise<void> {
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) break;
        const frames = this.decoder.push(value);
        for (const f of frames) {
          if (f.streamId === CONTROL_STREAM_ID && f.type === FrameType.CtrlMsg) {
            const msg = decodeJsonPayload<any>(f.payload);
            const waiter = msg?.id ? this.ctrlWaiters.get(msg.id) : undefined;
            if (waiter) {
              this.ctrlWaiters.delete(msg.id);
              waiter.resolve(msg);
            } else {
              this.ctrlListener?.(msg);
            }
            continue;
          }
          const st = this.streams.get(f.streamId);
          if (!st) continue;
          const end = (f.flags & FrameFlags.EndStream) !== 0;
          if (f.type === FrameType.RespHead) {
            st.sink.onHead(decodeJsonPayload<RespHeadDTO>(f.payload));
            if (end) {
              this.streams.delete(f.streamId);
              st.sendWin.close();
              st.sink.onEnd();
            }
          } else if (f.type === FrameType.RespBody) {
            if (f.payload.byteLength > 0) {
              st.sink.onChunk(f.payload);
              void this.writeFrame(
                encodeFrame(f.streamId, FrameType.WindowUpdate, FrameFlags.None, encodeWindowUpdate(f.payload.byteLength)),
              );
            }
            if (end) {
              this.streams.delete(f.streamId);
              st.sendWin.close();
              st.sink.onEnd();
            }
          } else if (f.type === FrameType.WindowUpdate) {
            st.sendWin.add(decodeWindowUpdate(f.payload));
          } else if (f.type === FrameType.Error) {
            this.streams.delete(f.streamId);
            st.sendWin.close();
            st.sink.onError(decodeJsonPayload<ErrorPayloadDTO>(f.payload));
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      for (const [, w] of this.ctrlWaiters) w.reject(new Error(`vsock closed: ${msg}`));
      this.ctrlWaiters.clear();
      for (const [, st] of this.streams) {
        st.sendWin.close();
        st.sink.onError({ code: 'VSOCK_CLOSED', message: msg, retryable: true });
      }
      this.streams.clear();
    }
  }

  private writeChain: Promise<void> = Promise.resolve();
  private writeFrame(bytes: Uint8Array): Promise<void> {
    const next = this.writeChain.then(() => this.writer.write(bytes));
    this.writeChain = next.catch((err) => {
      log(`[vsock] writeFrame error: ${err instanceof Error ? err.message : String(err)}`);
    });
    return next;
  }

  ctrl(op: string, params: Record<string, unknown> = {}, timeoutMs = 20000): Promise<any> {
    const id = `${op}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.ctrlWaiters.delete(id);
        reject(new Error(`Control RPC timeout: ${op}`));
      }, timeoutMs);
      this.ctrlWaiters.set(id, {
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      void this.writeFrame(encodeJsonFrame(CONTROL_STREAM_ID, FrameType.CtrlMsg, FrameFlags.None, { id, op, params }));
    });
  }

  openStream(req: ReqHeadDTO, sink: StreamSink, hasBody: boolean) {
    const streamId = this.nextStreamId;
    this.nextStreamId += 2;
    const sendWin = new CreditWindow(DEFAULT_WINDOW);
    this.streams.set(streamId, { sink, sendWin });

    void this.writeFrame(
      encodeJsonFrame(streamId, FrameType.ReqHead, hasBody ? FrameFlags.None : FrameFlags.EndStream, req),
    );

    return {
      streamId,
      sendWin,
      writeChunk: async (chunk: Uint8Array, end: boolean) => {
        if (chunk.byteLength === 0 && end) {
          await this.writeFrame(encodeFrame(streamId, FrameType.ReqBody, FrameFlags.EndStream));
          return;
        }
        let off = 0;
        while (off < chunk.byteLength) {
          const take = await sendWin.acquireUpTo(Math.min(MAX_CHUNK_SIZE, chunk.byteLength - off));
          if (take === 0) throw new Error('Stream cancelled or closed');
          const slice = chunk.subarray(off, off + take);
          off += take;
          const isLast = end && off >= chunk.byteLength;
          await this.writeFrame(
            encodeFrame(streamId, FrameType.ReqBody, isLast ? FrameFlags.EndStream : FrameFlags.None, slice),
          );
        }
      },
      cancel: () => {
        if (!this.streams.has(streamId)) return;
        this.streams.delete(streamId);
        sendWin.close();
        void this.writeFrame(encodeFrame(streamId, FrameType.Cancel, FrameFlags.EndStream));
      },
    };
  }

  close(): void {
    this.closed = true;
    for (const [, st] of this.streams) st.sendWin.close();
    this.streams.clear();
  }
}

let vm: any = null;
let mux: HostVsockMux | null = null;
let tsClient: any = null;
let netStack: any = null;
let statusTimer: ReturnType<typeof setInterval> | null = null;
let lastBootCfg: WorkerBootConfig | null = null;
let innerStarted = false;
let innerStarting = false;
let guestBooting = false;
let guestAbort: AbortController | null = null;

const activeUploads = new Map<string, () => void>();
const activeSwStreams = new Map<string, () => void>();
const activeRpcs = new Map<string, () => void>();

function post(msg: unknown, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    (self as any).postMessage(msg, transfer);
  } else {
    (self as any).postMessage(msg);
  }
}

function postBootStage(stage: string, detail: string, percent: number | null = null): void {
  post({ type: 'BOOT_STAGE', stage, detail, percent });
}

function log(line: string): void {
  post({ type: 'LOG', line });
}

function startStatusPolling(): void {
  if (statusTimer) clearInterval(statusTimer);
  let lastStateB64 = lastBootCfg?.innerStateB64 || '';
  statusTimer = setInterval(async () => {
    if (!mux) return;
    try {
      const st = await mux.ctrl('CTRL_INNER_STATUS', {}, 8000);
      if (st?.ok && st.data) {
        post({ type: 'INNER_STATUS', status: st.data });
        if (st.data.backendState === 'Running' && !lastStateB64) {
          const exp = await mux.ctrl('CTRL_INNER_STATE_EXPORT', {}, 5000);
          if (exp?.ok && exp.data?.stateB64) {
            lastStateB64 = exp.data.stateB64;
            post({ type: 'INNER_STATE', stateB64: lastStateB64 });
          }
        }
      }
    } catch {
      // ignore transient polling errors
    }
  }, 2500);
}

async function startInnerTailscaled(overrideStrategy?: string): Promise<void> {
  if (!mux || !lastBootCfg || innerStarting) return;
  innerStarting = true;
  try {
    const rawStrat = overrideStrategy || lastBootCfg.strategy;
    const strategy = rawStrat && rawStrat !== 'auto' ? rawStrat : 'path-b1-tun';
    log(`[worker] Starting Inner Hop tailscaled (${strategy})...`);
    const startRes = await mux.ctrl('CTRL_INNER_START', {
      strategy,
      controlUrl: (lastBootCfg.innerControlUrl || lastBootCfg.controlUrl) || undefined,
      authKey: lastBootCfg.innerAuthKey || undefined,
      hostname: lastBootCfg.innerHostname?.trim() || 'tailbox-drive',
      stateB64: lastBootCfg.innerStateB64 || undefined,
      caCertPem: lastBootCfg.caCertPem || undefined,
    });
    if (!startRes?.ok) {
      throw new Error(`Inner tailscaled start failed: ${startRes?.error || 'unknown error'}`);
    }
    innerStarted = true;
    if (startRes.data) {
      post({ type: 'INNER_STATUS', status: startRes.data });
    }
    post({ type: 'BOOT_READY' });
    startStatusPolling();
  } catch (err) {
    log(`[worker] Inner start error: ${err instanceof Error ? err.message : String(err)}`);
    post({ type: 'FATAL', message: err instanceof Error ? err.message : String(err) });
  } finally {
    innerStarting = false;
  }
}

async function ensureGuestAndStartInner(overrideStrategy?: string): Promise<void> {
  if (!lastBootCfg || !netStack || guestBooting || innerStarting) return;
  if (vm && mux) {
    await startInnerTailscaled(overrideStrategy);
    return;
  }

  guestBooting = true;
  guestAbort = new AbortController();
  const signal = guestAbort.signal;

  try {
    const { createKernel } = await import('unkernel/web');
    const requestedMem = lastBootCfg.memoryMiB ?? 512;
    log(`[worker] Booting unkernel Linux guest from ${lastBootCfg.rootfsUrl} (${requestedMem} MiB)...`);
    postBootStage('guest-download', 'Downloading Linux guest kernel...', 0);

    vm = await createKernel({
      distro: lastBootCfg.rootfsUrl,
      memoryMiB: requestedMem,
      net: netStack,
      signal,
      log: (m: string) => log(`[kernel] ${m}`),
      onProgress: (p: any) => {
        post({ type: 'BOOT_PROGRESS', progress: p });
        if (!p || typeof p !== 'object') return;
        switch (p.stage) {
          case 'download': {
            const loaded = Number(p.loaded) || 0;
            const total = Number(p.total) || 0;
            const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null;
            const mbLoaded = (loaded / 1048576).toFixed(1);
            const mbTotal = total > 0 ? ` / ${(total / 1048576).toFixed(1)} MB` : ' MB';
            postBootStage('guest-download', `Downloading Linux kernel (${mbLoaded}${mbTotal})`, pct);
            break;
          }
          case 'compile':
            postBootStage('guest-compile', 'Compiling WebAssembly kernel...', null);
            break;
          case 'compiled':
            postBootStage('guest-memory', 'Allocating guest memory...', null);
            break;
          case 'memory':
            postBootStage('guest-instantiate', `Allocated ${p.mib ?? requestedMem} MiB · Starting kernel...`, null);
            break;
          case 'instantiate':
            postBootStage('guest-instantiate', 'Instantiating Linux Wasm kernel...', null);
            break;
          case 'start':
            postBootStage('guest-boot', 'Booting Alpine Linux guest...', null);
            break;
        }
      },
    });

    if (signal.aborted) return;
    postBootStage('guest-vsock', 'Starting Taildrive daemon inside guest...', null);

    // Connect to taildrive-vsockd over AF_VSOCK:5000 (fallback vm.connect(5000))
    let conn: any = null;
    let transportLabel = '';
    for (let i = 0; i < 40; i++) {
      if (signal.aborted || !vm) return;
      try {
        conn = await vm.vsock.connect(5000, { timeout: 1500 });
        transportLabel = 'AF_VSOCK:5000';
        break;
      } catch {
        try {
          conn = await vm.connect(5000);
          transportLabel = 'loopback:5000';
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 400));
        }
      }
    }
    if (signal.aborted || !vm) return;
    if (!conn) {
      throw new Error('Unable to connect to guest taildrive-vsockd on port 5000');
    }
    log(`[worker] Connected to taildrive-vsockd via ${transportLabel}`);
    mux = new HostVsockMux(conn, (ev) => {
      if (ev?.op === 'CTRL_INNER_STATUS' && ev.data) {
        post({ type: 'INNER_STATUS', status: ev.data });
      }
    });

    const probe = await mux.ctrl('CTRL_PROBE');
    post({ type: 'KERNEL_PROBE', probe: probe?.data, transport: transportLabel });

    const st = tsClient?.status?.();
    if (st?.state === 'running' && st?.exitNode?.usable) {
      guestBooting = false;
      postBootStage('inner-start', 'Starting inner Tailscale tunnel...', null);
      await startInnerTailscaled(overrideStrategy);
    } else {
      log('[worker] Guest ready. Waiting for usable Exit Node to bring up Inner Quad100.');
      post({ type: 'OUTER_WAITING_EXIT' });
    }
  } catch (err) {
    if (!signal.aborted) {
      const message = err instanceof Error ? err.message : String(err);
      log(`[worker] Guest boot error: ${message}`);
      post({ type: 'FATAL', message });
    }
  } finally {
    guestBooting = false;
    guestAbort = null;
  }
}

async function boot(cfg: WorkerBootConfig): Promise<void> {
  await shutdown();
  lastBootCfg = { ...cfg };
  innerStarted = false;
  innerStarting = false;

  postBootStage('outer-loading', 'Connecting to Tailscale...');
  log('[worker] Loading unkernel/web Tailscale runtime...');
  const uk = await import('unkernel/web');
  const { NetStack, loadTailscale } = uk;

  const exitLabel = cfg.exitNode?.trim() || '';
  log(
    exitLabel
      ? `[worker] Initializing zero-Wisp Outer Hop TailscaleClient (exitNode=${exitLabel})...`
      : '[worker] Initializing zero-Wisp Outer Hop TailscaleClient (sign in first, then choose Exit Node)...',
  );
  const tsMod = await loadTailscale();
  const outerHostname = cfg.outerHostname?.trim() || 'tailbox';
  const isPlainHttpControl = Boolean(cfg.controlUrl && /^http:\/\//i.test(cfg.controlUrl));

  tsClient = new tsMod.TailscaleClient({
    controlURL: cfg.controlUrl || undefined,
    controlPublicKey: cfg.controlPublicKey || undefined,
    authKey: cfg.outerAuthKey || undefined,
    hostname: outerHostname,
    state: cfg.outerState as any,
    ephemeral: Boolean(cfg.outerAuthKey && !cfg.outerState),
    exitNode: exitLabel || undefined,
    acceptRoutes: isPlainHttpControl,
    derpURL: isPlainHttpControl
      ? () => `${cfg.controlUrl!.replace(/^http:/i, 'ws:').replace(/\/+$/, '')}/derp`
      : undefined,
    onState: (state: unknown) => {
      post({ type: 'OUTER_STATE', state });
    },
    onAuthURL: (url: string) => {
      log(`[outer] Auth URL ready: ${url}`);
      postBootStage('outer-auth', 'Waiting for Tailscale sign-in...');
      post({ type: 'OUTER_AUTH_URL', url });
    },
    onStatus: (status: any) => {
      if (status?.error) {
        log(`[outer] status error: ${status.error}`);
      }
      post({ type: 'OUTER_STATUS', status });

      if (!guestBooting && !vm) {
        if (status?.state === 'starting') {
          postBootStage('outer-connecting', 'Connecting to Tailscale control plane...');
        } else if (status?.state === 'connecting') {
          postBootStage('outer-derp', 'Connecting to Tailscale relay...');
        } else if (status?.state === 'needs-machine-auth') {
          postBootStage('outer-machine-auth', 'Waiting for admin approval in Tailscale...');
        } else if (status?.state === 'running' && !status?.exitNode?.usable) {
          postBootStage('outer-select-exit', 'Choose an online home device');
          post({ type: 'OUTER_WAITING_EXIT' });
        }
      }

      if (
        status?.state === 'running' &&
        status?.exitNode?.usable &&
        Boolean(lastBootCfg?.exitNode?.trim()) &&
        !innerStarted &&
        !innerStarting &&
        !guestBooting
      ) {
        void ensureGuestAndStartInner();
      }
    },
    log: (m: string) => log(`[outer] ${m}`),
  });
  tsClient.start();

  // Strictly zero-Wisp backend: non-tailnet traffic goes through Tailscale Exit Node only.
  const noopBackend = {
    connect() {
      throw new Error('Direct/Wisp backend disabled; configure Tailscale Exit Node.');
    },
    lookup() {
      throw new Error('Direct/Wisp DNS disabled; configure Tailscale Exit Node.');
    },
  };

  netStack = new NetStack({
    backend: noopBackend as any,
    tunnel: tsClient,
    log: (m: string) => log(`[net] ${m}`),
  });
}

async function shutdown(): Promise<void> {
  guestAbort?.abort();
  guestAbort = null;
  guestBooting = false;
  netStack = null;
  if (statusTimer) {
    clearInterval(statusTimer);
    statusTimer = null;
  }
  innerStarted = false;
  innerStarting = false;
  for (const [, cancel] of activeUploads) cancel();
  activeUploads.clear();
  for (const [, cancel] of activeSwStreams) cancel();
  activeSwStreams.clear();
  for (const [, cancel] of activeRpcs) cancel();
  activeRpcs.clear();
  mux?.close();
  mux = null;
  if (vm) {
    try {
      await vm.stop({ code: 0, reason: 'shutdown' });
    } catch {
      // ignore
    }
    vm = null;
  }
  if (tsClient) {
    try {
      tsClient.close?.();
    } catch {
      // ignore
    }
    tsClient = null;
  }
}

async function handleBufferedRequest(msg: {
  reqId: string;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: ArrayBuffer | null;
  reportProgress?: boolean;
}): Promise<void> {
  if (!mux) {
    post({ type: 'RPC_ERROR', reqId: msg.reqId, status: 503, message: 'Double-Hop tunnel not booted yet' });
    return;
  }
  const hasBody = Boolean(msg.body && msg.body.byteLength > 0);
  const chunks: Uint8Array[] = [];
  let respHead: RespHeadDTO | null = null;
  const startedAt = performance.now();
  let loadedBytes = 0;
  let totalBytes = 0;
  let lastProgressAt = 0;

  const stream = mux.openStream(
    { method: msg.method, path: msg.path, headers: msg.headers },
    {
      onHead: (h) => {
        respHead = h;
        totalBytes = Number.parseInt(h.headers?.['content-length'] || '0', 10) || 0;
        if (msg.reportProgress) {
          post({
            type: 'RPC_PROGRESS',
            reqId: msg.reqId,
            loadedBytes: 0,
            totalBytes,
            bytesPerSec: 0,
          });
        }
      },
      onChunk: (c) => {
        chunks.push(c);
        loadedBytes += c.byteLength;
        if (msg.reportProgress) {
          const now = performance.now();
          if (now - lastProgressAt >= 100 || (totalBytes > 0 && loadedBytes >= totalBytes)) {
            lastProgressAt = now;
            const elapsed = Math.max((now - startedAt) / 1000, 0.001);
            post({
              type: 'RPC_PROGRESS',
              reqId: msg.reqId,
              loadedBytes,
              totalBytes,
              bytesPerSec: loadedBytes / elapsed,
            });
          }
        }
      },
      onEnd: () => {
        activeRpcs.delete(msg.reqId);
        let total = 0;
        for (const c of chunks) total += c.byteLength;
        const merged = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) {
          merged.set(c, off);
          off += c.byteLength;
        }
        post(
          {
            type: 'RPC_RESULT',
            reqId: msg.reqId,
            status: respHead?.status ?? 200,
            statusText: respHead?.statusText ?? '',
            headers: respHead?.headers ?? {},
            body: merged.buffer,
          },
          [merged.buffer],
        );
      },
      onError: (err) => {
        activeRpcs.delete(msg.reqId);
        post({ type: 'RPC_ERROR', reqId: msg.reqId, status: 502, message: `${err.code}: ${err.message}` });
      },
    },
    hasBody,
  );
  activeRpcs.set(msg.reqId, stream.cancel);

  if (hasBody && msg.body) {
    try {
      await stream.writeChunk(new Uint8Array(msg.body), true);
    } catch (e) {
      activeRpcs.delete(msg.reqId);
      stream.cancel();
      post({ type: 'RPC_ERROR', reqId: msg.reqId, status: 502, message: String(e) });
    }
  }
}

function handleSwStream(msg: {
  streamKey: string;
  method: string;
  path: string;
  headers?: Record<string, string>;
}): void {
  if (!mux) {
    post({ type: 'SW_STREAM_ERROR', streamKey: msg.streamKey, status: 503, message: 'Tunnel offline' });
    return;
  }
  const st = mux.openStream(
    { method: msg.method, path: msg.path, headers: msg.headers },
    {
      onHead: (head) => {
        post({
          type: 'SW_STREAM_HEAD',
          streamKey: msg.streamKey,
          status: head.status,
          statusText: head.statusText,
          headers: head.headers ?? {},
        });
      },
      onChunk: (chunk) => {
        const copy = chunk.slice();
        post({ type: 'SW_STREAM_CHUNK', streamKey: msg.streamKey, chunk: copy.buffer }, [copy.buffer]);
      },
      onEnd: () => {
        activeSwStreams.delete(msg.streamKey);
        post({ type: 'SW_STREAM_END', streamKey: msg.streamKey });
      },
      onError: (err) => {
        activeSwStreams.delete(msg.streamKey);
        post({
          type: 'SW_STREAM_ERROR',
          streamKey: msg.streamKey,
          status: 502,
          message: `${err.code}: ${err.message}`,
        });
      },
    },
    false,
  );
  activeSwStreams.set(msg.streamKey, st.cancel);
}

async function handleUploadStart(msg: {
  reqId: string;
  path: string;
  headers: Record<string, string>;
  totalBytes: number;
  port: MessagePort;
}): Promise<void> {
  if (!mux) {
    msg.port.postMessage({ type: 'ERROR', status: 503, message: 'Tunnel offline' });
    return;
  }
  let respHead: RespHeadDTO | null = null;
  let bytesSent = 0;
  const startedAt = performance.now();
  log(`[upload] PUT start ${msg.path} (${msg.totalBytes} B)`);

  const stream = mux.openStream(
    { method: 'PUT', path: msg.path, headers: msg.headers },
    {
      onHead: (h) => {
        respHead = h;
      },
      onChunk: () => undefined,
      onEnd: () => {
        activeUploads.delete(msg.reqId);
        const status = respHead?.status ?? 201;
        log(`[upload] PUT done ${msg.path}: sent=${bytesSent}/${msg.totalBytes} status=${status}`);
        msg.port.postMessage({
          type: 'DONE',
          status,
          etag: respHead?.headers?.['etag'] ?? '',
        });
        msg.port.close();
      },
      onError: (err) => {
        activeUploads.delete(msg.reqId);
        log(`[upload] PUT error ${msg.path} (sent=${bytesSent}/${msg.totalBytes}): ${err.code}: ${err.message}`);
        msg.port.postMessage({ type: 'ERROR', status: 502, message: `${err.code}: ${err.message}` });
        msg.port.close();
      },
    },
    true,
  );
  activeUploads.set(msg.reqId, stream.cancel);

  let uploadWriteChain: Promise<void> = Promise.resolve();
  let uploadFailed = false;

  msg.port.onmessage = (ev) => {
    const m = ev.data;
    if (!m) return;
    if (m.type === 'CHUNK') {
      if (uploadFailed) return;
      const chunk = new Uint8Array(m.chunk);
      const isEnd = Boolean(m.end);
      uploadWriteChain = uploadWriteChain.then(async () => {
        if (uploadFailed) return;
        try {
          await stream.writeChunk(chunk, isEnd);
          bytesSent += chunk.byteLength;
          const elapsed = Math.max((performance.now() - startedAt) / 1000, 0.001);
          msg.port.postMessage({
            type: 'PROGRESS',
            bytesSent,
            totalBytes: msg.totalBytes,
            bytesPerSec: bytesSent / elapsed,
          });
        } catch (e) {
          uploadFailed = true;
          activeUploads.delete(msg.reqId);
          stream.cancel();
          const errMsg = e instanceof Error ? e.message : String(e);
          log(`[upload] PUT write error ${msg.path} (sent=${bytesSent}/${msg.totalBytes}): ${errMsg}`);
          msg.port.postMessage({ type: 'ERROR', status: 502, message: errMsg });
          msg.port.close();
        }
      });
    } else if (m.type === 'CANCEL') {
      uploadFailed = true;
      activeUploads.delete(msg.reqId);
      stream.cancel();
      msg.port.close();
    }
  };
}

self.addEventListener('message', async (ev: MessageEvent) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  try {
    switch (msg.type) {
      case 'BOOT':
        await boot(msg.config);
        break;
      case 'PING':
        post({ type: 'PONG', pingId: msg.pingId });
        break;
      case 'SET_EXIT_NODE': {
        const nextExit = String(msg.exitNode || '').trim();
        if (lastBootCfg) lastBootCfg.exitNode = nextExit;
        if (tsClient && nextExit) {
          log(`[outer] Switching Exit Node to: ${nextExit}`);
          tsClient.setExitNode(nextExit);
          if (innerStarted) {
            innerStarted = false;
          }
          // If already usable, boot guest (if needed) and start inner right away
          const st = tsClient.status?.();
          if (!innerStarting && !guestBooting && st?.state === 'running' && st?.exitNode?.usable) {
            await ensureGuestAndStartInner();
          }
        }
        break;
      }
      case 'INNER_LOGIN_RETRY':
        innerStarted = false;
        if (lastBootCfg) {
          if (msg.authKey !== undefined) lastBootCfg.innerAuthKey = msg.authKey || undefined;
          if (msg.strategy) lastBootCfg.strategy = msg.strategy;
        }
        await ensureGuestAndStartInner(msg.strategy);
        break;
      case 'RPC_REQUEST':
        await handleBufferedRequest(msg);
        break;
      case 'RPC_CANCEL': {
        const cancel = activeRpcs.get(msg.reqId);
        if (cancel) {
          activeRpcs.delete(msg.reqId);
          cancel();
        }
        break;
      }
      case 'UPLOAD_START':
        await handleUploadStart(msg);
        break;
      case 'SW_STREAM_OPEN':
        handleSwStream(msg);
        break;
      case 'SW_STREAM_CANCEL': {
        const cancel = activeSwStreams.get(msg.streamKey);
        if (cancel) {
          activeSwStreams.delete(msg.streamKey);
          cancel();
        }
        break;
      }
      case 'INNER_SWITCH_STRATEGY':
        if (mux) {
          if (lastBootCfg) lastBootCfg.strategy = msg.strategy;
          const res = await mux.ctrl('CTRL_INNER_START', {
            strategy: msg.strategy,
            controlUrl: (msg.innerControlUrl || msg.controlUrl || lastBootCfg?.innerControlUrl || lastBootCfg?.controlUrl) || undefined,
            authKey: msg.authKey || lastBootCfg?.innerAuthKey || undefined,
            hostname: msg.hostname || lastBootCfg?.innerHostname || undefined,
            stateB64: msg.stateB64 || lastBootCfg?.innerStateB64 || undefined,
            caCertPem: msg.caCertPem || lastBootCfg?.caCertPem || undefined,
          });
          post({ type: 'INNER_STATUS', status: res?.data, error: res?.ok ? undefined : res?.error });
        }
        break;
      case 'LOGOUT_WIPE':
        if (mux) {
          try {
            await mux.ctrl('CTRL_INNER_LOGOUT', {}, 8000);
          } catch {
            // best effort
          }
        }
        await shutdown();
        post({ type: 'LOGOUT_DONE' });
        break;
      case 'SHUTDOWN':
        await shutdown();
        break;
    }
  } catch (err) {
    post({ type: 'FATAL', message: err instanceof Error ? err.message : String(err) });
  }
});
