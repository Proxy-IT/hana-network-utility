// ── Certificate chain classification + finding rows ───────────────────────────
//
// The raw chain walk happens in electron/main.js, because only the main process
// holds the TLS socket. What it sends across IPC is plain serialisable data, and
// everything judgement-shaped — is this chain complete, did trust pass, what
// should the user actually read — lives here, where it is unit tested.
//
// That split is deliberate: it keeps this module free of the CommonJS/ESM
// duplication that validate.js and pingParse.js carry (main.js cannot require()
// an ESM module, so those are hand-copied and pinned by parity tests). Nothing
// here is duplicated in main.js, so there is no parity test to drift.

export const CHAIN_COMPLETE    = 'complete';
export const CHAIN_INCOMPLETE  = 'incomplete';
export const CHAIN_SELF_SIGNED = 'self-signed';
export const CHAIN_UNKNOWN     = 'unknown';

// Node's verdict when the chain genuinely cannot be built — the one error that
// positively means "an issuer is missing" rather than "something else is wrong
// with an otherwise well-formed chain".
const ERR_MISSING_ISSUER = 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';

/**
 * Classify a walked certificate chain.
 *
 * Completeness is NOT inferred from structure alone. The obvious test — does
 * the last certificate have subject == issuer — is wrong for a cross-signed
 * root, whose subject and issuer legitimately differ. Live testing against
 * expired.badssl.com caught exactly that: a perfectly well-formed chain ending
 * at a cross-signed COMODO root was reported as "does not reach a root", so an
 * expired certificate produced a second, false complaint about its chain.
 *
 * So a chain is only called incomplete on positive evidence: either Node itself
 * could not find an issuer, or nothing above the leaf was presented at all.
 * Everything else reports what was presented and leaves the verdict to the
 * trust row, which is where an untrusted or expired anchor actually belongs.
 *
 * Note on wording: the number of certificates a chain *should* contain is not
 * knowable from a handshake — only how many were presented. Labels say what was
 * observed rather than implying a target.
 *
 * @param {Array<{subjectCN: ?string, issuerCN: ?string, selfIssued: boolean}>} links
 * @param {?string} authorizationError  Node's authorizationError, when available
 * @returns {{kind: string, presented: number, label: string}}
 */
export function classifyChain(links, authorizationError) {
  if (!Array.isArray(links) || links.length === 0) {
    return { kind: CHAIN_UNKNOWN, presented: 0, label: 'Chain could not be read' };
  }

  const presented    = links.length;
  const missingIssuer = authorizationError === ERR_MISSING_ISSUER;

  if (presented === 1 && links[0].selfIssued) {
    return { kind: CHAIN_SELF_SIGNED, presented, label: 'Self-signed — issued by itself rather than by a certificate authority' };
  }

  if (missingIssuer || presented === 1) {
    return {
      kind: CHAIN_INCOMPLETE, presented,
      label: 'Incomplete — only the server certificate was presented, with no issuer above it',
    };
  }

  const anchor = links[presented - 1];
  return {
    kind: CHAIN_COMPLETE, presented,
    label: `Complete — ${presented} certificates presented, ending at ${anchor.subjectCN || 'an unnamed root'}`,
  };
}

/**
 * Build the flat finding list the module renders.
 *
 * Flat rather than tabbed on purpose: these facts are causally linked — an
 * incomplete chain is usually *why* trust failed — so burying them behind
 * separate tabs hides the relationship that explains the problem.
 *
 * `status` is one of 'pass' | 'fail' | 'info'. Informational rows are findings
 * that carry no verdict: a cipher name is neither good nor bad here, and a
 * server that does not staple OCSP is not misconfigured for failing to.
 *
 * @param {?object} extended  the `extended` block from ssl-inspect, or null
 * @returns {Array<{id: string, status: string, label: string, detail: string}>}
 */
export function buildFindings(extended) {
  if (!extended) return [];

  const rows = [];

  rows.push(
    extended.authorized
      ? { id: 'trust', status: 'pass', label: 'Trust', detail: 'Trusted — chains to a root certificate trusted on this computer' }
      : { id: 'trust', status: 'fail', label: 'Trust', detail: `Untrusted${extended.authorizationError ? ` (${extended.authorizationError})` : ''}` },
  );

  const chain = classifyChain(extended.chain, extended.authorizationError);
  rows.push({
    id: 'chain',
    status: chain.kind === CHAIN_COMPLETE ? 'pass' : chain.kind === CHAIN_SELF_SIGNED ? 'info' : 'fail',
    label: 'Chain',
    detail: chain.label,
  });

  rows.push(
    extended.hostnameError
      ? { id: 'hostname', status: 'fail', label: 'Hostname', detail: extended.hostnameError }
      : { id: 'hostname', status: 'pass', label: 'Hostname', detail: 'Certificate is valid for this hostname' },
  );

  const cipher = extended.cipher;
  rows.push({
    id: 'cipher',
    status: 'info',
    label: 'Cipher',
    detail: cipher ? (cipher.standardName || cipher.name || 'Negotiated') : 'Not reported',
  });

  // Presence only. The staple's CONTENTS are never parsed — that is ASN.1 work
  // and live revocation checking is deliberately out of scope — so this must not
  // imply the status came back good. A revoked certificate still staples a
  // response, and calling that a pass would tell the user the opposite of the
  // truth. Reported as informational for the same reason.
  rows.push(
    extended.ocspStapled
      ? { id: 'ocsp', status: 'info', label: 'OCSP', detail: 'Stapled — a revocation response was supplied; its contents are not inspected' }
      : { id: 'ocsp', status: 'info', label: 'OCSP', detail: 'Not stapled — this server does not supply revocation status' },
  );

  return rows;
}
