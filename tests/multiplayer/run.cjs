const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const base = process.env.SWIFT_TEST_URL || 'http://127.0.0.1:8765';
const url = base + '/swift-home.html';
const three = path.dirname(require.resolve('three/package.json'));
const screenshot = path.join(__dirname, 'two-pilot-ghost.png');
const errors = [];
const { WebSocketServer, WebSocket } = require('ws');

async function main() {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  let failed = false;
  async function scenario(name, run) {
    if (process.env.SWIFT_SCENARIO && !name.includes(process.env.SWIFT_SCENARIO)) return;
    try { await run(); console.log('PASS', name); }
    catch (error) { failed = true; console.error('FAIL', name, error); }
  }
  const relay = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise(resolve => relay.once('listening', resolve));
  const relayUrl = 'ws://127.0.0.1:' + relay.address().port;
  relay.on('connection', (socket, request) => {
    socket.topic = request.url;
    socket.on('message', data => {
      for (const peer of relay.clients) {
        if (peer !== socket && peer.topic === socket.topic && peer.readyState === WebSocket.OPEN) peer.send(data.toString());
      }
    });
  });
  async function pilot(label, online, denyClipboard = false) {
    const context = await browser.newContext({ viewport: { width: 960, height: 600 } });
    await context.exposeFunction('mockInsert', insert);
    await context.exposeFunction('mockBest', best);
    const page = await context.newPage();
    page.on('console', message => {
      if (message.type() === 'error') errors.push(label + ': ' + message.text());
    });
    page.on('pageerror', error => errors.push(label + ': ' + error.stack));
    await page.addInitScript('window.countSwiftGhosts = ' + countGhosts.toString());
    await page.addInitScript(({ label, denyClipboard, relayUrl }) => {
      localStorage.setItem('swift-pilot', label);
      window.mockRelay = relayUrl;
      if (denyClipboard) Object.defineProperty(navigator, 'clipboard', {
        value: { async writeText() { throw new DOMException('Denied', 'NotAllowedError'); } }
      });
    }, { label, denyClipboard, relayUrl });
    // Route the exact Three.js release locally and observe the actual rendered scene.
    await page.route('**/three@0.128.0/**', route => {
      const relative = route.request().url().split('three@0.128.0/')[1];
      let body = fs.readFileSync(path.join(three, relative), 'utf8');
      if (relative === 'build/three.min.js') body += `
        THREE.WebGLRenderer = new Proxy(THREE.WebGLRenderer, {
          construct(Renderer, args) {
            const renderer = new Renderer(...args);
            const render = renderer.render;
            renderer.render = function(scene, camera) {
              window.testScene = scene;
              window.testCamera = camera;
              return render.call(this, scene, camera);
            };
            return renderer;
          }
        });
      `;
      return route.fulfill({ contentType: 'application/javascript', body });
    });
    // Fonts are cosmetic. Avoid depending on Google Fonts for a local run.
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ body: '', contentType: 'text/css' }));
    if (online) {
      await page.route('**/supabase-config.js', route => route.fulfill({
        contentType: 'application/javascript',
        body: 'window.SWIFT_SUPABASE = {url:"https://swift.test",anonKey:"fake"};'
      }));
      await page.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js',
        route => route.fulfill({ path: path.join(__dirname, 'mock.js'), contentType: 'application/javascript' }));
    }
    await page.goto(url);
    await text(page, '#startPrompt', 'Click either side to take off');
    return page;
  }

  const runs = [];
  const rejected = [];
  function insert(user, row) {
    const int = (value, min, max = 2147483647) => Number.isInteger(value) && value >= min && value <= max;
    const date = Date.parse(row.course_date + 'T00:00:00Z');
    const room = row.room === undefined ? 'public' : row.room;
    const valid = user && typeof row.name === 'string' && int([...row.name].length, 2, 24) &&
      typeof room === 'string' && /^[a-z0-9-]{1,32}$/.test(room) && Number.isFinite(date) &&
      new Date(date).toISOString().slice(0, 10) === row.course_date &&
      int(row.score, 0, 500) && int(row.beats, 0, 20000) && int(row.distance, 0) &&
      int(row.duration_ms, row.score * 1100) && int(row.chapter_reached, 1, 4);
    if (!valid) {
      rejected.push(row);
      return { data: null, error: { code: '23514', message: 'runs constraint failed' } };
    }
    const data = { ...row, room, user_id: user, id: runs.length + 1, created_at: new Date().toISOString() };
    runs.push(data);
    return { data, error: null };
  }
  function best(filters, order, max) {
    const byBest = [...runs].sort((a, b) => b.score - a.score || a.created_at.localeCompare(b.created_at));
    const distinct = new Map();
    for (const row of byBest) {
      const key = JSON.stringify([row.room, row.course_date, row.user_id]);
      if (!distinct.has(key) && Object.entries(filters).every(([column, value]) => row[column] === value)) distinct.set(key, row);
    }
    return [...distinct.values()].sort((a, b) => {
      for (const [column, ascending] of order) {
        const difference = typeof a[column] === 'number' ? a[column] - b[column] : a[column].localeCompare(b[column]);
        if (difference) return ascending ? difference : -difference;
      }
      return 0;
    }).slice(0, max);
  }

  try {
    const [a, b] = await Promise.all([pilot('Pilot Amber', true, true), pilot('Pilot Blue', true)]);
    await scenario('public presence, title and HUD', async () => {
      await Promise.all([a, b].map(page => text(page, '#onlineStatus', 'Room public · 0 swifts flying')));
      await click(a, 0);
      await text(b, '#onlineStatus', 'Room public · 1 swift flying');
      await click(b, 1);
      await Promise.all([a, b].map(page => text(page, '#hudFlying', '2 swifts flying', true)));
    });
    await scenario('remote ghost, name label and alternating mouse flight', async () => {
      await ghost(b, 1);
      await b.screenshot({ path: screenshot, timeout: 3000 });
      const until = Date.now() + 2800;
      for (let beat = 0; Date.now() < until; beat++) {
        await click(a, beat % 2);
        if (beat < 2) await click(b, (beat + 1) % 2);
        await a.waitForTimeout(590);
      }
    });
    await scenario('crash, down, schema insert, leaderboard and peer feed', async () => {
      await a.locator('#over').waitFor({ state: 'visible', timeout: 12000 });
      await ghost(b, 0);
      assert.deepEqual(await b.evaluate(() => window.mockDown), [1, 0]);
      await text(a, '#dailyTitle', 'Today in public', true);
      await a.locator('#dailyRows .own').waitFor();
      assert.ok(await a.locator('#dailyRows li').count() <= 5);
      const run = runs.find(row => row.name === 'Pilot Amber');
      assert.ok(run, JSON.stringify(rejected));
      assert.ok(run.beats >= 4, JSON.stringify(run));
      await text(b, '#flightFeed', 'Pilot Amber flew ' + run.score + (run.score === 1 ? ' window' : ' windows'));
      assert.deepEqual(rejected, []);
      await b.locator('#over').waitFor({ state: 'visible', timeout: 12000 });
      await text(b, '#dailyTitle', 'Today in public', true);
      assert.equal(new Set(runs.map(row => row.user_id)).size, 2);
      console.log('Accepted runs', JSON.stringify(runs));
    });
    await scenario('presence leave removes a flying ghost immediately', async () => {
      await a.reload();
      await text(a, '#startPrompt', 'Click either side to take off');
      await text(a, '#onlineStatus', 'Room public · 0 swifts flying');
      await click(a, 0);
      await ghost(b, 1);
      await a.evaluate(() => { location.hash = 'room-leave'; });
      await text(b, '#onlineStatus', 'Room public · 0 swifts flying');
      assert.equal(await ghostCount(b), 0);
      await a.evaluate(() => { history.replaceState(null, '', location.pathname); });
    });
    await scenario('buttons, clipboard fallback, private-room isolation', async () => {
      await a.reload();
      await text(a, '#startPrompt', 'Click either side to take off');
      const old = await a.locator('#pilotName').textContent();
      await a.getByRole('button', { name: 'New name' }).click();
      assert.notEqual(await a.locator('#pilotName').textContent(), old);
      assert.ok(await a.locator('#title').isVisible());
      await a.getByRole('button', { name: 'Fly with friends' }).click();
      assert.ok(await a.locator('#title').isVisible());
      assert.match(a.url(), /#room-[a-z0-9]{8}$/);
      await text(a, '#inviteLink', a.url(), true);
      await text(a, '#onlineStatus', 'Room ' + a.url().split('#room-')[1] + ' · 0 swifts flying');
      await click(a, 0);
      await text(a, '#hudFlying', '1 swift flying', true);
      await a.waitForTimeout(350);
      await ghost(b, 0);
      await text(b, '#onlineStatus', 'Room public · 0 swifts flying');
    });
    await scenario('real empty config single-player', async () => {
      const offline = await pilot('Offline pilot', false);
      assert.ok(await offline.locator('#onlineTools').isHidden());
      await click(offline, 0);
      await offline.locator('#hudCenter').waitFor({ state: 'visible' });
      await offline.locator('#over').waitFor({ state: 'visible' });
      assert.equal(await offline.locator('#oBeats').textContent(), '1');
      assert.ok(await offline.locator('#dailyBest').isHidden());
    });
  } finally {
    await browser.close();
    relay.close();
    console.log('Browser errors', JSON.stringify(errors));
    if (failed || errors.length) process.exitCode = 1;
  }
}

async function text(page, selector, expected, visible = false) {
  if (visible) await page.locator(selector).waitFor({ state: 'visible', timeout: 6000 });
  await page.waitForFunction(([selector, expected]) =>
    document.querySelector(selector)?.textContent.trim() === expected, [selector, expected], { timeout: 6000 });
}
function click(page, side) { return page.mouse.click(side ? 760 : 200, 150); }
function countGhosts() {
  return window.testScene?.children.filter(rig =>
    rig.children.some(child => child.isSprite && child.material.map?.image instanceof HTMLCanvasElement) &&
    rig.children.some(child => child.getObjectByName('wing_L'))).length;
}
function ghostCount(page) { return page.evaluate(countGhosts); }
function ghost(page, count) {
  return page.waitForFunction(`(${countGhosts.toString()})() === ${count}`, undefined, { timeout: 4000 });
}

main().catch(error => { console.error(error); process.exitCode = 1; });
