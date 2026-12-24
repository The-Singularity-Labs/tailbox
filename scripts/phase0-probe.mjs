#!/usr/bin/env node
import { createKernel } from 'unkernel/node';
import path from 'node:path';
import fs from 'node:fs';

const rootDir = path.resolve(import.meta.dirname, '..');
const imgPath = path.join(rootDir, 'public/images/taildrive-rootfs.erofs');

if (!fs.existsSync(imgPath)) {
  console.error(`Missing rootfs image at ${imgPath}. Run ./guest/build-rootfs.sh first.`);
  process.exit(1);
}

const FRAME_HEADER_SIZE = 10;
const CTRL_STREAM = 0;
const FRAME_CTRL_MSG = 0x10;

function encodeFrame(streamId, type, flags, payload) {
  const buf = Buffer.alloc(FRAME_HEADER_SIZE + payload.length);
  buf.writeUInt32BE(streamId, 0);
  buf.writeUInt8(type, 4);
  buf.writeUInt8(flags, 5);
  buf.writeUInt32BE(payload.length, 6);
  if (payload.length) payload.copy(buf, FRAME_HEADER_SIZE);
  return buf;
}

async function sendCtrl(vsockConn, op, params = {}) {
  const id = `${op}-${Date.now()}`;
  const req = Buffer.from(JSON.stringify({ id, op, params }), 'utf8');
  const writer = vsockConn.writable.getWriter();
  await writer.write(encodeFrame(CTRL_STREAM, FRAME_CTRL_MSG, 0, req));
  writer.releaseLock();

  const reader = vsockConn.readable.getReader();
  let acc = Buffer.alloc(0);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error('vsock stream closed before control reply');
      acc = Buffer.concat([acc, Buffer.from(value)]);
      while (acc.length >= FRAME_HEADER_SIZE) {
        const len = acc.readUInt32BE(6);
        if (acc.length < FRAME_HEADER_SIZE + len) break;
        const streamId = acc.readUInt32BE(0);
        const ftype = acc.readUInt8(4);
        const body = acc.subarray(FRAME_HEADER_SIZE, FRAME_HEADER_SIZE + len);
        acc = acc.subarray(FRAME_HEADER_SIZE + len);
        if (streamId === CTRL_STREAM && ftype === FRAME_CTRL_MSG) {
          const parsed = JSON.parse(body.toString('utf8'));
          if (parsed.id === id) return parsed;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

console.log(`[phase0-probe] Booting unkernel with ${imgPath}...`);
const vm = await createKernel({
  distro: imgPath,
  memoryMiB: 512,
  log: (msg) => {
    if (process.env.VERBOSE) console.error(msg);
  },
});

const consoleChunks = [];
vm.onOutput((b) => consoleChunks.push(Buffer.from(b)));

try {
  // Wait for taildrive-vsockd to come up on AF_VSOCK port 5000 (fallback TCP 127.0.0.1:5000)
  let conn = null;
  let transport = '';
  for (let i = 0; i < 40; i++) {
    try {
      conn = await vm.vsock.connect(5000, { timeout: 1500 });
      transport = 'AF_VSOCK:5000';
      break;
    } catch {
      try {
        conn = await vm.connect(5000);
        transport = 'vm.connect(127.0.0.1:5000)';
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }

  if (!conn) {
    console.error('[phase0-probe] Guest console output:\n' + Buffer.concat(consoleChunks).toString('utf8'));
    throw new Error('Could not connect to taildrive-vsockd on AF_VSOCK:5000 or loopback:5000');
  }

  console.log(`[phase0-probe] Connected to taildrive-vsockd via ${transport}`);
  const ping = await sendCtrl(conn, 'CTRL_PING');
  console.log('[phase0-probe] CTRL_PING:', JSON.stringify(ping));

  const probe = await sendCtrl(conn, 'CTRL_PROBE');
  console.log('[phase0-probe] CTRL_PROBE:', JSON.stringify(probe, null, 2));

  if (!probe.ok) {
    throw new Error('CTRL_PROBE returned ok=false');
  }
} finally {
  await vm.stop({ code: 0, reason: 'probe complete' });
}
