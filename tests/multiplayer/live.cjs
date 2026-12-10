// Live smoke test against the deployed site and the real Supabase project.
// Uses a private room so test runs never land on the public leaderboard.
//   NODE_PATH=/tmp/swift-test/node_modules node tests/multiplayer/live.cjs
const { chromium } = require('playwright');
const path = require('node:path');

const SITE = process.env.SWIFT_LIVE_URL || 'https://fly-bird-3d.vercel.app';
const ROOM = 'livetest';
const shots = __dirname;
const errors = [];

const hook = `
  THREE.WebGLRenderer = new Proxy(THREE.WebGLRenderer, {
    construct(R, args) { const r = new R(...args); const render = r.render;
      r.render = function(s, c){ window.testScene = s; return render.call(this, s, c); }; return r; }
  });`;
function countGhosts() {
  return (window.testScene?.children || []).filter(rig =>
    rig.children.some(c => c.isSprite && c.material.map?.image instanceof HTMLCanvasElement) &&
    rig.children.some(c => c.getObjectByName && c.getObjectByName('wing_L'))).length;
}

async function pilot(browser, label) {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 600 } });
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') errors.push(label + ': ' + m.text()); });
  page.on('pageerror', e => errors.push(label + ': ' + e.message));
  await page.route('**/three@0.128.0/build/three.min.js', async route => {
    const res = await route.fetch();
    route.fulfill({ response: res, body: (await res.text()) + hook });
  });
  await page.goto(SITE + '/#room-' + ROOM);
  await page.waitForFunction(() => /Room livetest · \d+ swifts? flying/.test(document.getElementById('onlineStatus')?.textContent || ''), null, { timeout: 20000 });
  const name = (await page.textContent('#pilotName')).trim();
  return { page, name, label };
}

function flyLoop(p) {
  let on = true, side = 0;
  const loop = (async () => {
    while (on) {
      await p.page.mouse.click(side ? 760 : 200, 320).catch(() => {});
      side ^= 1;
      await p.page.waitForTimeout(210);
    }
  })();
  return { stop: async () => { on = false; await loop; } };
}

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const result = {};
  try {
    const A = await pilot(browser, 'A'), B = await pilot(browser, 'B');
    result.names = [A.name, B.name];
    const fa = flyLoop(A), fb = flyLoop(B);
    await A.page.waitForFunction(() => /2 swifts flying/.test(document.getElementById('hudFlying')?.textContent || ''), null, { timeout: 10000 });
    await B.page.waitForFunction(() => /2 swifts flying/.test(document.getElementById('hudFlying')?.textContent || ''), null, { timeout: 10000 });
    result.presence = 'both HUDs show 2 swifts flying';
    await B.page.waitForFunction(`(${countGhosts})() >= 1`, null, { timeout: 8000 });
    result.ghostOnB = await B.page.evaluate(countGhosts);
    await B.page.screenshot({ path: path.join(shots, 'live-ghost.png') });

    await fa.stop(); // A stops flapping and drops into the sea
    await A.page.locator('#over').waitFor({ state: 'visible', timeout: 15000 });
    await A.page.locator('#dailyBest').waitFor({ state: 'visible', timeout: 15000 });
    result.boardOnA = (await A.page.textContent('#dailyBest')).replace(/\s+/g, ' ').trim();
    await B.page.waitForFunction(`(${countGhosts})() === 0`, null, { timeout: 8000 });
    result.ghostGoneOnB = true;
    await B.page.waitForFunction(n => (document.getElementById('flightFeed')?.textContent || '').includes(n), A.name, { timeout: 10000 });
    result.feedOnB = (await B.page.textContent('#flightFeed')).trim();
    await fb.stop();
    await A.page.screenshot({ path: path.join(shots, 'live-results.png') });

    const dash = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
    dash.on('pageerror', e => errors.push('dash: ' + e.message));
    await dash.goto(SITE + '/dashboard.html?room=' + ROOM);
    await dash.waitForFunction(n => document.body.innerText.includes(n), A.name, { timeout: 20000 });
    result.dashboardShowsRun = true;
    result.dashboardSample = await dash.evaluate(() => /Sample data/.test(document.body.innerText));
    await dash.screenshot({ path: path.join(shots, 'live-dashboard.png') });
  } catch (e) {
    result.failure = e.message.split('\n')[0];
  }
  console.log(JSON.stringify(result, null, 2));
  console.log('Browser errors', JSON.stringify(errors, null, 2));
  await browser.close();
})();
