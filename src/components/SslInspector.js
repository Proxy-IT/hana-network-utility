import React, { useState } from 'react';
import Instructions from './Instructions';
import ExportBar from './ExportBar';
import { classifyCertExpiry } from '../utils/certExpiry';
import { buildFindings, classifyChain } from '../lib/certChain';
import {
  countCertReminders, exportCertRemindersIcs,
  exportSslTxt, exportSslCsv,
} from '../utils/export';

const isBrowser = !window.electronAPI;

const INSTRUCTIONS = {
  title: 'How to use SSL Inspector',
  items: [
    { label: 'Enter a host and port', detail: 'The service whose certificate you want to check. Port defaults to 443; use 8443, 993, or whatever the service actually listens on.', example: 'example.com : 443' },
    { label: 'Press Inspect', detail: 'Hana opens one TLS handshake and reads the certificate the server presents — issuer, expiry, alternative names, serial, fingerprint, and the protocol version that was negotiated.' },
    { label: 'Tick "Inspect TLS" for the full check', detail: 'Adds chain completeness, trust validation, hostname matching, cipher suite, and OCSP stapling. These ride the same handshake — no extra connections are made. Off by default, and it resets each time you open the module.' },
    { label: 'Read the findings', detail: 'Green passed, red failed, grey is informational. The rows are related: an incomplete chain is usually the reason trust failed, so read them together rather than in isolation.' },
    { label: 'Export calendar reminders', detail: 'Adds all-day reminders at 45, 30, 10, and 3 days before the certificate expires to Outlook, Google Calendar, or any calendar that reads .ics files.' },
  ],
  notes: 'Hana connects even when a certificate is invalid, expired, or self-signed — otherwise it could not show you what is wrong with it. Trust is reported as a finding, never enforced. Revocation is not checked live; that would require contacting a third party, which Hana does not do.',
};

const DEMO_RESULT = {
  ok: true,
  host: 'demo.example.com',
  port: 443,
  protocol: 'TLSv1.3',
  cert: {
    subjectCN: 'demo.example.com',
    issuerCN: 'Demo Certificate Authority',
    issuerO: 'Demo Trust Services',
    validFrom: 'Jun  1 00:00:00 2026 GMT',
    validTo: 'Dec  4 23:59:00 2026 GMT',
    daysRemaining: 84,
    subjectAltName: 'DNS:demo.example.com, DNS:www.demo.example.com',
    serialNumber: '04A3F91C7B2E5D8016FA',
    fingerprint256: 'A1:B2:C3:D4:E5:F6:07:18:29:3A:4B:5C:6D:7E:8F:90:A1:B2:C3:D4:E5:F6:07:18:29:3A:4B:5C:6D:7E:8F:90',
  },
  extended: null,
};

const DEMO_EXTENDED = {
  authorized: true,
  authorizationError: null,
  chain: [
    { subjectCN: 'demo.example.com',          issuerCN: 'Demo Certificate Authority', validTo: 'Dec  4 23:59:00 2026 GMT', serialNumber: '04A3F91C7B2E5D8016FA', selfIssued: false },
    { subjectCN: 'Demo Certificate Authority', issuerCN: 'Demo Root CA',               validTo: 'Sep 15 16:00:00 2030 GMT', serialNumber: '91B7C2E40A5F',         selfIssued: false },
    { subjectCN: 'Demo Root CA',               issuerCN: 'Demo Root CA',               validTo: 'Jun  4 11:04:38 2035 GMT', serialNumber: '8210CFB0D2',           selfIssued: true  },
  ],
  hostnameError: null,
  cipher: { name: 'TLS_AES_256_GCM_SHA384', standardName: 'TLS_AES_256_GCM_SHA384', version: 'TLSv1.3' },
  ocspStapled: true,
};

const STATUS_ICON = { pass: '✓', fail: '✗', info: 'ℹ' };
const STATUS_COLOR = { pass: 'var(--green)', fail: 'var(--red)', info: 'var(--text-muted)' };

// Numbered when there is more than one intermediate — otherwise a four-link
// chain renders two identical "Intermediate" tabs with nothing to tell them apart.
function chainRole(index, total) {
  if (index === 0) return 'Leaf';
  if (index === total - 1) return 'Root';
  return total > 3 ? `Intermediate ${index}` : 'Intermediate';
}

function expiryLabel(days) {
  if (days == null) return '—';
  if (days < 0) return 'Expired';
  return `${days} day${days === 1 ? '' : 's'}`;
}

function expirySub(days, validTo) {
  if (days != null && days < 0) {
    const ago = -days;
    return `${ago} day${ago === 1 ? '' : 's'} ago · ${validTo || ''}`;
  }
  return validTo || '';
}

export default function SslInspector() {
  const [host, setHost]         = useState('');
  const [port, setPort]         = useState('443');
  // Deliberately not sticky: requestOCSP has to be set before connecting, so
  // this is a real connection-shaping choice rather than a display toggle. It
  // resets whenever the module is reopened.
  const [extended, setExtended] = useState(false);
  const [running, setRunning]   = useState(false);
  const [result, setResult]     = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [queried, setQueried]   = useState(null);
  const [chainIdx, setChainIdx] = useState(0);
  const [icsNote, setIcsNote]   = useState(null);

  function clearAll() {
    setResult(null); setErrorMsg(null); setQueried(null); setHost('');
    setChainIdx(0); setIcsNote(null);
  }

  function validateInputs() {
    const h = host.trim();
    if (!h) return 'Please enter a hostname or IP address.';
    if (h.length > 253) return 'Hostname is too long (max 253 characters).';
    if (!/^[a-zA-Z0-9._:-]+$/.test(h)) return `"${h}" is not a valid hostname or IP address.`;
    const p = parseInt(port, 10);
    if (isNaN(p) || p < 1 || p > 65535) return 'Port must be a number between 1 and 65535.';
    return null;
  }

  async function runInspect() {
    const ve = validateInputs();
    if (ve) { setErrorMsg(ve); setResult(null); return; }

    setRunning(true); setErrorMsg(null); setResult(null); setChainIdx(0); setIcsNote(null);
    const q = { host: host.trim(), port: parseInt(port, 10), extended };
    setQueried(q);

    if (isBrowser) {
      await new Promise(r => setTimeout(r, 700));
      setResult({ ...DEMO_RESULT, host: q.host, port: q.port, extended: extended ? DEMO_EXTENDED : null });
      setRunning(false);
      return;
    }

    try {
      const res = await window.electronAPI.sslInspect(q);
      if (!res || !res.ok) {
        setErrorMsg(
          res && res.status === 'no-cert'
            ? res.error
            : res && res.error
              ? `${res.error}${res.status && res.status !== 'error' ? ` (${res.status})` : ''}`
              : 'Inspection failed.',
        );
      } else {
        setResult(res);
      }
    } catch (e) {
      setErrorMsg(e.message);
    }
    setRunning(false);
  }

  function exportReminders() {
    const r = exportCertRemindersIcs({
      host:               result.host,
      certValidTo:        result.cert.validTo,
      certSubjectCN:      result.cert.subjectCN,
      certIssuerCN:       result.cert.issuerCN,
      certSubjectAltName: result.cert.subjectAltName,
    });
    if (!r || r.count === 0) {
      setIcsNote(
        r && r.reason === 'unparseable'
          ? 'Certificate expiry date couldn’t be read, so no reminders were created.'
          : 'This certificate is now too close to expiry to schedule reminders — renew it instead.',
      );
    } else {
      setIcsNote(null);
    }
  }

  const cert      = result ? result.cert : null;
  const certInfo  = cert ? classifyCertExpiry(cert.daysRemaining) : null;
  const findings  = result ? buildFindings(result.extended) : [];
  const chain     = result && result.extended ? result.extended.chain || [] : [];
  const chainInfo = chain.length ? classifyChain(chain, result.extended.authorizationError) : null;
  const reminders = cert ? countCertReminders({ certValidTo: cert.validTo }) : null;
  const sans      = cert && cert.subjectAltName
    ? cert.subjectAltName.split(/,\s*(?=[A-Za-z][A-Za-z0-9 .-]*:)/).map(s => s.trim()).filter(Boolean)
    : [];

  return (
    <div style={s.wrap}>
      <h2 style={s.title}>SSL Inspector</h2>
      <p style={s.sub}>Inspect a TLS certificate — expiry, issuer, names, and correctness</p>

      <Instructions {...INSTRUCTIONS} />

      <div style={s.controls}>
        <div style={s.fg}>
          <label style={s.label}>HOSTNAME / IP</label>
          <input style={{ ...s.input, width: 300 }} value={host}
            onChange={e => setHost(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && !running && runInspect()}
            placeholder="e.g. example.com"
            spellCheck={false} disabled={running} />
        </div>

        <div style={s.fg}>
          <label style={s.label}>PORT</label>
          <input style={{ ...s.input, width: 90 }} value={port}
            onChange={e => setPort(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && !running && runInspect()}
            spellCheck={false} disabled={running} />
        </div>

        <div style={s.fg}>
          <label style={s.label}>FULL CHECK</label>
          <label style={s.checkRow} title="Adds chain, trust, hostname, cipher and OCSP checks to the same handshake">
            <input type="checkbox" checked={extended} disabled={running}
              onChange={e => setExtended(e.target.checked)} style={s.checkbox} />
            <span style={s.checkText}>Inspect TLS</span>
          </label>
        </div>

        <button style={{ ...s.btn, ...(running ? s.btnOff : {}), alignSelf: 'flex-end' }}
          onClick={runInspect} disabled={running}>
          {running ? <><span style={s.spinner} /> Inspecting…</> : '⛨  Inspect'}
        </button>
      </div>

      {errorMsg && (
        <div style={s.errorBanner}>
          <span style={s.errorBannerIcon}>⚠</span>
          <span style={s.errorBannerMsg}>{errorMsg}</span>
          <button style={s.errorBannerClose} onClick={() => setErrorMsg(null)}>✕</button>
        </div>
      )}

      {queried && result && (
        <div style={s.queryMeta}>
          <span style={s.metaItem}><span style={s.metaLabel}>TARGET</span><span style={s.metaVal}>{result.host}:{result.port}</span></span>
          <span style={s.metaDot}>·</span>
          <span style={s.metaItem}><span style={s.metaLabel}>PROTOCOL</span><span style={s.metaVal}>{result.protocol || '—'}</span></span>
        </div>
      )}

      {result && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <ExportBar
            disabled={false}
            onExportTxt={() => exportSslTxt(result)}
            onExportCsv={() => exportSslCsv(result)}
          />
          {reminders && reminders.count > 0 && (
            <button style={s.icsBtn}
              title={`Adds ${reminders.count} all-day reminder${reminders.count === 1 ? '' : 's'} (${reminders.leadDays.join(', ')} days before expiry) to your calendar`}
              onClick={exportReminders}>
              ▦ Calendar reminders ({reminders.count})
            </button>
          )}
          {reminders && reminders.reason === 'expired' && (
            <span style={s.icsUrgent}>⚠ Certificate has already expired — renew now.</span>
          )}
          {reminders && reminders.reason === 'too-soon' && (
            <span style={s.icsUrgent}>⚠ Expires too soon to schedule reminders — renew now.</span>
          )}
          {reminders && reminders.reason === 'unparseable' && (
            <span style={s.icsNote}>Certificate expiry date couldn’t be read.</span>
          )}
          {icsNote && <span style={s.icsNote}>{icsNote}</span>}
          <button style={s.clearBtn} onClick={clearAll}>✕ Clear</button>
        </div>
      )}

      {result && (
        <div style={s.statRow}>
          <StatCard label="Expires" value={expiryLabel(cert.daysRemaining)}
            sub={expirySub(cert.daysRemaining, cert.validTo)} color={certInfo ? certInfo.color : 'var(--text-primary)'} badge={certInfo ? certInfo.tier : null} />
          <StatCard label="Issued By" value={cert.issuerCN || cert.issuerO || '—'} sub={cert.issuerO && cert.issuerCN ? cert.issuerO : ''} />
          <StatCard label="Protocol" value={result.protocol || '—'} />
        </div>
      )}

      {result && result.extended && findings.length > 0 && (
        <div style={s.section}>
          <span style={s.sectionLabel}>FINDINGS</span>
          <div style={s.table}>
            {findings.map(f => (
              <div key={f.id} style={s.findingRow}>
                <span style={{ ...s.findingIcon, color: STATUS_COLOR[f.status] }}>{STATUS_ICON[f.status]}</span>
                <span style={s.findingLabel}>{f.label}</span>
                <span style={{ ...s.findingDetail, color: f.status === 'fail' ? 'var(--red)' : 'var(--text-primary)' }}>{f.detail}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {result && !result.extended && (
        <div style={s.hintRow}>
          Tick <strong style={{ color: 'var(--cyan)' }}>Inspect TLS</strong> and inspect again for chain, trust, hostname, cipher and OCSP checks.
        </div>
      )}

      {result && (
        <div style={s.section}>
          <span style={s.sectionLabel}>CERTIFICATE</span>
          <div style={s.table}>
            <DetailRow label="Subject"     value={cert.subjectCN} />
            <DetailRow label="Issuer"      value={cert.issuerCN} />
            <DetailRow label="Valid From"  value={cert.validFrom} />
            <DetailRow label="Valid To"    value={cert.validTo} />
            <DetailRow label="Serial"      value={cert.serialNumber} mono />
            <DetailRow label="SHA-256"     value={cert.fingerprint256} mono wrap />
          </div>
        </div>
      )}

      {sans.length > 0 && (
        <div style={s.section}>
          <span style={s.sectionLabel}>SUBJECT ALTERNATIVE NAMES ({sans.length})</span>
          <div style={s.sanWrap}>
            {sans.map((n, i) => <span key={i} style={s.sanChip}>{n}</span>)}
          </div>
        </div>
      )}

      {chain.length > 0 && (
        <div style={s.section}>
          <div style={s.sectionRow}>
            <span style={s.sectionLabel}>CHAIN ({chain.length})</span>
            {chainInfo && <span style={s.chainSummary}>{chainInfo.label}</span>}
          </div>
          <div style={s.chainTabs}>
            {chain.map((link, i) => (
              <button key={i} onClick={() => setChainIdx(i)}
                style={{ ...s.chainTab, ...(chainIdx === i ? s.chainTabActive : {}) }}>
                {chainRole(i, chain.length)}
              </button>
            ))}
          </div>
          <div style={s.table}>
            <DetailRow label="Subject"  value={chain[chainIdx]?.subjectCN} />
            <DetailRow label="Issuer"   value={chain[chainIdx]?.issuerCN} />
            <DetailRow label="Valid To" value={chain[chainIdx]?.validTo} />
            <DetailRow label="Serial"   value={chain[chainIdx]?.serialNumber} mono />
          </div>
        </div>
      )}

      {!result && !running && !errorMsg && (
        <div style={s.placeholder}>Enter a host and press Inspect to read its certificate</div>
      )}
    </div>
  );
}

function DetailRow({ label, value, mono, wrap }) {
  return (
    <div style={s.row}>
      <span style={s.rowLabel}>{label}</span>
      <span style={{
        ...s.rowValue,
        fontFamily: mono ? 'JetBrains Mono, monospace' : 'Inter, sans-serif',
        fontSize: mono ? 11 : 12,
        wordBreak: wrap ? 'break-all' : 'normal',
      }}>{value || '—'}</span>
    </div>
  );
}

// Local to this module, matching PingTool / PortScanner / SubnetSweep / TcpPing,
// each of which defines its own. Consolidating all five belongs with the 2.0 CSS
// extraction, not in a release that is already introducing a new module.
function StatCard({ label, value, sub, color, badge }) {
  return (
    <div style={s.statCard}>
      <div style={s.statLabel}>{label}</div>
      <div style={{ ...s.statValue, color: color || 'var(--text-primary)' }}>{value}</div>
      {badge && <div style={{ ...s.statBadge, color: color, background: `color-mix(in srgb, ${color || 'var(--text-muted)'} 9.412%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 26.667%, transparent)` }}>{badge}</div>}
      {sub && <div style={s.statSub}>{sub}</div>}
    </div>
  );
}

const s = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 18, animation: 'fadeIn 0.2s ease' },
  title: { fontSize: 22, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 },
  sub: { color: 'var(--text-muted)', fontSize: 13, marginBottom: 4 },
  controls: { display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', background: 'var(--bg-panel)', border: '1px solid var(--border)', borderRadius: 8, padding: '16px 20px' },
  fg: { display: 'flex', flexDirection: 'column', gap: 6 },
  label: { fontSize: 10, fontWeight: 500, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.1em' },
  input: { background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-primary)', fontFamily: 'JetBrains Mono, monospace', fontSize: 13, padding: '8px 12px', outline: 'none' },
  checkRow: { display: 'flex', alignItems: 'center', gap: 8, background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 6, padding: '8px 12px', cursor: 'pointer' },
  checkbox: { accentColor: 'var(--cyan)', cursor: 'pointer', width: 14, height: 14 },
  checkText: { fontSize: 12, color: 'var(--text-primary)', whiteSpace: 'nowrap' },
  btn: { background: 'rgba(var(--cyan-rgb), 0.1)', border: '1px solid rgba(var(--cyan-rgb), 0.3)', color: 'var(--cyan)', borderRadius: 6, padding: '8px 20px', fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: 'Inter, sans-serif', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6 },
  btnOff: { opacity: 0.5, cursor: 'not-allowed' },
  spinner: { width: 10, height: 10, borderRadius: '50%', border: '2px solid rgba(var(--cyan-rgb), 0.3)', borderTopColor: 'var(--cyan)', display: 'inline-block', animation: 'spin 0.7s linear infinite' },
  queryMeta: { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', background: 'var(--bg-deep)', border: '1px solid var(--border)', borderRadius: 6 },
  metaItem: { display: 'flex', alignItems: 'center', gap: 6 },
  metaLabel: { fontSize: 9, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.1em' },
  metaVal: { fontSize: 11, color: 'var(--cyan)', fontFamily: 'JetBrains Mono, monospace' },
  metaDot: { color: 'var(--border)', fontSize: 16 },
  statRow: { display: 'flex', gap: 12, flexWrap: 'wrap' },
  statCard: { flex: '1 1 160px', background: 'var(--bg-panel)', border: '1px solid var(--border)', borderRadius: 8, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 4 },
  statLabel: { fontSize: 10, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.1em' },
  statValue: { fontSize: 18, fontWeight: 600, fontFamily: 'JetBrains Mono, monospace' },
  statBadge: { alignSelf: 'flex-start', padding: '2px 7px', borderRadius: 4, fontSize: 10, fontWeight: 600 },
  statSub: { fontSize: 10, color: 'var(--text-faint)', fontFamily: 'JetBrains Mono, monospace' },
  section: { display: 'flex', flexDirection: 'column', gap: 8 },
  sectionRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
  sectionLabel: { fontSize: 10, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.1em' },
  chainSummary: { fontSize: 11, color: 'var(--text-muted)' },
  table: { background: 'var(--bg-deep)', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' },
  row: { display: 'flex', gap: 12, padding: '9px 16px', borderBottom: '1px solid rgba(var(--border-rgb), 0.5)', alignItems: 'baseline' },
  rowLabel: { width: 110, flexShrink: 0, fontSize: 10, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.08em' },
  rowValue: { flex: 1, color: 'var(--text-primary)' },
  findingRow: { display: 'flex', gap: 12, padding: '10px 16px', borderBottom: '1px solid rgba(var(--border-rgb), 0.5)', alignItems: 'baseline' },
  findingIcon: { width: 14, flexShrink: 0, fontSize: 13, fontWeight: 700 },
  findingLabel: { width: 90, flexShrink: 0, fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 },
  findingDetail: { flex: 1, fontSize: 12 },
  hintRow: { fontSize: 12, color: 'var(--text-muted)', padding: '10px 14px', background: 'var(--bg-deep)', border: '1px dashed var(--border)', borderRadius: 6 },
  sanWrap: { display: 'flex', flexWrap: 'wrap', gap: 6, background: 'var(--bg-deep)', border: '1px solid var(--border)', borderRadius: 8, padding: '12px 14px' },
  sanChip: { padding: '3px 9px', borderRadius: 4, fontSize: 11, fontFamily: 'JetBrains Mono, monospace', background: 'rgba(var(--cyan-rgb), 0.08)', color: 'var(--cyan)', border: '1px solid rgba(var(--cyan-rgb), 0.2)' },
  chainTabs: { display: 'flex', borderRadius: 6, overflow: 'hidden', border: '1px solid var(--border)', alignSelf: 'flex-start' },
  chainTab: { background: 'var(--bg-input)', border: 'none', color: 'var(--text-muted)', padding: '7px 16px', fontSize: 12, cursor: 'pointer', fontFamily: 'Inter, sans-serif', fontWeight: 500, whiteSpace: 'nowrap' },
  chainTabActive: { background: 'rgba(var(--cyan-rgb), 0.12)', color: 'var(--cyan)' },
  icsBtn: { background: 'rgba(var(--cyan-rgb), 0.08)', border: '1px solid rgba(var(--cyan-rgb), 0.25)', color: 'var(--cyan)', borderRadius: 6, padding: '6px 14px', fontSize: 11, fontWeight: 500, cursor: 'pointer', fontFamily: 'Inter, sans-serif', whiteSpace: 'nowrap' },
  icsUrgent: { fontSize: 11, color: 'var(--red)', fontFamily: 'JetBrains Mono, monospace' },
  icsNote: { fontSize: 11, color: 'var(--text-muted)', fontFamily: 'JetBrains Mono, monospace' },
  clearBtn: { background: 'rgba(var(--red-rgb), 0.08)', border: '1px solid rgba(var(--red-rgb), 0.25)', color: 'var(--red)', borderRadius: 6, padding: '6px 14px', fontSize: 11, fontWeight: 500, cursor: 'pointer', fontFamily: 'Inter, sans-serif', whiteSpace: 'nowrap' },
  placeholder: { textAlign: 'center', color: 'var(--text-faint)', padding: '60px 0', fontFamily: 'JetBrains Mono, monospace', fontSize: 12 },
  errorBanner: { display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', background: 'rgba(var(--red-rgb), 0.08)', border: '1px solid rgba(var(--red-rgb), 0.3)', borderRadius: 8, animation: 'fadeIn 0.2s ease' },
  errorBannerIcon: { fontSize: 16, color: 'var(--red)', flexShrink: 0 },
  errorBannerMsg: { flex: 1, fontSize: 12, color: 'var(--red)', fontFamily: 'JetBrains Mono, monospace' },
  errorBannerClose: { background: 'transparent', border: 'none', color: 'var(--red)', cursor: 'pointer', fontSize: 14, padding: '0 4px', fontFamily: 'Inter, sans-serif' },
};
