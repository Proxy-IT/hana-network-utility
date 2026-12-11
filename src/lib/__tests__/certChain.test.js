import { describe, it, expect } from 'vitest';
import {
  classifyChain, buildFindings,
  CHAIN_COMPLETE, CHAIN_INCOMPLETE, CHAIN_SELF_SIGNED, CHAIN_UNKNOWN,
} from '../certChain.js';

/**
 * The chain walk itself lives in electron/main.js (it needs the live TLS
 * socket). What is tested here is every judgement made about the walk's output,
 * which is where the reportable mistakes are: calling a deliberately
 * self-signed internal certificate "broken", or calling a chain that never
 * reaches a root "complete".
 */

// Convenience only. Production does NOT derive selfIssued from CN equality —
// electron/sslInspect.js takes it from Node's own chain, where a self-issued
// certificate's issuerCertificate points back at itself. Tests that care about
// that distinction build the link literally instead of calling this.
const link = (subjectCN, issuerCN) => ({
  subjectCN, issuerCN,
  selfIssued: !!(subjectCN && issuerCN && subjectCN === issuerCN),
});

describe('classifyChain', () => {
  it('reports an unreadable chain rather than guessing', () => {
    expect(classifyChain([]).kind).toBe(CHAIN_UNKNOWN);
    expect(classifyChain(null).kind).toBe(CHAIN_UNKNOWN);
    expect(classifyChain(undefined).kind).toBe(CHAIN_UNKNOWN);
    expect(classifyChain('nonsense').kind).toBe(CHAIN_UNKNOWN);
  });

  it('treats a lone self-issued certificate as self-signed, not incomplete', () => {
    const c = classifyChain([link('internal.db01', 'internal.db01')]);
    expect(c.kind).toBe(CHAIN_SELF_SIGNED);
    expect(c.presented).toBe(1);
    expect(c.label).toMatch(/self-signed/i);
  });

  it('treats a self-signed certificate with no common name as self-signed', () => {
    // Regression. selfIssued used to be inferred from subject CN == issuer CN,
    // which is null on a certificate that carries no CN, so a self-signed
    // appliance certificate was reported as a failed chain. Verified against a
    // locally generated no-CN self-signed certificate over a real handshake.
    const c = classifyChain([{ subjectCN: null, issuerCN: null, selfIssued: true }], 'DEPTH_ZERO_SELF_SIGNED_CERT');
    expect(c.kind).toBe(CHAIN_SELF_SIGNED);
    expect(c.label).toMatch(/self-signed/i);
  });

  it('flags a lone leaf with no issuer above it as incomplete', () => {
    const c = classifyChain([link('example.com', 'Example Intermediate CA')]);
    expect(c.kind).toBe(CHAIN_INCOMPLETE);
    expect(c.label).toMatch(/only the server certificate/i);
  });

  it('accepts a chain that terminates at a self-issued root', () => {
    const c = classifyChain([
      link('example.com', 'Example Intermediate CA'),
      link('Example Intermediate CA', 'Example Root CA'),
      link('Example Root CA', 'Example Root CA'),
    ]);
    expect(c.kind).toBe(CHAIN_COMPLETE);
    expect(c.presented).toBe(3);
    expect(c.label).toContain('Example Root CA');
  });

  it('calls a chain incomplete when Node could not find an issuer', () => {
    // incomplete-chain.badssl.com: server presents the leaf alone.
    const c = classifyChain([link('*.badssl.com', 'YR2')], 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
    expect(c.kind).toBe(CHAIN_INCOMPLETE);
  });

  it('does NOT call a cross-signed chain incomplete just because the top is not self-issued', () => {
    // Regression, from expired.badssl.com. The chain is well formed and ends at
    // a cross-signed COMODO root whose subject and issuer differ. The cert is
    // expired — that is the trust row's business, not the chain row's. Reporting
    // "does not reach a root" here was a false second failure.
    const c = classifyChain([
      link('*.badssl.com', 'COMODO RSA Domain Validation Secure Server CA'),
      link('COMODO RSA Domain Validation Secure Server CA', 'COMODO RSA Certification Authority'),
      link('COMODO RSA Certification Authority', 'AddTrust External CA Root'),
    ], 'CERT_HAS_EXPIRED');
    expect(c.kind).toBe(CHAIN_COMPLETE);
    expect(c.label).not.toMatch(/incomplete/i);
  });

  it('does not treat an untrusted root as a chain problem', () => {
    // untrusted-root.badssl.com: structurally complete, but the anchor is not
    // in the trust store. Trust fails; the chain itself is intact.
    const c = classifyChain([
      link('*.badssl.com', 'BadSSL Untrusted Root Certificate Authority'),
      link('BadSSL Untrusted Root Certificate Authority', 'BadSSL Untrusted Root Certificate Authority'),
    ], 'SELF_SIGNED_CERT_IN_CHAIN');
    expect(c.kind).toBe(CHAIN_COMPLETE);
  });

  it('never claims to know how many certificates the chain should have had', () => {
    // Only what was presented is knowable from a handshake; "1 of 3" would be invented.
    const c = classifyChain([link('example.com', 'Some CA')]);
    expect(c.label).not.toMatch(/\bof \d+\b/);
  });
});

describe('buildFindings', () => {
  const base = {
    authorized: true,
    authorizationError: null,
    chain: [link('example.com', 'R3'), link('R3', 'ISRG Root X1'), link('ISRG Root X1', 'ISRG Root X1')],
    hostnameError: null,
    cipher: { name: 'TLS_AES_256_GCM_SHA384', standardName: 'TLS_AES_256_GCM_SHA384', version: 'TLSv1.3' },
    ocspStapled: true,
  };
  const byId = (rows, id) => rows.find(r => r.id === id);

  it('returns nothing when extended inspection was not run', () => {
    expect(buildFindings(null)).toEqual([]);
    expect(buildFindings(undefined)).toEqual([]);
  });

  it('produces one row per check, in causal order', () => {
    expect(buildFindings(base).map(r => r.id)).toEqual(['trust', 'chain', 'hostname', 'cipher', 'ocsp']);
  });

  it('passes every check for a well-formed certificate', () => {
    const rows = buildFindings(base);
    expect(rows.filter(r => r.status === 'fail')).toHaveLength(0);
    expect(byId(rows, 'trust').status).toBe('pass');
    expect(byId(rows, 'chain').status).toBe('pass');
  });

  it('surfaces the authorization error in the trust row', () => {
    const rows = buildFindings({ ...base, authorized: false, authorizationError: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
    expect(byId(rows, 'trust').status).toBe('fail');
    expect(byId(rows, 'trust').detail).toContain('UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  });

  it('still reads cleanly when trust fails with no error string', () => {
    const rows = buildFindings({ ...base, authorized: false, authorizationError: null });
    expect(byId(rows, 'trust').detail).toBe('Untrusted');
  });

  it('marks a self-signed chain informational, never a failure', () => {
    // A self-signed cert on an internal host is a deliberate configuration.
    // Trust will fail on its own; the chain row must not double-report it as broken.
    const rows = buildFindings({
      ...base,
      authorized: false,
      authorizationError: 'DEPTH_ZERO_SELF_SIGNED_CERT',
      chain: [link('db01.internal', 'db01.internal')],
    });
    expect(byId(rows, 'chain').status).toBe('info');
    expect(byId(rows, 'trust').status).toBe('fail');
  });

  it('fails the chain row when an intermediate is missing', () => {
    const rows = buildFindings({ ...base, chain: [link('example.com', 'R3')] });
    expect(byId(rows, 'chain').status).toBe('fail');
  });

  it('reports a hostname mismatch with the reason', () => {
    const rows = buildFindings({ ...base, hostnameError: "Host: wrong.test. is not in the cert's altnames" });
    expect(byId(rows, 'hostname').status).toBe('fail');
    expect(byId(rows, 'hostname').detail).toContain('altnames');
  });

  it('keeps cipher informational and prefers the standard name', () => {
    const rows = buildFindings({ ...base, cipher: { name: 'ECDHE-RSA-AES128-GCM-SHA256', standardName: 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256', version: 'TLSv1.2' } });
    expect(byId(rows, 'cipher').status).toBe('info');
    expect(byId(rows, 'cipher').detail).toBe('TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256');
  });

  it('falls back to the raw cipher name, then to a placeholder', () => {
    expect(byId(buildFindings({ ...base, cipher: { name: 'AES128-SHA', standardName: null } }), 'cipher').detail).toBe('AES128-SHA');
    expect(byId(buildFindings({ ...base, cipher: null }), 'cipher').detail).toBe('Not reported');
  });

  it('treats a missing OCSP staple as informational, not a failure', () => {
    // Absence is a fact, not a misconfiguration.
    const rows = buildFindings({ ...base, ocspStapled: false });
    expect(byId(rows, 'ocsp').status).toBe('info');
    expect(byId(rows, 'ocsp').detail).toMatch(/not stapled/i);
  });

  it('never implies a stapled response was good, since its contents are unread', () => {
    // revoked.badssl.com staples a response saying "revoked". Detecting only
    // presence and reporting it as a pass would state the opposite of the truth.
    const rows = buildFindings({ ...base, ocspStapled: true });
    expect(byId(rows, 'ocsp').status).toBe('info');
    expect(byId(rows, 'ocsp').detail).toMatch(/not inspected/i);
  });
});
