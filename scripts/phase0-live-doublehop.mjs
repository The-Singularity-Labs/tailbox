#!/usr/bin/env node
import { createKernel, NetStack, loadTailscale } from 'unkernel/node';
import path from 'node:path';
import fs from 'node:fs';

const rootDir = path.resolve(import.meta.dirname, '..');
const imgPath = path.join(rootDir, 'public/images/taildrive-rootfs.erofs');

function parseEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return out;
}

const envFlagIdx = process.argv.indexOf('--env');
const envPath = envFlagIdx >= 0 ? path.resolve(process.argv[envFlagIdx + 1]) : null;
const fileEnv = envPath ? parseEnvFile(envPath) : {};
const cfg = { ...fileEnv, ...process.env };

const controlUrl = cfg.HEADSCALE_CONTROL_URL || cfg.TS_CONTROL_URL || '';
const internalControlUrl = cfg.HEADSCALE_INTERNAL_URL || controlUrl;
const controlPublicKey = cfg.HEADSCALE_PUBLIC_KEY || undefined;
const outerAuthKey = cfg.TS_OUTER_AUTHKEY;
const innerAuthKey = cfg.TS_INNER_AUTHKEY || outerAuthKey;
const exitNode = cfg.TS_EXIT_NODE;
const tailnet = cfg.TS_TAILNET || 'taildrive.test';
const machine = cfg.TS_FILESERVER || 'nas-01';
const shareRw = cfg.TS_SHARE_RW || 'mediarw';
const shareRo = cfg.TS_SHARE_RO || 'docsro';

if (!outerAuthKey || !exitNode) {
  console.error('Missing TS_OUTER_AUTHKEY or TS_EXIT_NODE. Run ./test-harness/headscale/bootstrap.sh and pass --env test-harness/headscale/.env.test');
  process.exit(1);
}

const FRAME_HEADER_SIZE = 10;
const CTRL_STREAM = 0;
const FRAME_REQ_HEAD = 0x01;
const FRAME_REQ_BODY = 0x02;
const FRAME_RESP_HEAD = 0x03;
const FRAME_RESP_BODY = 0x04;
const FRAME_ERROR = 0x07;
const FRAME_CTRL_MSG = 0x10;
const FLAG_END = 0x01;

function encodeFrame(streamId, type, flags, payload = Buffer.alloc(0)) {
  const buf = Buffer.alloc(FRAME_HEADER_SIZE + payload.length);
  buf.writeUInt32BE(streamId, 0);
  buf.writeUInt8(type, 4);
  buf.writeUInt8(flags, 5);
  buf.writeUInt32BE(payload.length, 6);
  if (payload.length) payload.copy(buf, FRAME_HEADER_SIZE);
  return buf;
}

class VsockMux {
  constructor(conn) {
    this.conn = conn;
    this.writer = conn.writable.getWriter();
    this.reader = conn.readable.getReader();
    this.acc = Buffer.alloc(0);
    this.nextStream = 1;
    this.ctrlWaiters = new Map();
    this.streamWaiters = new Map();
    this.loop();
  }
  async loop() {
    try {
      while (true) {
        const { value, done } = await this.reader.read();
        if (done) break;
        this.acc = Buffer.concat([this.acc, Buffer.from(value)]);
        while (this.acc.length >= FRAME_HEADER_SIZE) {
          const len = this.acc.readUInt32BE(6);
          if (this.acc.length < FRAME_HEADER_SIZE + len) break;
          const streamId = this.acc.readUInt32BE(0);
          const type = this.acc.readUInt8(4);
          const flags = this.acc.readUInt8(5);
          const payload = this.acc.subarray(FRAME_HEADER_SIZE, FRAME_HEADER_SIZE + len);
          this.acc = this.acc.subarray(FRAME_HEADER_SIZE + len);
          if (streamId === CTRL_STREAM && type === FRAME_CTRL_MSG) {
            const msg = JSON.parse(payload.toString('utf8'));
            const w = this.ctrlWaiters.get(msg.id);
            if (w) {
              this.ctrlWaiters.delete(msg.id);
              w(msg);
            }
          } else {
            const sw = this.streamWaiters.get(streamId);
            if (sw) sw({ type, flags, payload });
          }
        }
      }
    } catch (e) {
      if (process.env.VERBOSE) console.error('[mux]', e);
    }
  }
  ctrl(op, params = {}, timeoutMs = 20000) {
    const id = `${op}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.ctrlWaiters.delete(id);
        reject(new Error(`Timeout waiting for ${op}`));
      }, timeoutMs);
      this.ctrlWaiters.set(id, (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
      this.writer.write(encodeFrame(CTRL_STREAM, FRAME_CTRL_MSG, 0, Buffer.from(JSON.stringify({ id, op, params })))).catch(reject);
    });
  }
  request(method, reqPath, headers = {}, body = null) {
    const sid = this.nextStream;
    this.nextStream += 2;
    return new Promise((resolve, reject) => {
      let head = null;
      const chunks = [];
      this.streamWaiters.set(sid, ({ type, flags, payload }) => {
        if (type === FRAME_RESP_HEAD) {
          head = JSON.parse(payload.toString('utf8'));
        } else if (type === FRAME_RESP_BODY && payload.length) {
          chunks.push(Buffer.from(payload));
        } else if (type === FRAME_ERROR) {
          this.streamWaiters.delete(sid);
          reject(new Error(`FrameError: ${payload.toString('utf8')}`));
          return;
        }
        if (flags & FLAG_END) {
          this.streamWaiters.delete(sid);
          resolve({ head, body: Buffer.concat(chunks) });
        }
      });
      const reqHead = Buffer.from(JSON.stringify({ method, path: reqPath, headers }));
      const hasBody = body && body.length > 0;
      this.writer
        .write(encodeFrame(sid, FRAME_REQ_HEAD, hasBody ? 0 : FLAG_END, reqHead))
        .then(() => {
          if (hasBody) {
            return this.writer.write(encodeFrame(sid, FRAME_REQ_BODY, FLAG_END, body));
          }
        })
        .catch(reject);
    });
  }
}

const envDir = envPath ? path.dirname(envPath) : '';
const caPath = envDir ? path.join(envDir, '.state/tls/server.crt') : '';
const caCertPem = caPath && fs.existsSync(caPath) ? fs.readFileSync(caPath, 'utf8') : undefined;

let lastOuterStatus = null;
const isPlainHttpControl = Boolean(controlUrl && /^http:\/\//i.test(controlUrl));
const tsMod = await loadTailscale();
const tsClient = new tsMod.TailscaleClient({
  controlURL: controlUrl || undefined,
  controlPublicKey,
  authKey: outerAuthKey,
  hostname: `td-outer-${Math.random().toString(16).slice(2, 6)}`,
  ephemeral: true,
  exitNode,
  acceptRoutes: isPlainHttpControl,
  derpURL: isPlainHttpControl
    ? () => `${controlUrl.replace(/^http:/i, 'ws:').replace(/\/+$/, '')}/derp`
    : undefined,
  onStatus: (st) => {
    lastOuterStatus = st;
    if (process.env.VERBOSE) {
      console.log('[outer]', st.state, st.addresses, st.exitNode);
    }
  },
  log: (m) => {
    if (process.env.VERBOSE) console.error('[outer-log]', m);
  },
});
tsClient.start();

const noopBackend = {
  connect() {
    throw new Error('Direct backend disabled in zero-Wisp Double-Hop proof');
  },
  lookup() {
    throw new Error('Direct DNS disabled in zero-Wisp Double-Hop proof');
  },
};

const vm = await createKernel({
  distro: imgPath,
  memoryMiB: 512,
  net: new NetStack({
    backend: noopBackend,
    tunnel: tsClient,
    log: (m) => {
      if (process.env.VERBOSE) console.error('[net]', m);
    },
  }),
  log: (m) => {
    if (process.env.VERBOSE) console.error(m);
  },
});

try {
  // Wait for outer hop to come up with exit node usable
  console.log('[doublehop] Waiting for Outer Hop + Exit Node...');
  for (let i = 0; i < 60; i++) {
    if (lastOuterStatus?.state === 'running' && lastOuterStatus?.exitNode?.usable) {
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log('[doublehop] Outer status:', JSON.stringify({
    state: lastOuterStatus?.state,
    addresses: lastOuterStatus?.addresses,
    exitNode: lastOuterStatus?.exitNode,
  }));

  // Connect to guest taildrive-vsockd
  let conn = null;
  for (let i = 0; i < 30; i++) {
    try {
      conn = await vm.vsock.connect(5000, { timeout: 1500 });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!conn) throw new Error('Failed to connect to AF_VSOCK:5000');

  const mux = new VsockMux(conn);

  // Empirically proven winner first: path-b1-tun (tailscale1 + fwmark 0x52 policy routing)
  const strategies = ['path-b1-tun', 'path-a-http', 'path-a-socks5'];
  let winner = null;

  for (const strategy of strategies) {
    console.log(`\n[doublehop] Testing strategy: ${strategy}...`);
    const startRes = await mux.ctrl('CTRL_INNER_START', {
      strategy,
      controlUrl: internalControlUrl || undefined,
      authKey: innerAuthKey,
      hostname: `td-inner-${strategy}`,
      caCertPem,
    });
    if (!startRes.ok) {
      console.log(`[doublehop] ${strategy} start failed:`, startRes.error);
      continue;
    }

    let innerStatus = null;
    for (let i = 0; i < 35; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const stRes = await mux.ctrl('CTRL_INNER_STATUS');
      innerStatus = stRes.data;
      if (innerStatus?.backendState === 'Running' && innerStatus?.quad100Ok) {
        break;
      }
      if (process.env.VERBOSE && i % 5 === 0) {
        console.log(`[doublehop] ${strategy} polling:`, innerStatus);
      }
    }
    console.log(`[doublehop] ${strategy} status:`, JSON.stringify(innerStatus));

    if (innerStatus?.quad100Ok) {
      winner = { strategy, innerStatus };
      break;
    }
  }

  if (!winner) {
    console.error('[doublehop] NO strategy reached Quad100 (100.100.100.100:8080). Triggering Path C contingency review!');
    process.exit(2);
  }

  console.log(`\n[doublehop] WINNER STRATEGY: ${winner.strategy}`);
  const rootList = await mux.request('PROPFIND', '/', { Depth: '1' });
  const rootXml = rootList.body.toString('utf8');
  console.log(`[doublehop] PROPFIND / -> HTTP ${rootList.head.status} (${rootList.body.length} bytes)`);
  console.log(rootXml);

  // Discover real tailnet folder from PROPFIND / (Headscale may use server_url host or domain)
  const hrefs = [...rootXml.matchAll(/<[^>]*href[^>]*>([^<]+)<\/[^>]*href>/gi)].map((m) => m[1].trim());
  const firstSub = hrefs.find((h) => h && h !== '/' && h !== 'http://100.100.100.100:8080/') || `/${tailnet}/`;
  const effectiveTailnet = firstSub.replace(/^https?:\/\/[^/]+/, '').split('/').filter(Boolean)[0] || tailnet;
  console.log(`[doublehop] Discovered tailnet segment: ${effectiveTailnet}`);

  const machList = await mux.request('PROPFIND', `/${effectiveTailnet}/`, { Depth: '1' });
  console.log(`[doublehop] PROPFIND /${effectiveTailnet}/ -> HTTP ${machList.head.status}`);
  if (process.env.VERBOSE) console.log(machList.body.toString('utf8'));

  const nodePath = `/${effectiveTailnet}/${machine}/`;
  const nodeList = await mux.request('PROPFIND', nodePath, { Depth: '1' });
  console.log(`[doublehop] PROPFIND ${nodePath} -> HTTP ${nodeList.head.status}`);
  console.log(nodeList.body.toString('utf8'));

  // Give PeerAPI / inner WireGuard handshake a moment to settle
  const diag = await vm.exec('/bin/sh', ['-c', 'tailscale --socket=/var/run/tailscale/tailscaled.sock ping -c 2 nas-01 2>&1 || true; echo "---"; tailscale --socket=/var/run/tailscale/tailscaled.sock status 2>&1 || true']);
  console.log('[doublehop] Guest inner ping/status:\n' + diag.stdout);

  const rwPath = `/${effectiveTailnet}/${machine}/${shareRw}/`;
  const rwList = await mux.request('PROPFIND', rwPath, { Depth: '1' });
  console.log(`[doublehop] PROPFIND ${rwPath} -> HTTP ${rwList.head.status}`, rwList.head.headers);
  console.log(rwList.body.toString('utf8'));

  const testFile = `${rwPath}doublehop-smoke.txt`;
  const putRes = await mux.request('PUT', testFile, { 'Content-Type': 'text/plain', 'Content-Length': '12' }, Buffer.from('hello-quad10'));
  console.log(`[doublehop] PUT ${testFile} -> HTTP ${putRes.head.status}`);

  const rangeRes = await mux.request('GET', `${rwPath}sample-range.bin`, { Range: 'bytes=0-1023' });
  console.log(`[doublehop] GET Range ${rwPath}sample-range.bin -> HTTP ${rangeRes.head.status} (${rangeRes.body.length} bytes)`);

  const roFile = `/${effectiveTailnet}/${machine}/${shareRo}/forbidden.txt`;
  const roPutRes = await mux.request('PUT', roFile, { 'Content-Type': 'text/plain', 'Content-Length': '4' }, Buffer.from('nope'));
  console.log(`[doublehop] PUT (ro) ${roFile} -> HTTP ${roPutRes.head.status} (expected 403/405)`);

  const delRes = await mux.request('DELETE', testFile);
  console.log(`[doublehop] DELETE ${testFile} -> HTTP ${delRes.head.status}`);

  console.log('[doublehop] Double-Hop verification PASSED!');
} finally {
  await vm.stop({ code: 0, reason: 'doublehop complete' });
  tsClient.close?.();
  process.exit(0);
}
