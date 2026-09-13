#!/usr/bin/env node
/**
 * Hana — Live TLS Inspection Check
 *
 * This script exists because three real bugs in the SSL Inspector passed a full
 * unit-test suite before a single real certificate was ever inspected:
 *
 *   1. A cross-signed root was reported as an incomplete chain. The structural
 *      test for "is this a trust anchor" was `subject CN === issuer CN`, which
 *      is false for a cross-signed root. expired.badssl.com — a perfectly
 *      well-formed chain — therefore produced a second, invented failure about
 *      its chain on top of the real expiry failure.
 *
 *   2. OCSP stapling was reported for every host. Node emits the 'OCSPResponse'
 *      event with `null` when stapling was requested and the server supplied
 *      nothing, and the event firing was being treated as proof of a staple.
 *      Actual stapling rate in a 12-host sample: 2.
 *
 *   3. A stapled response was reported as a passing check. Only the response's
 *      PRESENCE is detected, never its contents — so a revoked certificate that
 *      staples a "revoked" answer was being shown as a green tick.
 *
 * The common thread: the unit tests encoded the same assumptions as the code, so
 * they confirmed the model rather than testing it. Only real servers disagreed.
 * These assertions are therefore written against OBSERVED behaviour of hosts
 * that deliberately present broken certificates.
 *
 * NOT part of `npm run preflight`. It opens real outbound TLS connections, so
 * wiring it into the build would turn an offline laptop or a flaky network into
 * a failed test run. Run it by hand — `npm run check:tls` — before tagging any
 * release that touches TLS inspection.
 *
 * Exit 0 = behaviour matches. Exit 1 = a real mismatch. Exit 2 = the network
 * prevented the check from running (NOT a Hana failure).
 */

const path = require('path');
const { inspectCertificate } = require(path.join(__dirname, '..', 'electron', 'sslInspect.js'));

let buildFindings, classifyChain;
try {
  ({ buildFindings, classifyChain } = require(path.join(__dirname, '..', 'src', 'lib', 'certChain.js')));
} catch (e) {
  console.error('Could not load src/lib/certChain.js from CommonJS.');
  console.error('This needs Node 22.12+ (require of an ES module). Detected: ' + process.version);
  console.error(e.message);
  process.exit(2);
}

// Each case names the ONE thing the host is built to demonstrate. `expect` is
// checked against the finding rows the module would actually render.
const CASES = [
  {
    host: 'badssl.com',
    why:  'baseline — a valid certificate',
    expect: { trust: 'pass', chain: 'pass', hostname: 'pass' },
  },
  {
    host: 'expired.badssl.com',
    why:  'expired, but its chain is well formed and ends at a CROSS-SIGNED root',
    // Regression guard for bug 1. The chain row must stay green: the only thing
    // wrong with this host is the expiry date.
    expect: { trust: 'fail', chain: 'pass', hostname: 'pass' },
    expectTrustError: 'CERT_HAS_EXPIRED',
  },
  {
    host: 'self-signed.badssl.com',
    why:  'self-signed — a deliberate configuration, not a broken chain',
    // Self-signed is its own labelled case and must never read as a chain failure.
    expect: { trust: 'fail', chain: 'info', hostname: 'pass' },
  },
  {
    host: 'wrong.host.badssl.com',
    why:  'valid certificate presented for the wrong name',
    expect: { trust: 'fail', chain: 'pass', hostname: 'fail' },
  },
  {
    host: 'untrusted-root.badssl.com',
    why:  'chain is structurally complete; the anchor is simply not trusted',
    expect: { trust: 'fail', chain: 'pass', hostname: 'pass' },
  },
  {
    host: 'incomplete-chain.badssl.com',
    why:  'genuinely missing intermediate — the one true chain failure',
    expect: { trust: 'fail', chain: 'fail', hostname: 'pass' },
  },
  {
    host: 'revoked.badssl.com',
    why:  'KNOWN LIMITATION — revocation is not checked, so this reads as trusted',
    expect: { trust: 'pass', chain: 'pass', hostname: 'pass' },
  },
  {
    host: 'example.com',
    why:  'a host that does staple OCSP, so the staple flag has a positive case',
    expect: { trust: 'pass', chain: 'pass', hostname: 'pass' },
  },
];

const errors    = [];
const warnings  = [];
const unreached = [];
const stapling  = [];

function rowStatus(rows, id) {
  const r = rows.find(x => x.id === id);
  return r ? r.status : '(missing)';
}

(async () => {
  console.log('Hana Live TLS Inspection Check\n' + '─'.repeat(64));
  console.log('Opening real TLS connections. Nothing here is cached or mocked.\n');

  for (const c of CASES) {
    let res;
    try {
      res = await inspectCertificate({ host: c.host, port: 443, extended: true });
    } catch (e) {
      unreached.push(`${c.host} — threw: ${e.message}`);
      continue;
    }

    if (!res.ok) {
      unreached.push(`${c.host} — ${res.status}: ${res.error}`);
      console.log(`  ?  ${c.host.padEnd(30)} unreachable (${res.status})`);
      continue;
    }

    const rows = buildFindings(res.extended);
    const got  = { trust: rowStatus(rows, 'trust'), chain: rowStatus(rows, 'chain'), hostname: rowStatus(rows, 'hostname') };
    stapling.push({ host: c.host, stapled: res.extended.ocspStapled === true });

    const mismatches = Object.keys(c.expect).filter(k => got[k] !== c.expect[k]);

    if (c.expectTrustError && res.extended.authorizationError !== c.expectTrustError) {
      mismatches.push(`authorizationError (expected ${c.expectTrustError}, got ${res.extended.authorizationError})`);
    }

    // The OCSP row must never assert a verdict it did not read.
    const ocsp = rows.find(x => x.id === 'ocsp');
    if (ocsp && ocsp.status === 'pass') {
      mismatches.push('ocsp row reported pass — presence alone must never read as a verdict');
    }

    if (mismatches.length === 0) {
      console.log(`  ✓  ${c.host.padEnd(30)} ${c.why}`);
    } else {
      console.log(`  ✗  ${c.host.padEnd(30)} ${c.why}`);
      mismatches.forEach(m => {
        const detail = c.expect[m] ? `${m}: expected ${c.expect[m]}, got ${got[m]}` : m;
        console.log(`         ${detail}`);
        errors.push(`${c.host} — ${detail}`);
      });
    }
  }

  // ── Bug 2 guard: the staple flag has to DISCRIMINATE ────────────────────────
  // Written as "not uniformly true" rather than pinning specific hosts, because
  // whether a given third party staples is their configuration to change, not a
  // fact about Hana. A flag that is true everywhere is the bug's signature.
  const seen = stapling.length;
  const yes  = stapling.filter(s => s.stapled).length;
  console.log('\n' + '─'.repeat(64));
  console.log(`OCSP stapling observed on ${yes} of ${seen} reachable hosts.`);

  if (seen >= 4 && yes === seen) {
    errors.push(
      'Every reachable host reported OCSP stapling. That is the exact signature of ' +
      'treating the OCSPResponse event as proof of a staple — Node emits it with ' +
      'null when nothing was stapled. Check that only a non-empty Buffer counts.',
    );
  } else if (seen >= 4 && yes === 0) {
    warnings.push(
      'No reachable host reported OCSP stapling, so the positive path is unverified. ' +
      'Not necessarily wrong — stapling is far from universal — but worth a look if ' +
      'a host you know staples is reporting false.',
    );
  }

  // ── Report ──────────────────────────────────────────────────────────────────
  if (unreached.length === CASES.length) {
    console.log('\nNo host could be reached — this check could not run.');
    unreached.forEach(u => console.log('  ' + u));
    console.log('\nThat is a network problem, not a Hana failure.');
    console.log('─'.repeat(64));
    console.log('SKIPPED');
    process.exit(2);
  }

  if (unreached.length) {
    console.log('\nNot reached (excluded from the verdict):');
    unreached.forEach(u => console.log('  ' + u));
  }

  if (errors.length) {
    console.log(`\n✗ ${errors.length} MISMATCH(ES):\n`);
    errors.forEach(e => console.log('  ' + e + '\n'));
  } else {
    console.log('\n✓ Every reachable host classified as expected.');
  }

  if (warnings.length) {
    console.log(`\n⚠ ${warnings.length} WARNING(S):\n`);
    warnings.forEach(w => console.log('  ' + w + '\n'));
  }

  console.log('─'.repeat(64));
  console.log(errors.length ? 'FAIL' : 'PASS');
  process.exit(errors.length ? 1 : 0);
})();
