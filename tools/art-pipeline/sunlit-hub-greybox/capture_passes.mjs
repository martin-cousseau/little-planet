import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DIR = path.dirname(new URL(import.meta.url).pathname);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

const server = http.createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0];
  const filePath = path.join(DIR, cleanUrl === '/' ? 'scene.html' : cleanUrl);
  if (!filePath.startsWith(DIR) || !fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/scene.html`;

const debugPort = 9222 + Math.floor(Math.random() * 1000);
const userDataDir = `/tmp/lp2-greybox-chrome-${Date.now()}`;

const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--enable-webgl',
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${userDataDir}`,
  '--window-size=1280,720',
  url,
], { stdio: ['ignore', 'pipe', 'pipe'] });

let chromeErr = '';
chrome.stderr.on('data', d => { chromeErr += d.toString(); });

async function getWsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      const targets = await resp.json();
      const page = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('Chrome CDP did not start: ' + chromeErr.slice(-500));
}

const wsUrl = await getWsUrl();
const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', reject);
});

let msgId = 1;
const pending = new Map();
ws.addEventListener('message', ev => {
  const data = JSON.parse(ev.data.toString());
  if (data.id && pending.has(data.id)) {
    const { resolve, reject } = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) reject(new Error(JSON.stringify(data.error)));
    else resolve(data.result);
  }
});

function cdp(method, params = {}) {
  const id = msgId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evalJs(expression) {
  const res = await cdp('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    throw new Error('JS exception: ' + JSON.stringify(res.exceptionDetails));
  }
  return res.result.value;
}

await cdp('Runtime.enable');
await cdp('Page.enable');

// Wait for __GREYBOX_READY__
for (let i = 0; i < 60; i++) {
  const ready = await evalJs('Boolean(window.__GREYBOX_READY__)');
  if (ready) break;
  await new Promise(r => setTimeout(r, 200));
}

const ready = await evalJs('Boolean(window.__GREYBOX_READY__)');
if (!ready) throw new Error('Scene did not become ready. Chrome stderr: ' + chromeErr.slice(-500));

function saveDataUrl(dataUrl, filename) {
  const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(path.join(DIR, filename), Buffer.from(b64, 'base64'));
}

const passes = [
  ['01_clean_plate', '01_clean_plate.png'],
  ['02_full_greybox', '02_full_greybox.png'],
  ['03_prop_id', '03_prop_id.png'],
  ['04_top_overlay_rails', '04_top_overlay_rails.png'],
  ['06_scale_check', '06_scale_check.png'],
  ['raw_data_pass', '_raw_data_pass.png'],
];

for (const [passName, fileName] of passes) {
  const dataUrl = await evalJs(`window.__GREYBOX_API__.renderPass('${passName}')`);
  saveDataUrl(dataUrl, fileName);
  console.log('Captured:', fileName);
}

const sceneMeta = await evalJs('window.__GREYBOX_API__.getSceneMeta()');
const walkData = await evalJs('window.__GREYBOX_API__.buildWalkabilityAndElevation()');

fs.writeFileSync(path.join(DIR, '06_scene_meta.json'), JSON.stringify(sceneMeta, null, 2));
fs.writeFileSync(path.join(DIR, 'walkability_grid.json'), JSON.stringify({
  hub_id: sceneMeta.hub_id,
  resolution_m: walkData.resolution_m,
  cols: walkData.cols,
  rows: walkData.rows,
  origin_world: walkData.origin_world,
  bounds_world: walkData.bounds_world,
  walkable_tile_count: walkData.walkable_tile_count,
  total_tile_count: walkData.total_tile_count,
  walkable_ratio: walkData.walkable_ratio,
  surface_legend: walkData.surface_legend,
  walkable: walkData.walkable,
  surface_kind: walkData.surface_kind,
}, null, 2));

fs.writeFileSync(path.join(DIR, 'elevation_map.json'), JSON.stringify({
  hub_id: sceneMeta.hub_id,
  resolution_m: walkData.resolution_m,
  cols: walkData.cols,
  rows: walkData.rows,
  origin_world: walkData.origin_world,
  kz_px_per_m: sceneMeta.kz_px_per_m,
  floors_m: sceneMeta.floors_m,
  mezzanine: sceneMeta.mezzanine,
  elevation_m: walkData.elevation_m,
}, null, 2));

console.log('Sanity gates:', JSON.stringify(sceneMeta.sanity_gates));
console.log(`Walkable tiles: ${walkData.walkable_tile_count} / ${walkData.total_tile_count} (${(walkData.walkable_ratio * 100).toFixed(1)}%)`);

ws.close();
server.close();
await new Promise(resolve => {
  chrome.once('exit', resolve);
  chrome.kill('SIGTERM');
  setTimeout(resolve, 1500);
});
try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
