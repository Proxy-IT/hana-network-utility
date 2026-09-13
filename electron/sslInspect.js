// ── TLS inspection (main process) ─────────────────────────────────────────────
//
// Pulled out of main.js so it can be exercised directly with plain Node against
// real servers. Everything here is standard-library only and never touches
// electron, so `node -e "require('./electron/sslInspect')"` works — which is how
// this gets tested against live hosts (badssl.com and friends) rather than only
// through the app's demo data.
//
// rejectUnauthorized stays false deliberately. A tool for diagnosing broken
// certificates has to be able to connect to a broken certificate — trust is
// reported as a finding (socket.authorized) rather than enforced as a
// precondition for looking.

const dns = require('dns');
const net = require('net');
const tls = require('tls');

const SSL_INSPECT_TIMEOUT_MS = 10000;
const SSL_CHAIN_MAX_DEPTH    = 10;
const SAN_MAX_LENGTH         = 4096;

// Raw SAN string, e.g. "DNS:example.com, DNS:www.example.com". Attacker-controlled
// and unbounded (shared certs can carry hundreds of entries), so it is capped
// rather than trusted to be small; consumers escape it again before rendering.
//
// The cap is trimmed back to the last complete entry: cutting at a fixed offset
// can leave a fragment like "DNS:parti", which then renders in the UI and in
// calendar reminders as though it were a real hostname.
function capSanString(raw) {
  if (typeof raw !== 'string') return null;
  if (raw.length <= SAN_MAX_LENGTH) return raw;
  let san = raw.slice(0, SAN_MAX_LENGTH);
  const lastBoundary = san.lastIndexOf(',');
  if (lastBoundary > 0) san = san.slice(0, lastBoundary);
  return san;
}

function classifyTcpError(err) {
  const code = err && err.code;
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'ECONNRESET')   return 'reset';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EHOSTDOWN') return 'unreachable';
  return 'error';
}

// Walks the issuerCertificate links that getPeerCertificate(true) returns.
// Three termination guards, all load-bearing:
//   - the ROOT's issuerCertificate points at ITSELF, so following links without
//     a self-reference check spins forever on every well-formed chain
//   - a malformed or hostile chain could cycle between two certs, which the
//     self-check alone would not catch — hence the visited set
//   - the depth cap is the backstop if both of the above are somehow evaded
//
// Returns plain serialisable data; classification of that data lives in
// src/lib/certChain.js where it is unit tested.
function walkCertChain(leaf) {
  const links = [];
  const seen  = new Set();
  let node = leaf;

  while (node && typeof node === 'object' && links.length < SSL_CHAIN_MAX_DEPTH) {
    const key = node.fingerprint256 || node.fingerprint || `${node.serialNumber}|${node.subject && node.subject.CN}`;
    if (seen.has(key)) break;
    seen.add(key);

    const subjectCN = (node.subject && node.subject.CN) || null;
    const issuerCN  = (node.issuer  && node.issuer.CN)  || null;
    links.push({
      subjectCN,
      issuerCN,
      validFrom:      node.valid_from ?? null,
      validTo:        node.valid_to   ?? null,
      serialNumber:   node.serialNumber   ?? null,
      fingerprint256: node.fingerprint256 ?? null,
      selfIssued:     !!(subjectCN && issuerCN && subjectCN === issuerCN),
    });

    const next = node.issuerCertificate;
    if (!next || next === node) break;   // root self-reference
    node = next;
  }

  return links;
}

/**
 * Open one TLS connection and report what the server presented.
 * Resolves (never rejects) with either an ok:true payload or an ok:false
 * {status, error} so the renderer has a single shape to handle.
 */
function inspectCertificate({ host, port, extended } = {}) {
  const portInt      = parseInt(port, 10);
  const wantExtended = extended === true;

  return new Promise((resolve) => {
    let settled      = false;
    let socket       = null;
    let tlsSocket    = null;
    let overallTimer = null;
    let ocspStapled  = false;
    let ocspResponse = null;   // raw DER, kept only for the duration of the call

    function done(payload) {
      if (settled) return;
      settled = true;
      if (overallTimer) clearTimeout(overallTimer);
      try { if (tlsSocket) tlsSocket.destroy(); } catch {}
      try { if (socket)    socket.destroy();    } catch {}
      resolve(payload);
    }

    // dns.lookup() cannot be cancelled and a TLS handshake can stall without
    // either socket timeout firing, so one outer deadline covers the whole
    // operation regardless of which phase is stuck.
    overallTimer = setTimeout(() => {
      done({ ok: false, status: 'timeout', error: 'Inspection timed out.' });
    }, SSL_INSPECT_TIMEOUT_MS);

    dns.lookup(host, (dnsErr, address) => {
      if (settled) return;
      if (dnsErr) { done({ ok: false, status: 'dns-error', error: dnsErr.message }); return; }

      socket = new net.Socket();
      socket.setTimeout(SSL_INSPECT_TIMEOUT_MS);
      socket.on('timeout', () => done({ ok: false, status: 'timeout', error: 'Connection timed out.' }));
      socket.on('error',   (err) => done({ ok: false, status: classifyTcpError(err), error: err.message }));

      socket.on('connect', () => {
        if (settled) return;
        // Disarm the raw socket's timeout before handing the same connection to
        // TLS, so it cannot fire mid-handshake alongside the TLS timeout.
        socket.setTimeout(0);

        const opts = { socket, servername: host, rejectUnauthorized: false };
        // requestOCSP has to be set at connect time — a stapled response cannot
        // be read back off a socket that never asked for one.
        if (wantExtended) opts.requestOCSP = true;

        try {
          tlsSocket = tls.connect(opts);
        } catch (e) {
          done({ ok: false, status: 'tls-error', error: e.message });
          return;
        }

        // Must be attached before the handshake completes — the response
        // arrives during the handshake, not after it.
        //
        // The event firing does NOT mean a staple was received: Node emits it
        // with `null` whenever requestOCSP was set and the server stapled
        // nothing. Treating the event alone as proof reported every host as
        // stapled, including ones that staple nothing at all. Only a non-empty
        // Buffer counts.
        if (wantExtended) {
          tlsSocket.on('OCSPResponse', (response) => {
            if (Buffer.isBuffer(response) && response.length > 0) {
              ocspStapled = true;
              ocspResponse = response;
            }
          });
        }

        tlsSocket.setTimeout(SSL_INSPECT_TIMEOUT_MS);
        tlsSocket.on('timeout', () => done({ ok: false, status: 'tls-timeout', error: 'TLS handshake timed out.' }));
        tlsSocket.on('error',   (e) => done({ ok: false, status: 'tls-error', error: e.message }));

        tlsSocket.once('secureConnect', () => {
          if (settled) return;
          try {
            const cert = tlsSocket.getPeerCertificate(wantExtended);
            if (!cert || !cert.valid_to) {
              done({
                ok: false, status: 'no-cert',
                error: 'The server completed a TLS handshake but presented no certificate.',
              });
              return;
            }

            const validToMs = Date.parse(cert.valid_to);
            const payload = {
              ok: true,
              host,
              port: portInt,
              protocol: (() => { try { return tlsSocket.getProtocol() || null; } catch { return null; } })(),
              cert: {
                subjectCN:      cert.subject?.CN ?? null,
                issuerCN:       cert.issuer?.CN  ?? null,
                issuerO:        cert.issuer?.O   ?? null,
                validFrom:      cert.valid_from  ?? null,
                validTo:        cert.valid_to,
                daysRemaining:  isNaN(validToMs) ? null : Math.floor((validToMs - Date.now()) / 86400000),
                subjectAltName: capSanString(cert.subjectaltname),
                serialNumber:   cert.serialNumber   ?? null,
                fingerprint256: cert.fingerprint256 ?? null,
              },
              extended: null,
            };

            if (wantExtended) {
              let hostnameError = null;
              try {
                const idErr = tls.checkServerIdentity(host, cert);
                hostnameError = idErr ? idErr.message : null;
              } catch (e) {
                hostnameError = e.message;
              }

              let cipher = null;
              try {
                const c = tlsSocket.getCipher();
                if (c) cipher = { name: c.name ?? null, standardName: c.standardName ?? null, version: c.version ?? null };
              } catch {}

              payload.extended = {
                authorized:         tlsSocket.authorized === true,
                authorizationError: tlsSocket.authorizationError ? String(tlsSocket.authorizationError) : null,
                chain:              walkCertChain(cert),
                hostnameError,
                cipher,
                ocspStapled,
              };
            }

            done(payload);
          } catch (e) {
            done({ ok: false, status: 'error', error: e.message });
          }
        });
      });

      socket.connect(portInt, address);
    });
  });
}

module.exports = { inspectCertificate, walkCertChain, capSanString, classifyTcpError, SSL_INSPECT_TIMEOUT_MS };
