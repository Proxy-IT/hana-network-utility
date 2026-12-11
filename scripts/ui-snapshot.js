#!/usr/bin/env node
/**
 * Hana — UI snapshot / compare
 *
 * The test suite covers parsers, validators and arithmetic. None of it renders
 * anything, so a styling change cannot fail a test — which is a problem for the
 * 2.0 CSS extraction, where every component's styling is rewritten and the only
 * evidence of a regression is pixels.
 *
 * This captures each module from the REAL Electron app and byte-compares a later
 * capture against it. A non-zero difference is either an intended visual change
 * or a regression; either way it is visible instead of silent.
 *
 * Determinism matters more than coverage here, so only EMPTY module states are
 * captured: no probe has run, so there are no random demo values, no timings and
 * no timestamps. That still exercises nearly all of the styling — every control,
 * card, label, badge, heading and placeholder.
 *
 * Usage (dev server must already be running on :5173):
 *   npm run snapshot -- --out baseline
 *   npm run snapshot -- --out after
 *   npm run snapshot -- --compare baseline after
 */

const { app, BrowserWindow, nativeImage } = require('electron');
const fs   = require('fs');
const path = require('path');

const ROOT  = path.join(__dirname, '..');
// Snapshots and the Electron profile live OUTSIDE the project. Chromium keeps a
// locked Cookies file in its profile, and Vite's watcher dies with EBUSY the
// moment one appears under the project root, taking the dev server down
// mid-capture. Writing PNGs into the watched tree would also trigger reloads
// while shots are being taken. Override with HANA_SNAPSHOT_DIR.
const SHOTS = process.env.HANA_SNAPSHOT_DIR
  || path.join(require('os').tmpdir(), 'hana-ui-snapshots');

const args    = process.argv.slice(2);
const argOf   = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const outName = argOf('--out');
const cmpPair = args.indexOf('--compare') >= 0 ? [args[args.indexOf('--compare') + 1], args[args.indexOf('--compare') + 2]] : null;

// Both themes are captured. The app follows the OS by default, so a capture
// that did not pin the theme would change meaning when the machine's setting
// changed — and a light-mode regression would never be seen from a dark-only
// baseline. The theme is pinned through the app's own setTheme path rather than
// by writing the attribute, so the real mechanism is what gets exercised.
const THEMES = ['dark', 'light'];

const MODULES = [
  'Ping', 'Multi-Ping', 'TCP Ping', 'Traceroute', 'Port Scanner', 'Subnet Sweep',
  'DNS Lookup', 'SSL Inspector', 'IP Info', 'Subnet Calc', 'Latency Guide', "Hana's Favs",
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const js = (wc, code) => wc.executeJavaScript(`(() => { ${code} })()`);

async function waitFor(wc, expr, timeout = 25000) {
  const t = Date.now();
  while (Date.now() - t < timeout) {
    if (await wc.executeJavaScript(expr).catch(() => false)) return true;
    await sleep(200);
  }
  throw new Error('timed out waiting for: ' + expr);
}

// ── compare mode: no Electron window needed beyond nativeImage ────────────────
function compare(aName, bName) {
  const aDir = path.join(SHOTS, aName), bDir = path.join(SHOTS, bName);
  for (const d of [aDir, bDir]) {
    if (!fs.existsSync(d)) { console.error(`missing snapshot set: ${d}`); process.exit(2); }
  }
  const names = fs.readdirSync(aDir).filter(f => f.endsWith('.png'));
  let changed = 0, missing = 0;

  console.log(`Comparing ${aName} -> ${bName}\n` + '─'.repeat(60));
  for (const n of names) {
    const bPath = path.join(bDir, n);
    if (!fs.existsSync(bPath)) { console.log(`  ?  ${n.padEnd(26)} missing in ${bName}`); missing++; continue; }
    const a = nativeImage.createFromPath(path.join(aDir, n)).toBitmap();
    const b = nativeImage.createFromPath(bPath).toBitmap();
    if (a.length !== b.length) { console.log(`  ✗  ${n.padEnd(26)} size differs`); changed++; continue; }
    let diff = 0;
    for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i+1] !== b[i+1] || a[i+2] !== b[i+2]) diff++;
    if (diff === 0) console.log(`  ✓  ${n.padEnd(26)} identical`);
    else {
      const pct = (diff / (a.length / 4) * 100).toFixed(2);
      console.log(`  ✗  ${n.padEnd(26)} ${diff} px differ (${pct}%)`);
      changed++;
    }
  }
  console.log('─'.repeat(60));
  console.log(changed === 0 && missing === 0 ? 'IDENTICAL' : `${changed} changed, ${missing} missing`);
  process.exit(changed || missing ? 1 : 0);
}

if (cmpPair) { app.whenReady().then(() => compare(cmpPair[0], cmpPair[1])); }
else if (!outName) { console.error('need --out <name> or --compare <a> <b>'); process.exit(2); }
else {
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  app.setPath('userData', path.join(SHOTS, '.profile'));
  require(path.join(ROOT, 'electron', 'main.js'));

  app.whenReady().then(async () => {
    const outDir = path.join(SHOTS, outName);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    await sleep(900);
    const win = BrowserWindow.getAllWindows()[0];
    const wc  = win.webContents;
    win.setContentSize(1280, 900);

    // Load the dev server by its explicit address. Vite binds 127.0.0.1 while
    // Chromium resolves "localhost" to ::1 first, so main.js's own URL refuses
    // the connection here even though the server is up.
    const DEV_URL = process.env.HANA_DEV_URL || 'http://127.0.0.1:5173/';
    try {
      await wc.loadURL(DEV_URL);
    } catch (e) {
      console.error(`\nCannot reach the dev server at ${DEV_URL} — start it first (npm run dev).\n${e.message}`);
      app.exit(2);
      return;
    }
    await waitFor(wc, `document.readyState === 'complete' && !!document.querySelector('button')`);

    await js(wc, `localStorage.setItem('hana_terms_accepted_v1', 'true');`);
    await wc.loadURL(DEV_URL);
    await waitFor(wc, `[...document.querySelectorAll('button')].some(b => b.textContent.includes('SSL Inspector'))`);
    await sleep(1200);

    // Freeze motion AND hit testing. Components animate in with fadeIn and
    // spinners rotate, so a capture can land mid-frame. Separately, whatever the
    // real mouse pointer happens to be resting over renders hovered, which made
    // one Port Scanner chip differ by 0.28% between runs for no reason in the
    // code. Programmatic .click() still works with pointer-events disabled, so
    // navigation is unaffected. A diff has to mean a real change, or it gets
    // ignored.
    await js(wc, `
      const st = document.createElement('style');
      st.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;pointer-events:none!important}';
      document.head.appendChild(st);
    `);

    // IP Info fetches the machine's public IP, geolocation and local interfaces
    // on mount, so its snapshot otherwise changes with the network and the
    // comparison cannot tell ambient data from a regression. Fixed responses are
    // injected so the module still renders real content, deterministically.
    await js(wc, `
      const FIXED_IP = '203.0.113.10';
      window.fetch = async (url) => {
        const u = String(url);
        const body =
          u.includes('ipify')  ? { ip: FIXED_IP } :
          u.includes('ipinfo') ? { ip: FIXED_IP, city: 'Example City', region: 'Example Region',
                                   country: 'US', org: 'AS65000 Example Networks', timezone: 'UTC',
                                   loc: '0,0', postal: '00000' } :
          u.includes('rdap')   ? { handle: 'EXAMPLE', name: 'EXAMPLE-NET', status: ['active'] } :
                                 { };
        return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
      };
      if (window.electronAPI) {
        window.electronAPI.getLocalInterfaces = async () => ([
          { name: 'Ethernet', kind: 'wired', address: '192.0.2.25', netmask: '255.255.255.0',
            mac: '00:00:5e:00:53:00', family: 'IPv4', internal: false },
        ]);
      }
    `);

    for (const themeName of THEMES) {
      const applied = await js(wc, `
        if (!window.electronAPI || !window.electronAPI.setTheme) return 'no-api';
        return window.electronAPI.setTheme(${JSON.stringify(themeName)}).then(st => st.effective);`);
      await sleep(500);
      const actual = await js(wc, `return document.documentElement.getAttribute('data-theme');`);
      if (actual !== themeName) {
        console.error(`theme did not apply: asked for ${themeName}, got ${actual} (${applied})`);
        app.exit(1);
        return;
      }

      for (const label of MODULES) {
        await js(wc, `
          const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes(${JSON.stringify(label)}));
          if (b) b.click();
          const m = document.querySelector('main'); if (m) m.scrollTop = 0;`);
        await sleep(650);
        const img = await wc.capturePage();
        const file = themeName + '-' + label.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.png';
        fs.writeFileSync(path.join(outDir, file), img.toPNG());
        console.log('captured', file);
      }
    }
    console.log(`\n${MODULES.length * THEMES.length} snapshots -> ${outDir}`);
    app.exit(0);
  });
}
