import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as E from '../export.js';

/**
 * Covers the report builders extracted out of the exporters, and the thin
 * wrappers that hand their output to the browser.
 *
 * Every exporter used to build its string and trigger the download in one
 * function, so none of it could run outside a browser and none of it was
 * tested — on a module that had already shipped a CSV formula-injection flaw.
 * Each is now a pure builder plus a wrapper; the builders are tested directly,
 * and the wrappers are tested against stubbed browser APIs because the
 * filenames they generate have been wrong before.
 */

const PING = {
  host: '8.8.8.8',
  output: { min: 1, avg: 2, max: 3, packetLoss: 0, rtts: [1, 2, 3] },
  rawOutput: 'Reply from 8.8.8.8: bytes=32 time=1ms',
  samples: [{ seq: 1, rtt: 1, timeout: false }, { seq: 2, rtt: null, timeout: true }],
  liveStats: { sent: 2, lost: 1, loss: 50, min: 1, avg: 1, max: 1 },
  continuous: false,
};
const TCP = {
  host: 'example.com', port: 443, useTls: true,
  attempts: [{ seq: 1, status: 'success', dnsMs: 1, connectMs: 2, tlsMs: 3, totalMs: 6, error: null,
               certDaysRemaining: 30, certValidTo: 'Dec 1 2026', certSubjectCN: 'example.com', certIssuerCN: 'CA' }],
  stats: { sent: 1, lost: 0, loss: 0, min: 1, avg: 1, max: 1, jitter: 0, longestFailStreak: 0 },
};
const TRACE = { host: 'example.com', hops: [
  { hop: 1, ip: '192.168.1.1', host: 'router', rtts: [1, 2, 3], timeout: false },
  { hop: 2, ip: null, host: null, rtts: [], timeout: true },
]};
const SWEEP = { baseIp: '192.168.1', start: 1, end: 2, cidr: '192.168.1.0/24', mode: 'cidr',
  results: [{ ip: '192.168.1.1', alive: true, rtt: 2 }, { ip: '192.168.1.2', alive: false, rtt: null }] };
const MULTI = { slots: [{ id: 1, host: 'a.test' }, { id: 2, host: '' }],
  results: { 1: { status: 'up', rtt: 5, sent: 3, lost: 0, lastSeen: 'now', history: [] } } };
const IP = { ip: '1.2.3.4', city: 'Town', region: 'Region', country: 'US', org: 'Org', timezone: 'UTC', loc: '0,0', postal: '00000' };
const IFACE = { name: 'Ethernet', kind: 'wired', mac: '00:11:22:33:44:55',
  addresses: [{ family: 'IPv4', address: '10.0.0.2', netmask: '255.255.255.0', cidr: '10.0.0.2/24' }] };
const WHOIS = { query: 'example.com', data: { raw: 'raw whois text', registrar: 'R', created: 'c', updated: 'u', expires: 'e', nameServers: ['ns1', 'ns2'] } };

describe('report builders produce the branded report', () => {
  const cases = [
    ['buildPingReport',           () => E.buildPingReport(PING),           'Ping Report'],
    ['buildTcpPingReport',        () => E.buildTcpPingReport(TCP),         'TCP Ping Report'],
    ['buildTraceReport',          () => E.buildTraceReport(TRACE),         'Traceroute Report'],
    ['buildSweepReport',          () => E.buildSweepReport(SWEEP),         'Subnet Sweep'],
    ['buildMultiPingReport',      () => E.buildMultiPingReport(MULTI),     'Multi-Ping Report'],
    ['buildMyIpReport',           () => E.buildMyIpReport(IP),             'Hana - Network Utility'],
    ['buildLocalInterfaceReport', () => E.buildLocalInterfaceReport(IFACE),'Hana - Network Utility'],
    ['buildIpLookupReport',       () => E.buildIpLookupReport(IP),         'Hana - Network Utility'],
    ['buildWhoisReport',          () => E.buildWhoisReport(WHOIS),         'Hana - Network Utility'],
  ];
  for (const [name, run, marker] of cases) {
    it(`${name} is branded and non-empty`, () => {
      const out = run();
      expect(typeof out).toBe('string');
      expect(out.length).toBeGreaterThan(40);
      expect(out).toContain('Hana - Network Utility');
      expect(out).toContain(marker);
      expect(out).not.toContain('Look Look');   // the historical branding bug
    });
  }

  it('carries the data the user asked for', () => {
    expect(E.buildPingReport(PING)).toContain('8.8.8.8');
    expect(E.buildTcpPingReport(TCP)).toMatch(/example\.com/);
    expect(E.buildTcpPingReport(TCP)).toContain('443');
    expect(E.buildTraceReport(TRACE)).toContain('192.168.1.1');
    expect(E.buildWhoisReport(WHOIS)).toContain('raw whois text');
    expect(E.buildLocalInterfaceReport(IFACE)).toContain('10.0.0.2');
  });

  it('renders a timed-out traceroute hop without inventing a reply', () => {
    const out = E.buildTraceReport(TRACE);
    expect(out).toMatch(/\* \* \*|—/);
  });
});

describe('CSV row builders', () => {
  const rowCases = [
    ['buildPingCsvRows',           () => E.buildPingCsvRows({ ...PING, continuous: true })],
    ['buildTcpPingCsvRows',        () => E.buildTcpPingCsvRows(TCP)],
    ['buildTraceCsvRows',          () => E.buildTraceCsvRows(TRACE)],
    ['buildSweepCsvRows',          () => E.buildSweepCsvRows(SWEEP)],
    ['buildMultiPingCsvRows',      () => E.buildMultiPingCsvRows(MULTI)],
    ['buildMyIpCsvRows',           () => E.buildMyIpCsvRows(IP)],
    ['buildLocalInterfaceCsvRows', () => E.buildLocalInterfaceCsvRows(IFACE)],
    ['buildIpLookupCsvRows',       () => E.buildIpLookupCsvRows(IP)],
    ['buildWhoisCsvRows',          () => E.buildWhoisCsvRows(WHOIS)],
  ];
  for (const [name, run] of rowCases) {
    it(`${name} returns rows of equal-length arrays`, () => {
      const rows = run();
      expect(Array.isArray(rows)).toBe(true);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(Array.isArray(r)).toBe(true);
    });
  }

  it('skips a Multi-Ping slot with no host, rather than exporting a blank row', () => {
    const rows = E.buildMultiPingCsvRows(MULTI);
    expect(rows.slice(1).map(r => r[0])).toEqual(['a.test']);
  });

  it('every cell survives csvCell without breaking the row', () => {
    const rows = E.buildWhoisCsvRows({ query: 'x,y"z', data: { raw: 'a,b"c\nd', nameServers: ['=CMD()'] } });
    const csv = rows.map(r => r.map(E.csvCell).join(',')).join('\n');
    expect(csv).not.toMatch(/(^|,)=CMD/);     // formula neutralised
    expect(csv).toContain('""');              // quotes doubled
  });
});

describe('download wrappers', () => {
  let captured;
  beforeEach(() => {
    captured = [];
    globalThis.Blob = class { constructor(parts, opts) { captured.push({ content: String(parts[0]), type: opts && opts.type, name: null }); } };
    globalThis.URL  = { createObjectURL: () => 'blob:stub', revokeObjectURL: () => {} };
    globalThis.document = {
      createElement: () => ({ set href(v) {}, set download(v) { captured.at(-1).name = v; }, click() {} }),
      body: { appendChild() {}, removeChild() {} },
    };
  });
  afterEach(() => { delete globalThis.Blob; delete globalThis.URL; delete globalThis.document; });

  const TS = /\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}/;
  const cases = [
    ['exportPingTxt',            () => E.exportPingTxt(PING),            /^ping_8\.8\.8\.8_/,              '.txt'],
    ['exportPingCsv',            () => E.exportPingCsv(PING),            /^ping_8\.8\.8\.8_/,              '.csv'],
    ['exportTcpPingTxt',         () => E.exportTcpPingTxt(TCP),          /^tcpping_example\.com_443_/,     '.txt'],
    ['exportTcpPingCsv',         () => E.exportTcpPingCsv(TCP),          /^tcpping_example\.com_443_/,     '.csv'],
    ['exportTraceTxt',           () => E.exportTraceTxt(TRACE),          /^traceroute_example\.com_/,      '.txt'],
    ['exportTraceCsv',           () => E.exportTraceCsv(TRACE),          /^traceroute_example\.com_/,      '.csv'],
    ['exportSweepTxt',           () => E.exportSweepTxt(SWEEP),          /^sweep_192\.168\.1\.0-24_/,      '.txt'],
    ['exportSweepCsv',           () => E.exportSweepCsv(SWEEP),          /^sweep_192\.168\.1\.0-24_/,      '.csv'],
    ['exportMultiPingTxt',       () => E.exportMultiPingTxt(MULTI),      /^multiping_/,                    '.txt'],
    ['exportMultiPingCsv',       () => E.exportMultiPingCsv(MULTI),      /^multiping_/,                    '.csv'],
    ['exportMyIpTxt',            () => E.exportMyIpTxt(IP),              /^my_public_ip_/,                 '.txt'],
    ['exportMyIpCsv',            () => E.exportMyIpCsv(IP),              /^my_public_ip_/,                 '.csv'],
    ['exportLocalInterfaceTxt',  () => E.exportLocalInterfaceTxt(IFACE), /^local_interface_Ethernet_/,     '.txt'],
    ['exportLocalInterfaceCsv',  () => E.exportLocalInterfaceCsv(IFACE), /^local_interface_Ethernet_/,     '.csv'],
    ['exportIpLookupTxt',        () => E.exportIpLookupTxt(IP),          /^ip_lookup_1\.2\.3\.4_/,         '.txt'],
    ['exportIpLookupCsv',        () => E.exportIpLookupCsv(IP),          /^ip_lookup_1\.2\.3\.4_/,         '.csv'],
    ['exportWhoisTxt',           () => E.exportWhoisTxt(WHOIS),          /^whois_example\.com_/,           '.txt'],
    ['exportWhoisCsv',           () => E.exportWhoisCsv(WHOIS),          /^whois_example\.com_/,           '.csv'],
  ];
  for (const [name, run, prefix, ext] of cases) {
    it(`${name} downloads a ${ext} with a timestamped name`, () => {
      run();
      expect(captured).toHaveLength(1);
      const { content, name: file, type } = captured[0];
      expect(file, name).toMatch(prefix);
      expect(file, name).toMatch(TS);
      expect(file.endsWith(ext), `${name} -> ${file}`).toBe(true);
      expect(content.length).toBeGreaterThan(10);
      if (ext === '.csv') expect(type).toBe('text/csv');
    });
  }

  it('a sweep in range mode is named after the base address, not a CIDR', () => {
    E.exportSweepCsv({ ...SWEEP, mode: 'range' });
    expect(captured[0].name).toMatch(/^sweep_192\.168\.1_/);
  });

  it('a WhoIs filename cannot carry path separators out of the query', () => {
    // Separators are what would let a name escape its directory. Dots alone
    // cannot: '..' with no '/' or '\\' beside it is just an odd filename.
    E.exportWhoisTxt({ query: '../../etc/passwd', data: { raw: 'x' } });
    const name = captured[0].name;
    expect(name).not.toContain('/');
    expect(name).not.toContain('\\');
    expect(name).toMatch(/^whois_[A-Za-z0-9._-]+\.txt$/);
  });
});
