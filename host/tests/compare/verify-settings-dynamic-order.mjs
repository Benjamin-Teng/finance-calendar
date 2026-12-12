#!/usr/bin/env node
// host/tests/compare/verify-settings-dynamic-order.mjs
//
// dynamic-event-types-reorder task 2.3（design D3；spec finance-widgets「排列事件類型」）：在
// chrome-headless-shell 開真正的 settings.html，以 CDP 送真實的滑鼠、觸控與鍵盤輸入，驗台股動態事件類型的排序：
// 拖曳後的 DOM 順序與送出的 patch、Esc 與失焦還原、拖曳中收到設定更新、鍵盤移動後的焦點、存檔失敗還原、
// 觸控拖曳把手時頁面不捲動，以及勾選狀態不變。座標一律由元素矩形計算。
//
// 頁面走 bridge.js 的 Tauri 分支：載入前注入假的 `window.__TAURI__`，`update_settings` 和宿主一樣先廣播
// `settings` 再回覆，並記下每一筆 patch。
//
// 用法：node host/tests/compare/verify-settings-dynamic-order.mjs [--shots <資料夾>]
//   --shots  另存兩張設定視窗預設大小的截圖：order-idle.png（一般狀態）、order-dragging.png（拖曳途中）

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { startServer } from './serve.mjs';
import { launchBrowser, newTarget, closeTarget, CDPTarget, waitForPageCondition, evaluate } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(__dirname, '..', '..', 'ui', 'fixtures');
const TAG = '[verify-settings-dynamic-order]';

/** 設定視窗的預設大小與最小寬度（host/src/tray.rs `create_settings_window`）。 */
const WIDTH = 560;
const HEIGHT = 760;
const MIN_WIDTH = 420;

const DEFAULT = ['earnings', 'conference', 'meeting', 'dividend', 'punish', 'revenue'];
const REVENUE_FIRST = ['revenue', 'earnings', 'conference', 'meeting', 'dividend', 'punish'];
const REVENUE_UP_ONE = ['earnings', 'conference', 'meeting', 'dividend', 'revenue', 'punish'];

function installFakeTauri(settings) {
  const handlers = {};
  const fake = {
    settings,
    patches: [],
    failNext: null,
    emit: (event, payload) => (handlers[event] ?? []).forEach((h) => h({ event, payload })),
  };
  const commands = {
    get_settings: () => structuredClone(fake.settings),
    update_settings: async ({ patch }) => {
      fake.patches.push(structuredClone(patch));
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (fake.failNext) {
        const message = fake.failNext;
        fake.failNext = null;
        throw message;
      }
      fake.settings = {
        ...fake.settings,
        ...patch,
        dynamic_types: { ...fake.settings.dynamic_types, ...patch.dynamic_types },
      };
      fake.emit('settings', structuredClone(fake.settings));
      return structuredClone(fake.settings);
    },
    get_fetch_activity: () => ({ running: false, enabled: true, last: 'ok' }),
    get_fetch_status: () => ({ kind: 'active', last_finish: '2026-10-05 15:03', source_failed: false }),
    get_wallpaper_status: () => ({ coordinator_running: true, state: 'idle', config_version: 0 }),
    get_wallpaper_config: () => ({ path: 'C:/example/wallpaper-config.json', config: null }),
  };
  window.__fake = fake;
  window.__TAURI__ = {
    core: { invoke: async (cmd, args) => commands[cmd](args) },
    webviewWindow: {
      getCurrentWebviewWindow: () => ({
        listen: async (event, handler) => void (handlers[event] ??= []).push(handler),
      }),
    },
  };
}

async function openPage(browser, serverUrl, settings) {
  const target = await newTarget(browser.port, 'about:blank');
  const session = new CDPTarget(target.webSocketDebuggerUrl);
  await session.connect();
  await session.send('Page.enable');
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const resize = (width, height) =>
    session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await resize(WIDTH, HEIGHT);
  await session.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${installFakeTauri})(${JSON.stringify(settings)});`,
  });
  await session.send('Page.navigate', { url: `${serverUrl}/new/settings.html` });
  await waitForPageCondition(
    session,
    "window.__fake && document.getElementById('dynamic-type-earnings')?.checked === true",
  );
  // 頁首是黏在頂端的，把清單放到畫面中間才不會被蓋住。
  await evaluate(session, "document.querySelector('fieldset.dynamic-types').scrollIntoView({ block: 'center' })");

  const eval_ = (expression) => evaluate(session, expression);
  const mouse = (type, { x, y }) =>
    session.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: type === 'mouseMoved' ? 0 : 1,
    });
  return {
    session,
    resize,
    eval: eval_,
    mouse,
    touch: (type, point) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] }),
    async key(key) {
      for (const type of ['rawKeyDown', 'keyUp']) {
        const code = { ArrowUp: 38, ArrowDown: 40, Escape: 27 }[key];
        await session.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
      }
    },
    /** 把手中心，以及該列上緣往內 2px（拖到別列的位置時用，確定越過中線）。 */
    point: (type) =>
      eval_(`(() => {
        const row = document.querySelector('[data-type="${type}"]');
        const h = row.querySelector('.type-handle').getBoundingClientRect();
        return { x: h.x + h.width / 2, y: h.y + h.height / 2, top: row.getBoundingClientRect().y + 2 };
      })()`),
    order: () => eval_("[...document.querySelectorAll('.type-row')].map((r) => r.dataset.type)"),
    patches: () => eval_('window.__fake.patches'),
    checks: () => eval_("[...document.querySelectorAll('.type-row input')].map((c) => [c.id, c.checked]).sort()"),
    dragging: () => eval_("document.querySelectorAll('.type-row.dragging').length"),
    focused: () => eval_("document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName"),
    /** 等已送出的 patch 都回覆，且頁面處理完回覆與畫面更新。 */
    settled: () => eval_('new Promise((resolve) => setTimeout(resolve, 120))'),
    async shot(dir, name) {
      const { data } = await session.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(dir, name), Buffer.from(data, 'base64'));
      console.log(`${TAG} 截圖 ${name}`);
    },
    async close() {
      session.close();
      await closeTarget(browser.port, target.id);
    },
  };
}

/** 從月營收的把手按下，移到第一列的上緣（不放開）。 */
async function grabRevenueToTop(page) {
  const from = await page.point('revenue');
  const to = { x: from.x, y: (await page.point((await page.order())[0])).top };
  await page.mouse('mousePressed', from);
  await page.mouse('mouseMoved', { x: from.x, y: (from.y + to.y) / 2 });
  await page.mouse('mouseMoved', to);
  return to;
}

const CASES = {
  async 滑鼠拖曳後送出整組順序(page, check, shots) {
    const checks = await page.checks();
    if (shots) await page.shot(shots, 'order-idle.png');
    const from = await page.point('revenue');
    await page.mouse('mousePressed', from);
    await page.mouse('mouseMoved', { x: from.x, y: (await page.point('meeting')).top });
    check('拖到一半', await page.order(), ['earnings', 'conference', 'revenue', 'meeting', 'dividend', 'punish']);
    if (shots) await page.shot(shots, 'order-dragging.png');
    // 移出清單範圍：靠 pointer capture 才收得到。
    const end = { x: WIDTH - 2, y: (await page.point('earnings')).top };
    await page.mouse('mouseMoved', end);
    check('放開前的順序', await page.order(), REVENUE_FIRST);
    check('放開前不送出', await page.patches(), []);
    check('拖曳中的列有標示', await page.dragging(), 1);
    await page.mouse('mouseReleased', end);
    check('送出的 patch', await page.patches(), [{ dynamic_order: REVENUE_FIRST }]);
    await page.settled();
    check('回覆後的順序', await page.order(), REVENUE_FIRST);
    check('標示已移除', await page.dragging(), 0);
    check('勾選狀態', await page.checks(), checks);
  },

  async 原地放開不送出(page, check) {
    const from = await page.point('revenue');
    await page.mouse('mousePressed', from);
    await page.mouse('mouseReleased', from);
    check('順序', await page.order(), DEFAULT);
    check('沒有送出', await page.patches(), []);
  },

  async Esc還原(page, check) {
    const at = await grabRevenueToTop(page);
    check('拖曳中', await page.order(), REVENUE_FIRST);
    await page.key('Escape');
    check('Esc 後', await page.order(), DEFAULT);
    await page.mouse('mouseReleased', at);
    check('放開後', await page.order(), DEFAULT);
    check('沒有送出', await page.patches(), []);
    check('沒有卡住的拖曳', await page.dragging(), 0);
  },

  async 失焦還原(page, check) {
    const at = await grabRevenueToTop(page);
    await page.eval('document.activeElement.blur()');
    check('失焦後', await page.order(), DEFAULT);
    check('沒有卡住的拖曳', await page.dragging(), 0);
    await page.mouse('mouseReleased', at);
    check('沒有送出', await page.patches(), []);
  },

  async 拖曳中收到設定更新(page, check) {
    const at = await grabRevenueToTop(page);
    await page.eval("window.__fake.emit('settings', { ...window.__fake.settings, opacity: 0.8 })");
    check('更新有套用到其他欄位', await page.eval("document.getElementById('opacity-range').value"), '0.8');
    check('清單不跳動', await page.order(), REVENUE_FIRST);
    await page.mouse('mouseReleased', at);
    check('拖曳照常完成', await page.patches(), [{ dynamic_order: REVENUE_FIRST }]);
  },

  async 鍵盤移動並保留焦點(page, check) {
    const checks = await page.checks();
    await page.eval("document.querySelector('[data-type=revenue] .type-handle').focus()");
    const scroll = await page.eval('window.scrollY');
    await page.key('ArrowUp');
    check('順序', await page.order(), REVENUE_UP_ONE);
    check('頁面沒有捲動', await page.eval('window.scrollY'), scroll);
    check('送出的 patch', await page.patches(), [{ dynamic_order: REVENUE_UP_ONE }]);
    await page.settled();
    check('回覆後的順序', await page.order(), REVENUE_UP_ONE);
    check('焦點', await page.focused(), '移動月營收');
    check('播報', await page.eval("document.querySelector('[aria-live]').textContent"), '月營收移到第 5 項，共 6 項');
    await page.key('ArrowDown');
    await page.settled();
    check('移回來', await page.order(), DEFAULT);
    check('焦點仍在', await page.focused(), '移動月營收');
    check('勾選狀態', await page.checks(), checks);
  },

  async 存檔失敗還原(page, check) {
    const checks = await page.checks();
    await page.eval("window.__fake.failNext = '存檔失敗（模擬）'");
    await page.eval("document.querySelector('[data-type=revenue] .type-handle').focus()");
    await page.key('ArrowUp');
    await page.settled();
    check('順序', await page.order(), DEFAULT);
    check('焦點', await page.focused(), '移動月營收');
    check('勾選狀態', await page.checks(), checks);
    check(
      '錯誤訊息',
      await page.eval("document.getElementById('status').textContent"),
      '套用失敗（台股動態事件順序：月營收）：存檔失敗（模擬）',
    );
  },

  async 觸控拖曳時頁面不捲動(page, check) {
    const from = await page.point('revenue');
    const top = (await page.point('earnings')).top;
    const scroll = await page.eval('window.scrollY');
    await page.touch('touchStart', { x: from.x, y: from.y });
    for (let i = 1; i <= 5; i++) {
      await page.touch('touchMove', { x: from.x, y: from.y + ((top - from.y) * i) / 5 });
    }
    await page.settled(); // 觸控移動會併到下一個畫面才送達
    check('放開前的順序', await page.order(), REVENUE_FIRST);
    check('頁面沒有捲動', await page.eval('window.scrollY'), scroll);
    await page.touch('touchEnd');
    check('送出的 patch', await page.patches(), [{ dynamic_order: REVENUE_FIRST }]);
  },

  async 最小視窗寬度不溢出(page, check) {
    for (const width of [WIDTH, MIN_WIDTH]) {
      await page.resize(width, HEIGHT);
      const box = await page.eval(`(() => {
        const list = document.querySelector('.type-options').getBoundingClientRect();
        const rows = [...document.querySelectorAll('.type-row')].map((r) => r.getBoundingClientRect());
        return {
          overflow: document.documentElement.scrollWidth - innerWidth,
          inside: rows.every((r) => r.left >= list.left && r.right <= list.right),
          heights: new Set(rows.map((r) => r.height)).size,
        };
      })()`);
      check(`寬 ${width}`, box, { overflow: 0, inside: true, heights: 1 });
    }
  },
};

async function run() {
  const { values } = parseArgs({ options: { shots: { type: 'string' } } });
  if (values.shots) await mkdir(values.shots, { recursive: true });
  const settings = JSON.parse(await readFile(path.join(FIXTURES, 'settings.json'), 'utf8'));
  const server = await startServer(path.join(FIXTURES, 'tw-events.json'));
  const browser = await launchBrowser();
  let failed = 0;
  try {
    for (const [name, fn] of Object.entries(CASES)) {
      const failures = [];
      const check = (label, actual, expected) => {
        if (!isDeepStrictEqual(actual, expected)) {
          failures.push(`${label}：應為 ${JSON.stringify(expected)}，實際 ${JSON.stringify(actual)}`);
        }
      };
      const page = await openPage(browser, server.url, settings);
      try {
        await fn(page, check, values.shots);
      } finally {
        await page.close();
      }
      console.log(`${TAG} ${failures.length ? 'FAIL' : 'PASS'} ${name}`);
      for (const f of failures) console.log(`    - ${f}`);
      failed += failures.length ? 1 : 0;
    }
  } finally {
    await browser.close();
    await server.close({});
  }
  console.log(`${TAG} ${Object.keys(CASES).length - failed}/${Object.keys(CASES).length} 通過`);
  if (failed) process.exitCode = 1;
}

run().catch((err) => {
  console.error(`${TAG} 執行失敗：`, err);
  process.exitCode = 1;
});
