import React, { useEffect, useMemo } from 'react';
import { intToIp, parseCidrNotation, sortSweepResults } from '../utils/subnet';
import { exportSweepTxt, exportSweepCsv } from '../utils/export';
import Instructions from './Instructions';
import ExportBar from './ExportBar';

const isBrowser = !window.electronAPI;

// Strict base IP validator — must be exactly 3 octets of 0-255, no extra chars
function validateBaseIp(ip) {
  if (!ip || typeof ip !== 'string') return false;
  const trimmed = ip.trim();
  // Must match exactly X.X.X with no trailing dot or extra content
  const parts = trimmed.split('.');
  if (parts.length !== 3) return false;
  return parts.every(p => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = parseInt(p, 10);
    return n >= 0 && n <= 255;
  });
}

// ── Default state — exported so App.js can initialise it ─────────────────────
export const defaultSweepState = {
  baseIp:       '192.168.1',
  start:        '1',
  end:          '50',
  cidr:         '192.168.1.0/24',
  mode:         'cidr',    // 'range' or 'cidr' — CIDR is the default; better usability for most subnet sweeps
  running:      false,
  results:      [],
  done:         false,
  progress:     0,
  displayLimit: 254,       // show first 254 results, expand on demand
  liveOnly:     false,     // viewing preference, not a per-sweep cursor — does not reset on new sweep
  sweepError:   null,
};

// CIDR utilities are imported from utils/subnet.js (see import at top of file).
// ipToInt/intToIp/parseCidr used to be defined locally here as duplicates of
// the shared versions — extracted during the v1.8.0 migration so this logic
// is shared and unit-testable. Behavior is unchanged; only the location moved.

const INSTRUCTIONS = {
  title: 'How to use Subnet Sweep',
  items: [
    { label: 'Enter the Base IP — the first three octets of your subnet', detail: 'An IP address has four sections (octets) separated by dots. Enter only the first three here. This defines which subnet you are scanning.', example: '192.168.1' },
    { label: 'Set the FROM value — the last octet to start scanning from', detail: 'This is the fourth octet of the first IP address you want to check. Valid values are 1 through 254.', example: '1  →  scans from 192.168.1.1' },
    { label: 'Set the TO value — the last octet to stop scanning at', detail: 'This is the fourth octet of the last IP address you want to check. Must be greater than or equal to FROM. To scan a full subnet use 1 to 254.', example: '50  →  scans up to 192.168.1.50' },
    { label: 'Press Start Sweep', detail: 'The tool sends a ping to each IP in the range and reports which hosts respond. Results appear as they come in — green for live, gray for no response.' },
    { label: 'Export your results', detail: 'Use the Export bar to save results as a formatted text report or CSV spreadsheet once the sweep is complete.' },
  ],
  notes: 'Tip: If you expect more live hosts than shown, check that ICMP ping is not blocked by Windows Firewall or endpoint security software on the target machines.',
};

function generateFakeSweep(s, e) {
  const alive = new Set();
  for (let i = s; i <= e; i++) { if (Math.random() < 0.25) alive.add(i); }
  return alive;
}

export default function SubnetSweep({ state, setState }) {
  const { baseIp, start, end, cidr, mode, running, results, done, progress, displayLimit, liveOnly, sweepError } = state;

  // Stop the sweep and detach listeners when the module unmounts, i.e. the user
  // switches away mid-sweep. Without this the sweep keeps running in the main
  // process with nothing on screen to show it — measured at 30 concurrent ping
  // processes and still climbing after leaving. This state is held by App.js and
  // survives the unmount, so `running` is reset explicitly too, or the module
  // comes back claiming to be scanning.
  useEffect(() => () => {
    if (window.electronAPI) {
      window.electronAPI.stopSubnetSweep();
      window.electronAPI.removeSweepListeners();
    }
    setState(prev => (prev.running ? { ...prev, running: false } : prev));
  }, [setState]);

  function set(patch) { setState(prev => ({ ...prev, ...patch })); }
  function setBaseIp(v)   { setState(prev => ({ ...prev, baseIp:   typeof v === 'function' ? v(prev.baseIp)   : v })); }
  function setStart(v)    { setState(prev => ({ ...prev, start:    typeof v === 'function' ? v(prev.start)    : v })); }
  function setEnd(v)      { setState(prev => ({ ...prev, end:      typeof v === 'function' ? v(prev.end)      : v })); }
  function setRunning(v)  { setState(prev => ({ ...prev, running:  typeof v === 'function' ? v(prev.running)  : v })); }
  function setResults(v)  { setState(prev => ({ ...prev, results:  typeof v === 'function' ? v(prev.results)  : v })); }
  function setDone(v)     { setState(prev => ({ ...prev, done:     typeof v === 'function' ? v(prev.done)     : v })); }
  function setProgress(v)     { setState(prev => ({ ...prev, progress:     typeof v === 'function' ? v(prev.progress)     : v })); }
  function setDisplayLimit(v) { setState(prev => ({ ...prev, displayLimit: typeof v === 'function' ? v(prev.displayLimit) : v })); }
  function setCidr(v)     { setState(prev => ({ ...prev, cidr:     typeof v === 'function' ? v(prev.cidr)     : v })); }
  function setMode(v)     { setState(prev => ({ ...prev, mode:     typeof v === 'function' ? v(prev.mode)     : v })); }

  function startSweep() {
    // ── Validate BEFORE setting running state so inputs never get stuck ────────
    if (mode === 'cidr') {
      const parsed = parseCidrNotation(cidr);
      if (!parsed) {
        set({ sweepError: 'Invalid CIDR notation. Please enter a valid address like 192.168.1.0/24' });
        return;
      }
      if (parsed.totalHosts > 65534) {
        set({ sweepError: 'CIDR range too large — maximum supported is /16 (65,534 hosts).' });
        return;
      }
      if (parsed.totalHosts > 1022) {
        const ok = window.confirm(
          `This will sweep ${parsed.totalHosts.toLocaleString()} hosts (${parsed.firstHost} → ${parsed.lastHost}).\n\nLarge sweeps may take several minutes and generate significant network traffic.\n\nContinue?`
        );
        if (!ok) return;
      }
    }

    setResults([]); setRunning(true); setDone(false); setProgress(0); setDisplayLimit(254); set({ sweepError: null });

    if (mode === 'cidr') {
      const parsed = parseCidrNotation(cidr);

      // Generate all IPs in the range
      const ips = [];
      for (let i = parsed.firstInt; i <= parsed.lastInt; i++) {
        ips.push(intToIp(i));
      }

      if (isBrowser) {
        sweepIpList(ips);
        return;
      }

      let completed = 0;
      const total   = ips.length;
      window.electronAPI.removeSweepListeners();
      window.electronAPI.onSweepResult(({ ip, alive }) => {
        setResults(prev => [...prev, { ip, alive }]);
        completed++;
        setProgress(Math.round((completed / total) * 100));
      });
      window.electronAPI.onSweepDone(() => {
        setRunning(false); setDone(true);
        window.electronAPI.removeSweepListeners();
      });
      window.electronAPI.onSweepError(({ message }) => {
        setRunning(false); setDone(false); set({ sweepError: message });
        window.electronAPI.removeSweepListeners();
      });
      window.electronAPI.onSweepStopped(() => {
        setRunning(false); setDone(true);
        window.electronAPI.removeSweepListeners();
      });
      window.electronAPI.startSubnetSweepList({ ips });
      return;
    }

    // ── Range mode ────────────────────────────────────────────────────────────
    const s = parseInt(start, 10);
    const e = parseInt(end, 10);
    if (isNaN(s) || isNaN(e) || s > e || s < 1 || e > 254) return;

    if (!validateBaseIp(baseIp)) {
      set({ sweepError: 'Invalid base IP address. Please enter exactly three octets (e.g. 192.168.1)' });
      return;
    }

    const total = e - s + 1;

    if (isBrowser) {
      const ips = [];
      for (let i = s; i <= e; i++) ips.push(`${baseIp}.${i}`);
      sweepIpList(ips);
      return;
    }

    let completed = 0;
    window.electronAPI.removeSweepListeners();
    window.electronAPI.onSweepResult(({ ip, alive }) => {
      setResults(prev => [...prev, { ip, alive }]);
      completed++;
      setProgress(Math.round((completed / total) * 100));
    });
    window.electronAPI.onSweepDone(() => {
      setRunning(false); setDone(true);
      window.electronAPI.removeSweepListeners();
    });
    window.electronAPI.onSweepError(({ message }) => {
      setRunning(false); setDone(false); set({ sweepError: message });
      window.electronAPI.removeSweepListeners();
    });
    window.electronAPI.onSweepStopped(() => {
      setRunning(false); setDone(true);
      window.electronAPI.removeSweepListeners();
    });
    window.electronAPI.startSubnetSweep({ baseIp: baseIp.trim(), start: s, end: e });
  }

  // ── Clear sweep ───────────────────────────────────────────────────────────
  function clearSweep() {
    setResults([]); setDone(false); setProgress(0); setDisplayLimit(254); set({ sweepError: null });
  }

  // ── Stop sweep ────────────────────────────────────────────────────────────
  function stopSweep() {
    if (isBrowser) {
      setRunning(false); setDone(true);
      return;
    }
    window.electronAPI.stopSubnetSweep();
    window.electronAPI.removeSweepListeners();
    setRunning(false); setDone(true);
  }

  // ── Browser demo sweep (works for both range and CIDR mode) ──────────────
  function sweepIpList(ips) {
    const total = ips.length;
    const delay = Math.min(40, 2000 / total);
    let i = 0;
    function drip() {
      if (i >= ips.length) { setRunning(false); setDone(true); return; }
      const alive = Math.random() < 0.15;
      setResults(prev => [...prev, { ip: ips[i], alive }]);
      setProgress(Math.round(((i + 1) / total) * 100));
      i++; setTimeout(drip, delay);
    }
    drip();
  }

  // Alive hosts bubble to the top; export always uses the full, unfiltered
  // `results` regardless of the liveOnly checkbox or displayLimit below —
  // pagination and the live-only filter are display concerns only.
  //
  // Filter BEFORE sorting (not after) so a sparse live-only view on a large
  // sweep only sorts the small remaining subset, not the full result set;
  // memoized since `results` can reach 65,534 entries (a /16 sweep) and
  // would otherwise re-sort on every unrelated re-render (typing in the
  // CIDR field, toggling Show All, etc.).
  const filtered = useMemo(() => {
    const base = liveOnly ? results.filter(r => r.alive) : results;
    return sortSweepResults(base);
  }, [results, liveOnly]);
  const visible = filtered.slice(0, displayLimit);

  const alive = results.filter(r => r.alive);
  const dead  = results.filter(r => !r.alive);
  const hostCount = Math.max(0, parseInt(end || 0) - parseInt(start || 0) + 1);

  return (
    <div style={s.wrap}>
      <h2 style={s.title}>Subnet Sweep</h2>
      <p style={s.sub}>Ping-sweep a range of IPs to discover live hosts on your network</p>

      <Instructions {...INSTRUCTIONS} />

      {/* Mode toggle */}
      <div style={s.modeRow}>
        <div style={s.modeToggle}>
          <button style={{ ...s.modeBtn, ...(mode === 'cidr' ? s.modeBtnActive : {}) }}
            onClick={() => !running && setMode('cidr')} disabled={running}>
            CIDR
          </button>
          <button style={{ ...s.modeBtn, ...(mode === 'range' ? s.modeBtnActive : {}) }}
            onClick={() => !running && setMode('range')} disabled={running}>
            Range
          </button>
        </div>
        <span style={s.modeHint}>
          {mode === 'range'
            ? 'Scan a custom range within a /24 subnet'
            : 'Scan any subnet using CIDR notation — supports /16 to /30'}
        </span>
      </div>

      {/* Controls */}
      <div style={s.controls}>
        {mode === 'range' ? (
          <>
            <div style={s.fg}>
              <label style={s.label}>BASE IP (first 3 octets)</label>
              <div style={s.inputAnnotated}>
                <input style={{ ...s.input, width:148 }} value={baseIp}
                  onChange={e => setBaseIp(e.target.value)}
                  placeholder="192.168.1" spellCheck={false} disabled={running} />
                <span style={s.dot}>.</span>
              </div>
              <span style={s.hint}>e.g. 192.168.1</span>
            </div>
        <div style={s.fg}>
          <label style={s.label}>FROM (4th octet)</label>
          <input style={{ ...s.input, width:72 }} type="number" min="1" max="254"
            value={start} onChange={e => setStart(e.target.value)} disabled={running} />
          <span style={s.hint}>1 – 254</span>
        </div>
        <div style={{ alignSelf:'center', color:'var(--text-faint)', fontSize:18, paddingTop:6 }}>→</div>
        <div style={s.fg}>
          <label style={s.label}>TO (4th octet)</label>
          <input style={{ ...s.input, width:72 }} type="number" min="1" max="254"
            value={end} onChange={e => setEnd(e.target.value)} disabled={running} />
          <span style={s.hint}>1 – 254</span>
        </div>
            <div style={{ alignSelf:'center', paddingTop:6 }}>
              <div style={s.countBadge}>{hostCount} hosts</div>
            </div>
          </>
        ) : (
          <>
            <div style={s.fg}>
              <label style={s.label}>CIDR NOTATION</label>
              <input style={{ ...s.input, width: 200 }} value={cidr}
                onChange={e => setCidr(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && !running && startSweep()}
                placeholder="e.g. 192.168.1.0/24"
                spellCheck={false} disabled={running} />
              <span style={s.hint}>supports /16 to /30</span>
            </div>
            {(() => {
              const parsed = parseCidrNotation(cidr);
              return parsed ? (
                <div style={{ alignSelf:'center', display:'flex', flexDirection:'column', gap:4, paddingTop:6 }}>
                  <div style={s.countBadge}>{parsed.totalHosts.toLocaleString()} hosts</div>
                  <span style={{ fontSize:10, color:'var(--text-faint)', fontFamily:'JetBrains Mono, monospace', textAlign:'center' }}>
                    {parsed.firstHost} → {parsed.lastHost}
                  </span>
                </div>
              ) : null;
            })()}
          </>
        )}
        {!running
          ? <button style={{ ...s.btn, alignSelf:'flex-end' }} onClick={startSweep}>
              ⊞  Start Sweep
            </button>
          : <button style={{ ...s.btn, ...s.btnStop, alignSelf:'flex-end' }} onClick={stopSweep}>
              ■  Stop Scan
            </button>
        }
      </div>

      {/* Range preview */}
      {mode === 'range' && baseIp && start && end && !running && !done && (
        <div style={s.preview}>
          Will scan <code style={s.previewCode}>{baseIp}.{start}</code>
          <span style={{ color:'var(--text-faint)', margin:'0 8px' }}>→</span>
          <code style={s.previewCode}>{baseIp}.{end}</code>
        </div>
      )}

      {sweepError && (
        <div style={s.errorBanner}>
          <span style={s.errorBannerIcon}>⚠</span>
          <span style={s.errorBannerMsg}>{sweepError}</span>
          <button style={s.errorBannerClose} onClick={() => set({ sweepError: null })}>✕</button>
        </div>
      )}

      {/* Export bar */}
      <div style={{ display:'flex', alignItems:'center', gap:10 }}>
        <ExportBar
          disabled={results.length === 0}
          onExportTxt={() => exportSweepTxt({ baseIp, start, end, cidr, mode, results })}
          onExportCsv={() => exportSweepCsv({ baseIp, start, end, cidr, mode, results })}
        />
        {results.length > 0 && !running && (
          <button style={s.clearBtn} onClick={clearSweep}>✕ Clear</button>
        )}
      </div>

      {/* Progress */}
      {(running || done) && results.length > 0 && (
        <div style={s.progressWrap}>
          <div style={s.progressTrack}>
            <div style={{ ...s.progressFill, width:`${progress}%` }} />
          </div>
          <span style={s.progressLabel}>{progress}%</span>
        </div>
      )}

      {/* Summary stats */}
      {results.length > 0 && (
        <div style={s.statsRow}>
          <StatCard label="Scanned"     value={results.length} color="var(--text-muted)" />
          <StatCard label="Live"        value={alive.length}   color="var(--green)" />
          <StatCard label="No Response" value={dead.length}    color="var(--text-faint)" />
        </div>
      )}

      {/* Results table — paginated, alive hosts bubble to the top.
          Gated on the unfiltered `results` count (not `filtered`), so the
          section — and the "Live hosts only" checkbox itself — stays visible
          even when that filter currently matches zero hosts; otherwise there
          would be no way to uncheck it once it filtered everything out. */}
      {results.length > 0 && (
        <div style={s.section}>
          <div style={s.sectionHeader}>
            <span style={s.sectionLabel}>SCAN RESULTS</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input type="checkbox" checked={liveOnly}
                  onChange={e => set({ liveOnly: e.target.checked, displayLimit: 254 })}
                  style={{ accentColor: 'var(--cyan)', cursor: 'pointer' }} />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Live hosts only</span>
              </label>
              <div style={s.legend}>
                <span style={s.legendDot('var(--green)')} />
                <span style={s.legendText}>Live</span>
                <span style={s.legendDot('var(--text-faint)')} />
                <span style={s.legendText}>No response</span>
              </div>
            </div>
          </div>
          <div style={s.resultGrid}>
            {visible.map(r => (
              <div key={r.ip} style={{ ...s.resultRow, ...(r.alive ? s.resultRowAlive : s.resultRowDead) }}>
                <span style={{ ...s.resultDot, background: r.alive ? 'var(--green)' : 'var(--border-mid)', boxShadow: r.alive ? '0 0 5px rgba(var(--green-rgb), 0.4)' : 'none' }} />
                <span style={{ ...s.resultIp, color: r.alive ? 'var(--green)' : 'var(--text-faint)' }}>
                  {r.ip}
                </span>
                <span style={{ ...s.resultStatus, color: r.alive ? 'var(--green)' : 'var(--border-mid)' }}>
                  {r.alive ? 'Live' : 'No response'}
                </span>
              </div>
            ))}
          </div>
          {filtered.length > displayLimit && (
            <div style={{ ...s.paginationBar, ...s.expandBtnBottom }}>
              <span style={s.paginationText}>
                Showing {visible.length} of {filtered.length} {liveOnly ? 'live hosts' : 'results'}
              </span>
              <button style={s.expandBtn} onClick={() => setDisplayLimit(filtered.length)}>Show All</button>
            </div>
          )}
          {displayLimit >= filtered.length && filtered.length > 254 && (
            <div style={{ ...s.paginationBar, ...s.expandBtnBottom }}>
              <span style={s.paginationText}>
                Showing all {filtered.length} {liveOnly ? 'live hosts' : 'results'}
              </span>
              <button style={s.expandBtn} onClick={() => setDisplayLimit(254)}>Show Less</button>
            </div>
          )}
        </div>
      )}

      {done && alive.length === 0 && results.length > 0 && (
        <div style={s.placeholder}>No live hosts responded in that range</div>
      )}
      {!running && results.length === 0 && !done && (
        <div style={s.placeholder}>Configure a range above and press Start Sweep</div>
      )}
    </div>
  );
}

function StatCard({ label, value, color }) {
  return (
    <div style={s.card}>
      <div style={s.cardLabel}>{label}</div>
      <div style={{ fontSize:28, fontWeight:600, fontFamily:'JetBrains Mono, monospace', color }}>{value}</div>
    </div>
  );
}

const s = {
  wrap: { display:'flex', flexDirection:'column', gap:18, animation:'fadeIn 0.2s ease' },
  title: { fontSize:22, fontWeight:600, color:'var(--text-primary)', marginBottom:4 },
  sub: { color:'var(--text-muted)', fontSize:13, marginBottom:4 },
  controls: { display:'flex', alignItems:'flex-start', gap:12, flexWrap:'wrap', background:'var(--bg-panel)', border:'1px solid var(--border)', borderRadius:8, padding:'16px 20px' },
  fg: { display:'flex', flexDirection:'column', gap:4 },
  label: { fontSize:10, fontWeight:500, color:'var(--text-faint)', textTransform:'uppercase', letterSpacing:'0.1em' },
  hint: { fontSize:10, color:'var(--text-faint)', fontFamily:'JetBrains Mono, monospace' },
  inputAnnotated: { display:'flex', alignItems:'center' },
  dot: { fontSize:18, color:'var(--cyan)', marginLeft:2, fontFamily:'JetBrains Mono, monospace', fontWeight:600 },
  input: { background:'var(--bg-input)', border:'1px solid var(--border)', borderRadius:6, color:'var(--text-primary)', fontFamily:'JetBrains Mono, monospace', fontSize:13, padding:'8px 12px', outline:'none' },
  btn: { background:'rgba(var(--cyan-rgb), 0.1)', border:'1px solid rgba(var(--cyan-rgb), 0.3)', color:'var(--cyan)', borderRadius:6, padding:'8px 20px', fontSize:13, fontWeight:500, cursor:'pointer', fontFamily:'Inter, sans-serif', whiteSpace:'nowrap' },
  btnOff: { opacity:0.5, cursor:'not-allowed' },
  btnStop: { background:'rgba(var(--red-rgb), 0.1)', border:'1px solid rgba(var(--red-rgb), 0.3)', color:'var(--red)' },
  countBadge: { background:'rgba(var(--cyan-rgb), 0.08)', border:'1px solid rgba(var(--cyan-rgb), 0.2)', borderRadius:20, padding:'4px 12px', fontSize:11, color:'var(--cyan)', fontFamily:'JetBrains Mono, monospace', whiteSpace:'nowrap' },
  preview: { fontSize:12, color:'var(--text-muted)', fontFamily:'JetBrains Mono, monospace', padding:'8px 14px', background:'var(--bg-deep)', border:'1px solid var(--border)', borderRadius:6 },
  previewCode: { color:'var(--cyan)', fontFamily:'JetBrains Mono, monospace', background:'none', border:'none', padding:0 },
  progressWrap: { display:'flex', alignItems:'center', gap:12 },
  progressTrack: { flex:1, height:4, background:'var(--bg-card)', borderRadius:2, overflow:'hidden' },
  progressFill: { height:'100%', background:'var(--cyan)', borderRadius:2, transition:'width 0.2s ease', boxShadow:'0 0 8px rgba(var(--cyan-rgb), 0.4)' },
  progressLabel: { fontSize:11, fontFamily:'JetBrains Mono, monospace', color:'var(--text-muted)', width:36 },
  statsRow: { display:'flex', gap:12 },
  card: { flex:1, background:'var(--bg-panel)', border:'1px solid var(--border)', borderRadius:8, padding:'14px 18px' },
  cardLabel: { fontSize:10, color:'var(--text-faint)', textTransform:'uppercase', letterSpacing:'0.1em', marginBottom:6 },
  section: { display:'flex', flexDirection:'column', gap:10 },
  sectionHeader: { display:'flex', alignItems:'center', justifyContent:'space-between' },
  sectionLabel: { fontSize:10, color:'var(--text-faint)', textTransform:'uppercase', letterSpacing:'0.1em' },
  legend: { display:'flex', alignItems:'center', gap:8 },
  legendDot: (color) => ({ width:7, height:7, borderRadius:'50%', background:color, display:'inline-block', flexShrink:0 }),
  legendText: { fontSize:10, color:'var(--text-faint)', fontFamily:'JetBrains Mono, monospace' },
  // Two-column grid
  resultGrid: {
    display:'grid', gridTemplateColumns:'1fr 1fr',
    gap:1, background:'var(--border)',
    border:'1px solid var(--border)', borderRadius:8, overflow:'hidden',
  },
  resultRow: {
    display:'flex', alignItems:'center', gap:10,
    padding:'8px 14px', background:'var(--bg-deep)',
    fontFamily:'JetBrains Mono, monospace', fontSize:12,
    animation:'fadeIn 0.15s ease',
  },
  resultRowAlive: { background:'rgba(var(--green-rgb), 0.03)' },
  resultRowDead:  { background:'var(--bg-deep)' },
  resultDot: { width:7, height:7, borderRadius:'50%', flexShrink:0, transition:'background 0.2s' },
  resultIp: { flex:1, fontWeight:500, fontSize:12 },
  resultStatus: { fontSize:10, textTransform:'uppercase', letterSpacing:'0.06em', flexShrink:0 },
  placeholder: { textAlign:'center', color:'var(--text-faint)', padding:'60px 0', fontFamily:'JetBrains Mono, monospace', fontSize:12 },
  errorBanner: { display:'flex', alignItems:'center', gap:10, padding:'12px 16px', background:'rgba(var(--red-rgb), 0.08)', border:'1px solid rgba(var(--red-rgb), 0.3)', borderRadius:8, animation:'fadeIn 0.2s ease' },
  errorBannerIcon: { fontSize:16, color:'var(--red)', flexShrink:0 },
  errorBannerMsg: { flex:1, fontSize:12, color:'var(--red)', fontFamily:'JetBrains Mono, monospace' },
  errorBannerClose: { background:'transparent', border:'none', color:'var(--red)', cursor:'pointer', fontSize:14, padding:'0 4px', fontFamily:'Inter, sans-serif' },
  paginationBar: { display:'flex', alignItems:'center', justifyContent:'space-between', padding:'8px 12px', background:'var(--bg-input)', border:'1px solid var(--border)', borderRadius:6 },
  paginationText: { fontSize:11, color:'var(--text-muted)', fontFamily:'JetBrains Mono, monospace' },
  expandBtn: { background:'rgba(var(--cyan-rgb), 0.08)', border:'1px solid rgba(var(--cyan-rgb), 0.2)', color:'var(--cyan)', borderRadius:5, padding:'4px 12px', fontSize:11, fontWeight:500, cursor:'pointer', fontFamily:'Inter, sans-serif', whiteSpace:'nowrap' },
  expandBtnBottom: { width:'100%', marginTop:4, padding:'8px', textAlign:'center' },
  clearBtn: { background:'rgba(var(--red-rgb), 0.08)', border:'1px solid rgba(var(--red-rgb), 0.25)', color:'var(--red)', borderRadius:6, padding:'6px 14px', fontSize:11, fontWeight:500, cursor:'pointer', fontFamily:'Inter, sans-serif', whiteSpace:'nowrap' },
  modeRow: { display:'flex', alignItems:'center', gap:14 },
  modeToggle: { display:'flex', borderRadius:6, overflow:'hidden', border:'1px solid var(--border)', flexShrink:0 },
  modeBtn: { background:'var(--bg-input)', border:'none', color:'var(--text-muted)', padding:'8px 16px', fontSize:12, cursor:'pointer', fontFamily:'Inter, sans-serif', fontWeight:500 },
  modeBtnActive: { background:'rgba(var(--cyan-rgb), 0.12)', color:'var(--cyan)' },
  modeHint: { fontSize:11, color:'var(--text-faint)', fontStyle:'italic' },
};
