export const FRAME_HEADER_SIZE = 10;
export const MAX_CHUNK_SIZE = 64 * 1024;
export const DEFAULT_WINDOW = 512 * 1024;
export const MAX_FRAME_PAYLOAD = 4 * 1024 * 1024;

export const CONTROL_STREAM_ID = 0;

export const FrameType = {
  ReqHead: 0x01,
  ReqBody: 0x02,
  RespHead: 0x03,
  RespBody: 0x04,
  WindowUpdate: 0x05,
  Cancel: 0x06,
  Error: 0x07,
  CtrlMsg: 0x10,
} as const;

export type FrameTypeValue = (typeof FrameType)[keyof typeof FrameType];

export const FrameFlags = {
  None: 0x00,
  EndStream: 0x01,
} as const;

export interface WireFrame {
  streamId: number;
  type: FrameTypeValue;
  flags: number;
  payload: Uint8Array;
}

export interface ReqHeadDTO {
  method: string;
  path: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface RespHeadDTO {
  status: number;
  statusText: string;
  headers?: Record<string, string>;
}

export interface ErrorPayloadDTO {
  code: string;
  message: string;
  retryable: boolean;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeFrame(
  streamId: number,
  type: FrameTypeValue,
  flags: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  if (payload.byteLength > MAX_FRAME_PAYLOAD) {
    throw new Error(`Frame payload exceeds max (${payload.byteLength} > ${MAX_FRAME_PAYLOAD})`);
  }
  const out = new Uint8Array(FRAME_HEADER_SIZE + payload.byteLength);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint32(0, streamId >>> 0, false);
  dv.setUint8(4, type);
  dv.setUint8(5, flags);
  dv.setUint32(6, payload.byteLength >>> 0, false);
  if (payload.byteLength > 0) {
    out.set(payload, FRAME_HEADER_SIZE);
  }
  return out;
}

export function encodeJsonFrame(
  streamId: number,
  type: FrameTypeValue,
  flags: number,
  data: unknown,
): Uint8Array {
  return encodeFrame(streamId, type, flags, textEncoder.encode(JSON.stringify(data)));
}

export function decodeJsonPayload<T>(payload: Uint8Array): T {
  return JSON.parse(textDecoder.decode(payload)) as T;
}

export function encodeWindowUpdate(delta: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, delta >>> 0, false);
  return b;
}

export function decodeWindowUpdate(payload: Uint8Array): number {
  if (payload.byteLength !== 4) {
    throw new Error(`Invalid window update length: ${payload.byteLength}`);
  }
  return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, false);
}

/**
 * Stateful streaming frame deframer handling arbitrary chunk splits and coalesced frames.
 */
export class FrameDecoder {
  private chunks: Uint8Array[] = [];
  private totalBytes = 0;

  push(data: Uint8Array): WireFrame[] {
    if (data.byteLength > 0) {
      this.chunks.push(data);
      this.totalBytes += data.byteLength;
    }
    const frames: WireFrame[] = [];
    while (this.totalBytes >= FRAME_HEADER_SIZE) {
      const hdr = this.peekBytes(FRAME_HEADER_SIZE);
      const dv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
      const streamId = dv.getUint32(0, false);
      const type = dv.getUint8(4) as FrameTypeValue;
      const flags = dv.getUint8(5);
      const length = dv.getUint32(6, false);
      if (length > MAX_FRAME_PAYLOAD) {
        throw new Error(`Incoming frame payload exceeds max: ${length}`);
      }
      if (this.totalBytes < FRAME_HEADER_SIZE + length) {
        break;
      }
      this.consumeBytes(FRAME_HEADER_SIZE);
      const payload = length > 0 ? this.consumeBytes(length) : new Uint8Array(0);
      frames.push({ streamId, type, flags, payload });
    }
    return frames;
  }

  private peekBytes(n: number): Uint8Array {
    if (this.chunks[0].byteLength >= n) {
      return this.chunks[0].subarray(0, n);
    }
    const out = new Uint8Array(n);
    let copied = 0;
    for (const c of this.chunks) {
      const take = Math.min(c.byteLength, n - copied);
      out.set(c.subarray(0, take), copied);
      copied += take;
      if (copied === n) break;
    }
    return out;
  }

  private consumeBytes(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let copied = 0;
    while (copied < n) {
      const head = this.chunks[0];
      const take = Math.min(head.byteLength, n - copied);
      out.set(head.subarray(0, take), copied);
      copied += take;
      if (take === head.byteLength) {
        this.chunks.shift();
      } else {
        this.chunks[0] = head.subarray(take);
      }
      this.totalBytes -= take;
    }
    return out;
  }
}

export class CreditWindow {
  private credits: number;
  private closed = false;
  private waiters: Array<() => void> = [];

  constructor(initial = DEFAULT_WINDOW) {
    this.credits = initial;
  }

  add(delta: number): void {
    if (delta <= 0) return;
    this.credits += delta;
    const toWake = this.waiters.splice(0);
    for (const w of toWake) w();
  }

  close(): void {
    this.closed = true;
    const toWake = this.waiters.splice(0);
    for (const w of toWake) w();
  }

  async acquireUpTo(want: number): Promise<number> {
    while (this.credits <= 0 && !this.closed) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    if (this.closed) return 0;
    const take = Math.min(want, this.credits);
    this.credits -= take;
    return take;
  }

  get available(): number {
    return this.credits;
  }
}
