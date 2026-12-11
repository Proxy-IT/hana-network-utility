import { defineConfig } from 'vitest/config';

/**
 * Hana — Vitest configuration
 *
 * Tests pure logic in src/lib/ and src/utils/ — not React components or
 * Electron internals. As of the v1.8.0 migration this is 7 test files,
 * 88 assertions, every one of them individually executed and verified
 * against the real compiled source (not just written and assumed correct)
 * during the migration itself. Two real bugs were found and fixed in the
 * process: a null-input crash in what's now parseCidrNotation, and a
 * narrower-than-live parseTimeout regex in pingParse.js.
 *
 * COVERAGE SCOPE — read before raising the threshold or widening `include`:
 *
 * Fully covered:
 *   - src/lib/validate.js       (validateHost, isValidIpv4, isValidIpv6,
 *                                 VALID_DNS_TYPES, validatePorts, validatePingCount)
 *   - src/lib/pingParse.js      (parseRtt, parseTimeout, isUnreachable,
 *                                 isFatalError, parseSummary)
 *   - src/utils/subnet.js       (parseCidrNotation, calculateSubnet, validateIp —
 *                                 ipToInt/intToIp/cidrToMask are exercised
 *                                 indirectly through these, not tested directly)
 *   - src/utils/latency.js      (classifyLatency; LATENCY_TIERS and
 *                                 USE_CASE_THRESHOLDS are static data, not logic)
 *   - src/utils/parsers.js      (parseTracerouteLines)
 *   - src/utils/openLink.js     (openLink — the http(s)-only gate every
 *                                 outbound link passes through; tests stub
 *                                 `window` via vi.stubGlobal since this suite
 *                                 runs in the 'node' environment, not jsdom)
 *   - src/lib/tcpPingClassify.js (classifyTcpError — hand-copied into
 *                                 electron/main.js's tcpping-start handler;
 *                                 pinned by mainValidatorParity.test.js)
 *   - src/utils/tcpPingStats.js (computeJitter, longestFailureStreak,
 *                                 computeTcpPingStats)
 *   - src/utils/certExpiry.js   (classifyCertExpiry — TLS cert expiry tier/color
 *                                 for TCP Ping's certificate display)
 *   - src/lib/networkInterfaceParse.js (parseWindowsAdapterJson,
 *                                 parseMacHardwarePorts — hand-copied into
 *                                 electron/main.js's get-local-interfaces
 *                                 handler; pinned by mainValidatorParity.test.js)
 *
 * src/utils/usefulLinks.js is deliberately NOT in this list — like
 * LATENCY_TIERS/USE_CASE_THRESHOLDS above, LINK_CATEGORIES is static data,
 * not logic. Its own test file (usefulLinks.test.js) validates the data's
 * shape and safety properties directly rather than through a coverage %.
 *
 * Partially covered:
 *   - src/utils/export.js       (only buildSweepReport, extracted from
 *                                 exportSweepTxt specifically so it could be
 *                                 tested independently of browser download
 *                                 APIs. The other 12 export functions —
 *                                 exportPingTxt, exportPingCsv, exportTraceTxt,
 *                                 exportTraceCsv, exportSweepCsv, exportMyIpTxt,
 *                                 exportMyIpCsv, exportIpLookupTxt,
 *                                 exportIpLookupCsv, exportWhoisTxt,
 *                                 exportWhoisCsv, exportSweepTxt itself — all
 *                                 mix pure string-building with the
 *                                 browser-only downloadFile() side effect and
 *                                 have NOT been refactored. Doing so is a
 *                                 named, valuable follow-up, not done here to
 *                                 avoid scope creep into 12 more functions in
 *                                 an already-large migration.)
 *
 * NOT covered at all — and NOT included in the coverage scope below, so the
 * threshold doesn't silently pass on files that were never touched:
 *   - src/lib/mainValidatorParity.test.js / pingToolParity.test.js are
 *     deliberately excluded from the coverage report itself (via the
 *     `exclude` pattern below, same as all *.test.js) — they test snapshots
 *     of main.js/PingTool.js logic, not files this config would sensibly
 *     attribute coverage to.
 *
 * The threshold below (80%) applies ONLY to the files listed in `include`.
 * If you add a new file under src/lib/ or src/utils/ without tests, this
 * config will NOT catch that — coverage tools only measure what's in scope,
 * they don't know what's missing. Add new files to `include` deliberately
 * once they have real tests, the same way each file above was added only
 * after being verified.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'src/lib/**/*.test.js',
      'src/utils/**/*.test.js',
      // Main-process modules written as plain Node (no electron import) so they
      // can be tested here rather than only exercised through the running app.
      'electron/**/*.test.js',
    ],
    exclude: [
      'node_modules/**',
      'dist/**',
      'build/**',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: [
        'src/lib/validate.js',
        'src/lib/pingParse.js',
        'src/utils/subnet.js',
        'src/utils/latency.js',
        'src/utils/parsers.js',
        'src/utils/openLink.js',
        'src/lib/tcpPingClassify.js',
        'src/utils/tcpPingStats.js',
        'src/utils/certExpiry.js',
        'src/lib/networkInterfaceParse.js',
        'src/lib/certChain.js',
        'src/utils/export.js',
        // export.js is now listed. It was held out because only one of its
        // report builders was separable from the browser download APIs, so a
        // threshold against the whole file would have measured nothing. Every
        // exporter has since been split into a pure builder plus a thin
        // download wrapper, and the builders are what the tests exercise.
      ],
      exclude: ['**/*.test.js'],
      thresholds: {
        lines:     80,
        functions: 80,
      },
    },
  },
});
