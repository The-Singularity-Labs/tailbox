import { describe, expect, it } from 'vitest';
import {
  CreditWindow,
  FrameDecoder,
  FrameFlags,
  FrameType,
  decodeJsonPayload,
  decodeWindowUpdate,
  encodeFrame,
  encodeJsonFrame,
  encodeWindowUpdate,
} from './frames.ts';

describe('vsock binary frame codec', () => {
  it('round-trips single and coalesced frames across arbitrary splits', () => {
    const f1 = encodeJsonFrame(0, FrameType.CtrlMsg, FrameFlags.None, { op: 'CTRL_PING', id: '1' });
    const f2 = encodeFrame(3, FrameType.RespBody, FrameFlags.EndStream, new Uint8Array([10, 20, 30, 40, 50]));
    const f3 = encodeFrame(5, FrameType.WindowUpdate, FrameFlags.None, encodeWindowUpdate(65536));

    const combined = new Uint8Array(f1.length + f2.length + f3.length);
    combined.set(f1, 0);
    combined.set(f2, f1.length);
    combined.set(f3, f1.length + f2.length);

    const dec = new FrameDecoder();
    const out = [];
    // Feed 3 bytes at a time to stress header & payload fragmentation
    for (let i = 0; i < combined.length; i += 3) {
      out.push(...dec.push(combined.subarray(i, Math.min(i + 3, combined.length))));
    }

    expect(out).toHaveLength(3);
    expect(out[0].streamId).toBe(0);
    expect(decodeJsonPayload<{ op: string }>(out[0].payload)).toEqual({ op: 'CTRL_PING', id: '1' });
    expect(out[1].streamId).toBe(3);
    expect(out[1].flags).toBe(FrameFlags.EndStream);
    expect(Array.from(out[1].payload)).toEqual([10, 20, 30, 40, 50]);
    expect(out[2].streamId).toBe(5);
    expect(decodeWindowUpdate(out[2].payload)).toBe(65536);
  });

  it('blocks credit window acquisitions until replenished', async () => {
    const win = new CreditWindow(1024);
    expect(await win.acquireUpTo(2048)).toBe(1024);
    expect(win.available).toBe(0);

    let granted = 0;
    const pending = win.acquireUpTo(512).then((n) => {
      granted = n;
    });
    await Promise.resolve();
    expect(granted).toBe(0);

    win.add(4096);
    await pending;
    expect(granted).toBe(512);
    expect(win.available).toBe(3584);
  });
});
