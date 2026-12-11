import { describe, it, expect, vi } from 'vitest';
import { armResolveWatchdog } from '../resolveWatchdog.js';

/**
 * The watchdog exists because a gateway that accepts DNS queries but cannot
 * forward them leaves `ping` silent for ~10s, which reads as a hang. What is
 * tested here is mostly when it must STAY QUIET — a notice blaming DNS for a
 * host that resolved fine is worse than no notice at all.
 */

const isIpLiteral = (h) => /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':');
const neverCallsBack = () => {};
const resolvesNow    = (h, cb) => cb(null, '192.0.2.1');
const failsNow       = (h, cb) => cb(new Error('ENOTFOUND'));

function arm(over = {}) {
  const onStall = vi.fn();
  const disarm = armResolveWatchdog({
    host: 'example.com', isIpLiteral, onStall,
    lookup: neverCallsBack, delayMs: 20, ...over,
  });
  return { onStall, disarm };
}
const tick = (ms = 45) => new Promise(r => setTimeout(r, ms));

describe('armResolveWatchdog', () => {
  it('reports a stall when resolution neither succeeds nor fails in time', async () => {
    const { onStall } = arm();
    await tick();
    expect(onStall).toHaveBeenCalledTimes(1);
    expect(onStall.mock.calls[0][0]).toMatch(/still resolving example\.com/i);
    expect(onStall.mock.calls[0][0]).toMatch(/DNS server may not be responding/i);
  });

  it('stays quiet for an IP literal, which needs no resolution', async () => {
    // Regression: an unreachable IP produces no output until its first "Request
    // timed out" seconds later. Blaming DNS there would be plainly wrong.
    for (const host of ['192.0.2.1', '2606:4700:4700::1111']) {
      const { onStall } = arm({ host });
      await tick();
      expect(onStall, host).not.toHaveBeenCalled();
    }
  });

  it('stays quiet when the name resolves promptly', async () => {
    // The same silence happens for a name that resolves instantly but is simply
    // unreachable. Resolution is observed directly so the two are distinguished.
    const { onStall } = arm({ lookup: resolvesNow });
    await tick();
    expect(onStall).not.toHaveBeenCalled();
  });

  it('stays quiet when the lookup fails fast — a failure is not a stall', async () => {
    // ping does its own resolution and may still succeed via NetBIOS or LLMNR.
    const { onStall } = arm({ lookup: failsNow });
    await tick();
    expect(onStall).not.toHaveBeenCalled();
  });

  it('stays quiet once disarmed, and disarming twice is safe', async () => {
    const { onStall, disarm } = arm();
    disarm(); disarm();
    await tick();
    expect(onStall).not.toHaveBeenCalled();
  });

  it('reports at most once', async () => {
    const { onStall } = arm();
    await tick(90);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  it('survives a lookup that throws synchronously', async () => {
    const { onStall } = arm({ lookup: () => { throw new Error('boom'); } });
    await tick();
    expect(onStall).not.toHaveBeenCalled();
  });

  it('stays quiet for an empty host', async () => {
    const { onStall } = arm({ host: '   ' });
    await tick();
    expect(onStall).not.toHaveBeenCalled();
  });
});
