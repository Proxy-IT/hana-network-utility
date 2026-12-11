import { describe, it, expect } from 'vitest';
import { validateHost, isValidIpv4, isValidIpv6, validatePorts, validateTcpPingTimeout } from '../validate.js';
import { classifyTcpError } from '../tcpPingClassify.js';
import { parseWindowsAdapterJson, parseMacHardwarePorts } from '../networkInterfaceParse.js';

/**
 * This replaces mainValidatorParity.test.js.
 *
 * That test existed because electron/main.js kept hand-copied twins of nine of
 * these functions and the two sets could drift. They are gone: main.js now
 * requires these modules directly, which became possible once require() of an
 * ES module from CommonJS was confirmed working in Electron 42 (Node 24.17) AND
 * from inside the packaged asar — the asar being the part most likely to break,
 * since it is a virtual filesystem. src/lib is packaged for that reason.
 *
 * There is no longer any duplication to pin. What IS worth pinning is the
 * CONTRACT main.js's thin adapters depend on, because those adapters convert
 * "why is this invalid" into "is this valid":
 *
 *     isValidHost           = (h)  => validateHost(h) === null
 *     isValidPort           = (p)  => validatePorts([p]).ok
 *     isValidTcpPingTimeout = (ms) => validateTcpPingTimeout(ms) === null
 *
 * If validateHost ever returned '' or undefined for valid input instead of
 * null, every handler would silently reject everything — or accept everything.
 * These tests fail loudly if that shape changes.
 */

describe('contract relied on by the main process adapters', () => {
  it('validateHost returns exactly null for valid input, never a falsy string', () => {
    for (const host of ['8.8.8.8', 'example.com', 'router.local', '2606:4700:4700::1111']) {
      expect(validateHost(host), host).toBeNull();
    }
  });

  it('validateHost returns a non-empty message for invalid input', () => {
    for (const host of ['', '   ', 'bad host!!', 'a'.repeat(300), 'semi;colon']) {
      const r = validateHost(host);
      expect(typeof r, JSON.stringify(host)).toBe('string');
      expect(r.length, JSON.stringify(host)).toBeGreaterThan(0);
    }
  });

  it('validatePorts reports ok as a boolean for a single port', () => {
    expect(validatePorts(['443']).ok).toBe(true);
    expect(validatePorts([443]).ok).toBe(true);
    expect(validatePorts(['0']).ok).toBe(false);
    expect(validatePorts(['65536']).ok).toBe(false);
    expect(validatePorts(['abc']).ok).toBe(false);
  });

  it('validateTcpPingTimeout returns null only inside the accepted range', () => {
    expect(validateTcpPingTimeout(2000)).toBeNull();
    expect(validateTcpPingTimeout(200)).toBeNull();
    expect(validateTcpPingTimeout(10000)).toBeNull();
    expect(typeof validateTcpPingTimeout(199)).toBe('string');
    expect(typeof validateTcpPingTimeout(10001)).toBe('string');
    expect(typeof validateTcpPingTimeout('abc')).toBe('string');
  });

  it('the IP predicates are plain booleans', () => {
    expect(isValidIpv4('192.168.1.1')).toBe(true);
    expect(isValidIpv4('256.1.1.1')).toBe(false);
    expect(isValidIpv6('2606:4700:4700::1111')).toBe(true);
    expect(isValidIpv6('nope')).toBe(false);
  });

  it('classifyTcpError maps the codes the TCP handlers branch on', () => {
    expect(classifyTcpError({ code: 'ECONNREFUSED' })).toBe('refused');
    expect(classifyTcpError({ code: 'EHOSTUNREACH' })).toBe('unreachable');
    expect(classifyTcpError({ code: 'ECONNRESET' })).toBe('reset');
    expect(classifyTcpError({})).toBe('error');
  });

  it('the adapter parsers still return the { name, type } shape main.js forwards', () => {
    const win = parseWindowsAdapterJson(JSON.stringify({ Name: 'Ethernet', PhysicalMediaType: '802.3', Status: 'Up' }));
    expect(win).toEqual([{ name: 'Ethernet', type: 'wired' }]);
    expect(parseWindowsAdapterJson('')).toEqual([]);
    expect(Array.isArray(parseMacHardwarePorts(''))).toBe(true);
  });
});
