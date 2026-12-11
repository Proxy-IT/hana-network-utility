import React, { useState, useRef, useCallback, useEffect } from 'react';
import { classifyLatency } from '../utils/latency';
import { exportMultiPingTxt, exportMultiPingCsv } from '../utils/export';
import Instructions from './Instructions';
import ExportBar from './ExportBar';

const isBrowser = !window.electronAPI;

// ── Default state — exported so App.js can initialise it ─────────────────────
export const defaultMultiPingState = {
  slots: [
    { id: 1, host: '' },
    { id: 2, host: '' },
  ],
  running: false,
  results: {},
};
const MAX_HISTORY = 20; // sparkline samples per host

// Each host is its own continuous `ping` process in the main process, tracked by
// slot id, so this cap is a UI decision rather than a backend limit. The card
// grid auto-fills, so a larger number reflows without layout changes.
const MAX_HOSTS = 10;

const INSTRUCTIONS = {
  title: 'How to use Multi-Ping',
  items: [
    {
      label: `Add up to ${MAX_HOSTS} hosts to monitor simultaneously`,
      detail: `Enter a hostname or IP address in each slot. Click "+ Add Host" to add more slots up to a maximum of ${MAX_HOSTS}.`,
      example: '192.168.1.1, 8.8.8.8, google.com',
    },
    {
      label: 'Press Start All to begin monitoring',
      detail: 'All hosts are pinged continuously and independently. Each card updates in real time as responses arrive.',
    },
    {
      label: 'Read the status cards',
      detail: 'Green means the host is responding. Red means it is down or not responding. Simple as that.',
    },
    {
      label: 'Use the sparkline for recent history',
      detail: 'The small bar chart on each card shows the last 20 ping results. Green bars are successful replies, red gaps are timeouts — giving you a quick visual history at a glance.',
    },
    {
      label: 'Monitor a reboot or failover',
      detail: 'Add all the devices you are watching, press Start All, then reboot your equipment. You can see exactly which devices come back online and when without switching windows.',
    },
  ],
  notes: 'Tip: A host showing red may still be partially reachable — some devices block ICMP ping while still passing other traffic. Use Traceroute to investigate further.',
};

let demoIntervals = {};

function makeDemoResult(host) {
  const down = Math.random() < 0.08;
  return {
    rtt: down ? null : parseFloat((5 + Math.random() * 60).toFixed(1)),
    timeout: down,
  };
}

export default function MultiPing({ state, setState }) {
  const slots   = state.slots;
  const running = state.running;
  const results = state.results;
  const procsRef = useRef({});

  function setSlots(fn)   { setState(prev => ({ ...prev, slots:   typeof fn === 'function' ? fn(prev.slots)   : fn })); }
  function setRunning(fn) { setState(prev => ({ ...prev, running: typeof fn === 'function' ? fn(prev.running) : fn })); }
  function setResults(fn) { setState(prev => ({ ...prev, results: typeof fn === 'function' ? fn(prev.results) : fn })); }

  // Clean up on unmount — stop all processes AND reset running state
  useEffect(() => {
    return () => {
      // Stop all ping processes
      Object.keys(demoIntervals).forEach(id => {
        clearInterval(demoIntervals[id]);
        delete demoIntervals[id];
      });
      if (window.electronAPI) {
        window.electronAPI.stopMultiPing({ slotId: 'all' });
        window.electronAPI.removeMultiPingListeners();
      }
      // Reset running state so UI is honest when returning
      setState(prev => ({ ...prev, running: false }));
    };
  }, [setState]);

  // The cap is enforced INSIDE the updater, against `prev`. Checking
  // `slots.length` from the render closure instead lets several clicks in one
  // React batch each read the same stale length and all append, so a fast
  // double-click could push the list past the maximum. The id is derived from
  // the list being updated for the same reason — a ref incremented here would
  // also be read stale.
  function addSlot() {
    setSlots(prev => {
      if (prev.length >= MAX_HOSTS) return prev;
      const id = prev.reduce((max, slot) => Math.max(max, slot.id), 0) + 1;
      return [...prev, { id, host: '' }];
    });
  }

  function removeSlot(id) {
    stopHost(id);
    setSlots(prev => prev.filter(s => s.id !== id));
    setResults(prev => { const n = { ...prev }; delete n[id]; return n; });
  }

  function updateHost(id, value) {
    setSlots(prev => prev.map(s => s.id === id ? { ...s, host: value } : s));
  }

  // ── Per-host result updater ───────────────────────────────────────────────
  const addResult = useCallback((id, { rtt, timeout }) => {
    setResults(prev => {
      const existing = prev[id] || {
        history: [], sent: 0, lost: 0, lastSeen: null, consecutiveLost: 0,
      };
      const history = [...existing.history, { rtt, timeout, ts: Date.now() }];
      if (history.length > MAX_HISTORY) history.shift();

      const sent     = existing.sent + 1;
      const lost     = existing.lost + (timeout ? 1 : 0);
      const lastSeen = timeout ? existing.lastSeen : new Date().toLocaleTimeString();
      const consecLost = timeout ? existing.consecutiveLost + 1 : 0;

      // Status: down if any consecutive loss, up otherwise
      const status = consecLost >= 1 ? 'down' : 'up';

      return {
        ...prev,
        [id]: { history, sent, lost, lastSeen, consecutiveLost: consecLost, status, rtt },
      };
    });
  }, []);

  // ── Start a single host ───────────────────────────────────────────────────
  function startHost(id, host) {
    if (!host.trim()) return;

    if (isBrowser) {
      demoIntervals[id] = setInterval(() => {
        addResult(id, makeDemoResult(host));
      }, 1000 + Math.random() * 200);
      return;
    }

    window.electronAPI.startMultiPing({ slotId: id, host: host.trim() });
  }

  // ── Stop a single host ────────────────────────────────────────────────────
  function stopHost(id) {
    if (isBrowser) {
      clearInterval(demoIntervals[id]);
      delete demoIntervals[id];
      return;
    }
    window.electronAPI.stopMultiPing({ slotId: id });
  }

  // ── Host validator ───────────────────────────────────────────────────────
  function isValidHostMulti(host) {
    const trimmed = (host || '').trim();
    if (!trimmed) return false;
    if (trimmed.length > 253) return false;
    return /^[a-zA-Z0-9._:\-]+$/.test(trimmed);
  }

  // ── Start / stop all ─────────────────────────────────────────────────────
  function startAll() {
    const activeSlots = slots.filter(s => s.host.trim());
    if (activeSlots.length === 0) return;

    // Pre-validate all hosts — mark invalid ones as error immediately
    const invalidSlots = activeSlots.filter(s => !isValidHostMulti(s.host));
    const validSlots   = activeSlots.filter(s => isValidHostMulti(s.host));

    // Seed error state for invalid hosts right away
    if (invalidSlots.length > 0) {
      const errorSeeds = {};
      invalidSlots.forEach(s => {
        errorSeeds[s.id] = {
          history: [], sent: 0, lost: 0, lastSeen: null, consecutiveLost: 0,
          status: 'error',
          errorMessage: '"' + s.host.trim() + '" is not a valid hostname or IP address.',
        };
      });
      setResults(prev => ({ ...prev, ...errorSeeds }));
    }

    if (validSlots.length === 0) return; // nothing valid to start

    setResults(prev => {
      const clean = {};
      validSlots.forEach(s => { clean[s.id] = undefined; });
      return { ...prev, ...clean };
    });
    setRunning(true);

    if (isBrowser) {
      validSlots.forEach(s => {
        setTimeout(() => startHost(s.id, s.host), Math.random() * 300);
      });
      return;
    }

    // Wire up shared result listener — results include slotId to route correctly
    window.electronAPI.removeMultiPingListeners();
    window.electronAPI.onMultiPingResult(({ slotId, rtt, timeout, unreachable }) => {
      addResult(slotId, { rtt: rtt ?? null, timeout: !!timeout || !!unreachable });
    });
    window.electronAPI.onMultiPingError?.(({ slotId, message }) => {
      // Mark slot as error state without crashing the whole component
      setResults(prev => ({
        ...prev,
        [slotId]: {
          ...(prev[slotId] || { history: [], sent: 0, lost: 0, lastSeen: null, consecutiveLost: 0 }),
          status: 'error',
          errorMessage: message,
        }
      }));
    });

    validSlots.forEach(s => startHost(s.id, s.host));
  }

  function stopAll(silent = false) {
    Object.keys(demoIntervals).forEach(id => {
      clearInterval(demoIntervals[id]);
      delete demoIntervals[id];
    });
    if (window.electronAPI) {
      window.electronAPI.stopMultiPing({ slotId: 'all' });
      window.electronAPI.removeMultiPingListeners();
    }
    procsRef.current = {};
    if (!silent) setRunning(false);
  }

  // Clears the accumulated results but keeps the configured host slots, so
  // you can restart the same set without retyping them.
  function clearResults() {
    setState(prev => ({ ...prev, results: {}, running: false }));
  }

  const activeSlots   = slots.filter(s => s.host.trim());
  const upCount   = activeSlots.filter(s => results[s.id]?.status === 'up').length;
  const downCount = activeSlots.filter(s => results[s.id]?.status === 'down').length;
  const hasAnyResults = Object.keys(results).length > 0;

  return (
    <div style={s.wrap}>
      <h2 style={s.title}>Multi-Ping</h2>
      <p style={s.sub}>Monitor up to {MAX_HOSTS} hosts simultaneously — see what's up and what's down at a glance</p>

      <Instructions {...INSTRUCTIONS} />

      {/* Global status bar */}
      {running && hasAnyResults && (
        <div style={s.globalBar}>
          <StatusPill count={upCount}   label="Up"   color="var(--green)" />
          <StatusPill count={downCount} label="Down" color="var(--red)" />
          <div style={{ flex: 1 }} />
          <div style={s.globalPulse}>
            <span style={s.globalDot} />
            Monitoring {activeSlots.length} host{activeSlots.length !== 1 ? 's' : ''}
          </div>
        </div>
      )}

      {/* Host input slots */}
      <div style={s.slotsWrap}>
        {slots.map((slot, idx) => (
          <div key={slot.id} style={s.slotRow}>
            <div style={s.slotNum}>{idx + 1}</div>
            <input
              style={{ ...s.slotInput, ...(running ? s.slotInputDisabled : {}) }}
              value={slot.host}
              onChange={e => updateHost(slot.id, e.target.value)}
              onKeyDown={e => e.key === 'Enter' && !running && startAll()}
              placeholder="hostname or IP address"
              spellCheck={false}
              disabled={running}
            />
            {slots.length > 1 && !running && (
              <button style={s.removeBtn} onClick={() => removeSlot(slot.id)} title="Remove">✕</button>
            )}
          </div>
        ))}

        <div style={s.slotActions}>
          {slots.length < MAX_HOSTS && !running && (
            <button style={s.addBtn} onClick={addSlot}>+ Add Host</button>
          )}
          <div style={{ flex: 1 }} />
          {!running
            ? <button style={s.startBtn} onClick={startAll}
                disabled={activeSlots.length === 0}>
                ▶  Start All
              </button>
            : <button style={{ ...s.startBtn, ...s.stopBtn }} onClick={() => stopAll()}>
                ■  Stop All
              </button>
          }
        </div>
      </div>

      {/* Export bar — reports on the slots that are actually configured, so a
          removed slot's lingering results entry never reaches the file. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <ExportBar
          disabled={!hasAnyResults}
          onExportTxt={() => exportMultiPingTxt({ slots, results })}
          onExportCsv={() => exportMultiPingCsv({ slots, results })}
        />
        {hasAnyResults && !running && (
          <button style={s.clearBtn} onClick={clearResults}>✕ Clear</button>
        )}
      </div>

      {/* Result cards */}
      {hasAnyResults && (
        <div style={s.cardsGrid}>
          {slots.filter(s => s.host.trim()).map(slot => (
            <HostCard
              key={slot.id}
              host={slot.host}
              data={results[slot.id]}
              running={running}
            />
          ))}
        </div>
      )}

      {!running && !hasAnyResults && (
        <div style={s.placeholder}>
          Enter hosts above and press Start All to begin monitoring
        </div>
      )}
    </div>
  );
}

// ── Host Card ─────────────────────────────────────────────────────────────────
function HostCard({ host, data, running }) {
  if (!data) {
    return (
      <div style={{ ...s.card, ...s.cardWaiting }}>
        <div style={s.cardHost}>{host}</div>
        <div style={s.cardWaitLabel}>
          <span style={s.waitSpinner} /> Waiting…
        </div>
      </div>
    );
  }

  // Error state — invalid host or backend rejection
  if (data.status === 'error') {
    return (
      <div style={{ ...s.card, border: '1px solid rgba(var(--red-rgb), 0.3)', background: 'rgba(var(--red-rgb), 0.04)' }}>
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:8 }}>
          <div style={{ ...s.cardHost, color:'var(--red)' }}>{host}</div>
          <span style={{ fontSize:11, fontWeight:600, color:'var(--red)', letterSpacing:'0.05em' }}>INVALID HOST</span>
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:8 }}>
          <span style={{ fontSize:16, color:'var(--red)' }}>⚠</span>
          <span style={{ fontSize:11, color:'var(--red)', fontFamily:'JetBrains Mono, monospace', lineHeight:1.5 }}>
            {data.errorMessage || 'Invalid hostname or IP address.'}
          </span>
        </div>
      </div>
    );
  }

  const { status, rtt, history, sent, lost, lastSeen, consecutiveLost } = data;
  const loss = sent > 0 ? ((lost / sent) * 100).toFixed(1) : 0;
  const latInfo = rtt ? classifyLatency(rtt) : null;

  const cardColor = status === 'up'
    ? { border: 'rgba(var(--green-rgb), 0.3)', bg: 'rgba(var(--green-rgb), 0.04)', dot: 'var(--green)', text: 'var(--green)' }
    : { border: 'rgba(var(--red-rgb), 0.3)', bg: 'rgba(var(--red-rgb), 0.04)', dot: 'var(--red)', text: 'var(--red)' };

  const statusLabel = status === 'up' ? 'Responding' : 'Not Responding';

  return (
    <div style={{
      ...s.card,
      border: `1px solid ${cardColor.border}`,
      background: cardColor.bg,
    }}>
      {/* Card header */}
      <div style={s.cardHeader}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ ...s.statusDot, background: cardColor.dot,
            boxShadow: `0 0 8px color-mix(in srgb, ${cardColor.dot} 40%, transparent)`,
            animation: status === 'up' ? 'pulse-dot 2s ease-in-out infinite' : 'none',
            transition: 'background 0.3s, box-shadow 0.3s',
          }} />
          <span style={s.cardHost}>{host}</span>
        </div>
        <span style={{ ...s.statusLabel, color: cardColor.text }}>{statusLabel}</span>
      </div>

      {/* Main RTT display */}
      <div style={s.cardMain}>
        {status === 'down'
          ? <span style={{ fontSize: 32, fontWeight: 700, color: 'var(--red)', fontFamily: 'JetBrains Mono, monospace' }}>✗ Down</span>
          : <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
              <span style={{ fontSize: 32, fontWeight: 700, color: latInfo?.color || 'var(--text-primary)', fontFamily: 'JetBrains Mono, monospace', lineHeight: 1 }}>
                {rtt != null ? rtt : '—'}
              </span>
              <span style={{ fontSize: 14, color: 'var(--text-muted)', fontFamily: 'JetBrains Mono, monospace' }}>ms</span>
              {latInfo && <span style={{ fontSize: 11, color: latInfo.color, fontWeight: 500, marginLeft: 4 }}>{latInfo.tier}</span>}
            </div>
        }
      </div>

      {/* Sparkline */}
      <Sparkline history={history} />

      {/* Footer stats */}
      <div style={s.cardFooter}>
        <div style={s.cardStat}>
          <span style={s.cardStatLabel}>Sent</span>
          <span style={s.cardStatVal}>{sent}</span>
        </div>
        <div style={s.cardStat}>
          <span style={s.cardStatLabel}>Lost</span>
          <span style={{ ...s.cardStatVal, color: lost > 0 ? 'var(--red)' : 'var(--text-muted)' }}>{lost}</span>
        </div>
        <div style={s.cardStat}>
          <span style={s.cardStatLabel}>Loss</span>
          <span style={{ ...s.cardStatVal, color: parseFloat(loss) > 0 ? 'var(--red)' : 'var(--text-muted)' }}>{loss}%</span>
        </div>
        <div style={s.cardStat}>
          <span style={s.cardStatLabel}>Last seen</span>
          <span style={s.cardStatVal}>{lastSeen || '—'}</span>
        </div>
      </div>
    </div>
  );
}

// ── Sparkline ─────────────────────────────────────────────────────────────────
function Sparkline({ history }) {
  if (!history || history.length === 0) return null;
  const W = 260, H = 36, BAR_W = 10, GAP = 2;
  const validRtts = history.filter(h => !h.timeout && h.rtt != null).map(h => h.rtt);
  const maxRtt = validRtts.length ? Math.max(...validRtts, 1) : 100;

  return (
    <div style={s.sparkWrap}>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
        {history.map((h, i) => {
          const x = i * (BAR_W + GAP);
          if (h.timeout) {
            return (
              <g key={i}>
                <rect x={x} y={0} width={BAR_W} height={H} fill="rgba(var(--red-rgb), 0.08)" rx="1" />
                <line x1={x + BAR_W / 2} y1={4} x2={x + BAR_W / 2} y2={H - 4}
                  stroke="var(--red)" strokeWidth="1.5" strokeDasharray="2 2" />
              </g>
            );
          }
          const barH = Math.max(3, (h.rtt / maxRtt) * (H - 4));
          const color = classifyLatency(h.rtt).color;
          return (
            <rect key={i} x={x} y={H - barH} width={BAR_W} height={barH}
              fill={color} opacity="0.7" rx="1" />
          );
        })}
      </svg>
      <div style={s.sparkLegend}>
        <span style={{ color: 'var(--green)', fontSize: 9 }}>▮ Reply</span>
        <span style={{ color: 'var(--red)', fontSize: 9 }}>| Timeout</span>
      </div>
    </div>
  );
}

// ── Status Pill ───────────────────────────────────────────────────────────────
function StatusPill({ count, label, color }) {
  return (
    <div style={{ ...s.pill, borderColor: `color-mix(in srgb, ${color} 26.667%, transparent)`, background: `color-mix(in srgb, ${color} 6.667%, transparent)` }}>
      <span style={{ ...s.pillCount, color }}>{count}</span>
      <span style={{ ...s.pillLabel, color }}>{label}</span>
    </div>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────
const s = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 18, animation: 'fadeIn 0.2s ease' },
  title: { fontSize: 22, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 },
  sub: { color: 'var(--text-muted)', fontSize: 13, marginBottom: 4 },

  globalBar: {
    display: 'flex', alignItems: 'center', gap: 10,
    background: 'var(--bg-panel)', border: '1px solid var(--border)',
    borderRadius: 8, padding: '10px 16px',
  },
  pill: {
    display: 'flex', alignItems: 'center', gap: 6,
    border: '1px solid', borderRadius: 20, padding: '4px 12px',
  },
  pillCount: { fontSize: 16, fontWeight: 700, fontFamily: 'JetBrains Mono, monospace', lineHeight: 1 },
  pillLabel: { fontSize: 11, fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.06em' },
  globalPulse: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-muted)', fontFamily: 'JetBrains Mono, monospace' },
  globalDot: { width: 7, height: 7, borderRadius: '50%', background: 'var(--cyan)', display: 'inline-block', animation: 'pulse-dot 1.5s ease-in-out infinite' },

  slotsWrap: {
    background: 'var(--bg-panel)', border: '1px solid var(--border)',
    borderRadius: 8, padding: '16px 20px',
    display: 'flex', flexDirection: 'column', gap: 10,
  },
  slotRow: { display: 'flex', alignItems: 'center', gap: 10 },
  slotNum: {
    width: 22, height: 22, borderRadius: '50%',
    background: 'rgba(var(--cyan-rgb), 0.08)', border: '1px solid rgba(var(--cyan-rgb), 0.2)',
    color: 'var(--cyan)', fontSize: 11, fontWeight: 600,
    display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  slotInput: {
    flex: 1, background: 'var(--bg-input)', border: '1px solid var(--border)',
    borderRadius: 6, color: 'var(--text-primary)',
    fontFamily: 'JetBrains Mono, monospace', fontSize: 13,
    padding: '8px 12px', outline: 'none',
  },
  slotInputDisabled: { opacity: 0.6, cursor: 'not-allowed' },
  removeBtn: {
    background: 'transparent', border: 'none',
    color: 'var(--text-faint)', cursor: 'pointer', fontSize: 13,
    padding: '4px 8px', borderRadius: 4,
    fontFamily: 'Inter, sans-serif',
  },
  slotActions: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 },
  addBtn: {
    background: 'transparent', border: '1px dashed var(--border)',
    color: 'var(--text-faint)', borderRadius: 6, padding: '6px 14px',
    fontSize: 12, cursor: 'pointer', fontFamily: 'Inter, sans-serif',
  },
  startBtn: {
    background: 'rgba(var(--cyan-rgb), 0.1)', border: '1px solid rgba(var(--cyan-rgb), 0.3)',
    color: 'var(--cyan)', borderRadius: 6, padding: '8px 24px',
    fontSize: 13, fontWeight: 500, cursor: 'pointer',
    fontFamily: 'Inter, sans-serif',
  },
  stopBtn: {
    background: 'rgba(var(--red-rgb), 0.1)', border: '1px solid rgba(var(--red-rgb), 0.3)',
    color: 'var(--red)',
  },
  // Matches the Clear button in PingTool/TcpPing/SubnetSweep.
  clearBtn: {
    background: 'rgba(var(--red-rgb), 0.08)', border: '1px solid rgba(var(--red-rgb), 0.25)',
    color: 'var(--red)', borderRadius: 6, padding: '6px 14px',
    fontSize: 11, fontWeight: 500, cursor: 'pointer',
    fontFamily: 'Inter, sans-serif', whiteSpace: 'nowrap',
  },

  cardsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
    gap: 14,
  },
  card: {
    background: 'var(--bg-panel)', border: '1px solid var(--border)',
    borderRadius: 10, padding: '16px 18px',
    display: 'flex', flexDirection: 'column', gap: 12,
    animation: 'fadeIn 0.2s ease',
  },
  cardWaiting: { opacity: 0.6 },
  cardWaitLabel: {
    display: 'flex', alignItems: 'center', gap: 8,
    color: 'var(--text-faint)', fontFamily: 'JetBrains Mono, monospace', fontSize: 12,
  },
  waitSpinner: {
    width: 10, height: 10, borderRadius: '50%',
    border: '2px solid rgba(var(--cyan-rgb), 0.2)', borderTopColor: 'var(--cyan)',
    display: 'inline-block', animation: 'spin 0.8s linear infinite',
  },
  cardHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  statusDot: { width: 9, height: 9, borderRadius: '50%', flexShrink: 0 },
  cardHost: { fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', fontFamily: 'JetBrains Mono, monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 160 },
  statusLabel: { fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', flexShrink: 0 },
  cardMain: { minHeight: 44, display: 'flex', alignItems: 'center' },

  sparkWrap: {
    background: 'var(--bg-deep)', borderRadius: 6,
    padding: '8px 10px 4px',
    border: '1px solid rgba(var(--border-rgb), 0.8)',
  },
  sparkLegend: { display: 'flex', gap: 10, marginTop: 4, paddingLeft: 2 },

  cardFooter: {
    display: 'flex', gap: 0,
    borderTop: '1px solid var(--bg-card)', paddingTop: 10,
  },
  cardStat: { flex: 1, display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'center' },
  cardStatLabel: { fontSize: 9, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.08em' },
  cardStatVal: { fontSize: 12, fontFamily: 'JetBrains Mono, monospace', color: 'var(--text-muted)', fontWeight: 500 },

  placeholder: {
    textAlign: 'center', color: 'var(--text-faint)',
    padding: '60px 0', fontFamily: 'JetBrains Mono, monospace', fontSize: 12,
  },
};
