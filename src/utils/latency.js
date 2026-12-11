export const LATENCY_TIERS = [
  {
    range: '< 1 ms',
    label: 'Local Loopback',
    color: 'var(--green)',
    description: 'Same machine (127.0.0.1). Essentially zero network delay.',
  },
  {
    range: '1–5 ms',
    label: 'Local LAN',
    color: 'var(--green)',
    description: 'Devices on the same switch/router. Wired gigabit Ethernet.',
  },
  {
    range: '5–20 ms',
    label: 'Regional Network',
    color: 'var(--cyan)',
    description: 'Same city or metro area. Typical home-to-ISP gateway.',
  },
  {
    range: '20–50 ms',
    label: 'National (US)',
    color: 'var(--cyan)',
    description: 'Cross-country US or similar continent. Good broadband.',
  },
  {
    range: '50–100 ms',
    label: 'Intercontinental',
    color: 'var(--amber)',
    description: 'US↔Europe or equivalent distance. VoIP begins to degrade.',
  },
  {
    range: '100–150 ms',
    label: 'Transoceanic',
    color: 'var(--amber)',
    description: 'US↔Asia Pacific. Noticeable lag in real-time applications.',
  },
  {
    range: '150–300 ms',
    label: 'Poor / Satellite (LEO)',
    color: 'var(--orange)',
    description: 'Starlink/LEO satellite. Playable gaming but video calls struggle.',
  },
  {
    range: '300–700 ms',
    label: 'Satellite (GEO)',
    color: 'var(--red)',
    description: 'Traditional geostationary satellite. Major delay noticeable in all real-time use.',
  },
  {
    range: '> 700 ms',
    label: 'Critical / Congestion',
    color: 'var(--red)',
    description: 'Severe congestion, packet loss likely. Application timeouts expected.',
  },
];

export const USE_CASE_THRESHOLDS = [
  { use: 'Online Gaming (FPS)', ideal: '< 20 ms', acceptable: '< 60 ms', poor: '> 100 ms' },
  { use: 'Video Conferencing', ideal: '< 50 ms', acceptable: '< 150 ms', poor: '> 300 ms' },
  { use: 'VoIP Calls',         ideal: '< 20 ms', acceptable: '< 100 ms', poor: '> 150 ms' },
  { use: 'Web Browsing',       ideal: '< 50 ms', acceptable: '< 200 ms', poor: '> 500 ms' },
  { use: 'File Transfer',      ideal: 'Any',     acceptable: 'Any',       poor: '> 1000 ms (TCP retransmit)' },
  { use: 'Database Queries',   ideal: '< 5 ms',  acceptable: '< 20 ms',  poor: '> 50 ms' },
  { use: 'CDN / Static Assets',ideal: '< 30 ms', acceptable: '< 100 ms', poor: '> 250 ms' },
];

export function classifyLatency(ms) {
  if (ms < 1)   return { tier: 'Loopback',      color: 'var(--green)', emoji: '⚡' };
  if (ms < 5)   return { tier: 'Excellent',     color: 'var(--green)', emoji: '✓' };
  if (ms < 20)  return { tier: 'Good',          color: 'var(--cyan)', emoji: '✓' };
  if (ms < 50)  return { tier: 'Acceptable',    color: 'var(--cyan)', emoji: '~' };
  if (ms < 100) return { tier: 'Fair',          color: 'var(--amber)', emoji: '!' };
  if (ms < 200) return { tier: 'Poor',          color: 'var(--orange)', emoji: '!!' };
  return              { tier: 'Critical',        color: 'var(--red)', emoji: '✗' };
}
