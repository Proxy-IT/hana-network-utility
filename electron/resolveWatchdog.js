// ── Name-resolution watchdog ──────────────────────────────────────────────────
//
// When the gateway is up but cannot forward DNS — accepting queries and never
// answering — `ping` produces NO output for as long as the resolver retries,
// measured at around ten seconds against a black-holed server. The run is not
// stuck, but a blank, silent panel is indistinguishable from a hang.
//
// Reporting "no output for N seconds" is NOT good enough: a host that resolves
// instantly but is unreachable also produces nothing until its first "Request
// timed out", several seconds in, and blaming DNS there would be wrong.
//
// So resolution is observed directly, in parallel. The notice fires only when a
// lookup has neither succeeded nor failed by the deadline — a genuine stall. A
// lookup that fails fast is not a stall and disarms, because the command does
// its own resolution and may still succeed by other means (NetBIOS, LLMNR).
//
// This is observational only. It never gates, delays or replaces the real
// resolution performed by ping itself.

const DEFAULT_DELAY_MS = 3000;

/**
 * @param {object}   o
 * @param {string}   o.host         host as typed
 * @param {Function} o.isIpLiteral  (host) => boolean — injected so this module
 *                                  stays free of main.js's validators and can
 *                                  be unit tested under plain Node
 * @param {Function} o.onStall      called once with the notice text
 * @param {Function} [o.lookup]     dns.lookup-shaped, injectable for tests
 * @param {number}   [o.delayMs]
 * @returns {Function} disarm — safe to call repeatedly
 */
function armResolveWatchdog({ host, isIpLiteral, onStall, lookup, delayMs = DEFAULT_DELAY_MS }) {
  const h = String(host == null ? '' : host).trim();

  // An IP literal needs no resolution, so there is nothing to be slow.
  if (!h || isIpLiteral(h)) return () => {};

  let settled = false;
  const disarm = () => { settled = true; clearTimeout(timer); };

  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    onStall(`Still resolving ${h} — the DNS server may not be responding.`);
  }, delayMs);

  // Node keeps the process alive for a pending timer; this one must never be a
  // reason for the app to linger.
  if (typeof timer.unref === 'function') timer.unref();

  const doLookup = lookup || require('dns').lookup;
  try {
    doLookup(h, () => disarm());   // success OR failure both disarm
  } catch {
    disarm();
  }

  return disarm;
}

module.exports = { armResolveWatchdog, DEFAULT_DELAY_MS };
