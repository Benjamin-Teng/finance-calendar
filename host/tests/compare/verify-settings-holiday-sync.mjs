#!/usr/bin/env node
// host/tests/compare/verify-settings-holiday-sync.mjs
//
// 設定視窗「同步休市表」的瀏覽器驗證（change holiday-sync，design.md D6；chrome-headless-shell、fixture 模式，不啟動宿主）：
// 按下、同步中、已更新、已是最新、四種失敗、停用、被拒、查詢途中收到事件，以及更新後年底提醒立即重算。
// 每個狀態在預設寬度與窄寬度下都不得水平溢出。宿主那一端由 bridge.js 的 `__bridgeTest` 掛鉤代替。
//
// 用法：node host/tests/compare/verify-settings-holiday-sync.mjs [--shots <資料夾>]（另存「資料來源」區塊截圖）
// 結束碼：0＝全部 PASS；1＝有 FAIL 或執行錯誤。

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';
import { launchEdge, newTarget, closeTarget, CDPTarget, waitForPageCondition, evaluate } from './cdp.mjs';

const UI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui');
const TAG = '[verify-settings-holiday-sync]';
const WIDTHS = [560, 360];
const shotsArg = process.argv.indexOf('--shots');
const shotsDir = shotsArg > 0 ? path.resolve(process.argv[shotsArg + 1]) : null;

const BUILTIN = JSON.parse(
  await readFile(path.join(UI_DIR, 'wallpapers', 'config', 'wallpaper-config.default.json'), 'utf8'),
);
/** 每個市場都只到 `lastYear` 年底的休市表。 */
const table = (lastYear) => ({
  holidays: Object.fromEntries(
    BUILTIN.markets.map(({ id }) => [
      id,
      Object.fromEntries([2026, 2027].filter((y) => y <= lastYear).map((y) => [y, { through: `${y}-12-31`, days: [] }])),
    ]),
  ),
  holidaySources: {},
});

// 頁面時區固定為 Asia/Taipei。
const sync = (over = {}) => ({
  running: false,
  enabled: true,
  revision: 1,
  last_success: '2026-12-01T01:00:00Z',
  outcome: { kind: 'up_to_date' },
  ...over,
});
const OLD = '上次檢查：2026-12-01 09:00';
const NOW = '2026-12-12T01:05:00.123Z';
const failed = (reason) => sync({ outcome: { kind: 'failed', reason } });
const IDLE = { button: '同步休市表', disabled: false };
const OFF_STATUS = { kind: 'off_by_setting', last_start: null, last_finish: null, source_failed: false, isolation: null };
const ISOLATED_STATUS = { ...OFF_STATUS, kind: 'off_isolated', settings_path: 'C:\\x\\settings.json' };

const READ = `({
  button: document.getElementById('holiday-sync').textContent,
  disabled: document.getElementById('holiday-sync').disabled,
  text: document.getElementById('holiday-sync-status').innerText.replaceAll('\\n', '|'),
  calls: window.__bridgeTest.requestHolidaySyncCalls,
})`;

const failures = [];
let edge;
let server;

async function openPage(init, extraScript = '') {
  const target = await newTarget(edge.port, 'about:blank');
  const session = new CDPTarget(target.webSocketDebuggerUrl);
  await session.connect();
  await session.send('Page.enable');
  await session.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Taipei' });
  await setWidth(session, WIDTHS[0]);
  await session.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__bridgeTestInit = ${JSON.stringify({ today: '2026-12-12', ...init })};${extraScript}`,
  });
  await session.send('Page.navigate', { url: `${server.url}/new/settings.html` });
  await waitForPageCondition(session, 'window.__settingsFetchReady === true');
  return { session, close: async () => { session.close(); await closeTarget(edge.port, target.id); } };
}

const setWidth = (session, width) =>
  session.send('Emulation.setDeviceMetricsOverride', { width, height: 760, deviceScaleFactor: 1, mobile: false });
const emit = (session, payload) =>
  evaluate(session, `window.__bridgeTest.emit('holiday-sync', ${JSON.stringify(payload)})`);
const click = (session) => evaluate(session, "document.getElementById('holiday-sync').click()");
const notice = (session) => evaluate(session, "document.getElementById('wallpaper-notices').textContent");

/** 比對按鈕、狀態文字與呼叫次數，再檢查每個寬度的溢出並截圖。 */
async function expectState(session, name, want) {
  const cond = Object.entries(want).map(([k, v]) => `${READ}.${k} === ${JSON.stringify(v)}`).join(' && ');
  let ok = true;
  try {
    await waitForPageCondition(session, cond, { timeoutMs: 3000 });
  } catch {
    ok = false;
    failures.push(`${name}：預期 ${JSON.stringify(want)}，實際 ${JSON.stringify(await evaluate(session, READ))}`);
  }
  for (const width of WIDTHS) {
    await setWidth(session, width);
    const over = await evaluate(
      session,
      `(() => {
        const limit = document.documentElement.clientWidth;
        return [document.documentElement, ...document.querySelectorAll('#sources-section, #sources-section *')]
          .filter((n) => n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0 || n.getBoundingClientRect().right > limit + 0.5)
          .map((n) => n.id || n.className || n.tagName);
      })()`,
    );
    if (over.length) {
      ok = false;
      failures.push(`${name}：寬 ${width} 溢出 ${over.join('、')}`);
    }
    if (shotsDir) await screenshot(session, `${name}-${width}`);
  }
  await setWidth(session, WIDTHS[0]);
  console.log(`${TAG} ${name}：${ok ? 'PASS' : 'FAIL'}`);
}

async function screenshot(session, name) {
  const clip = await evaluate(
    session,
    `(() => {
      const r = document.getElementById('sources-section').getBoundingClientRect();
      return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height, scale: 1 };
    })()`,
  );
  const { data } = await session.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
  await writeFile(path.join(shotsDir, `holiday-sync-${name}.png`), Buffer.from(data, 'base64'));
}

function check(name, ok, detail) {
  if (!ok) failures.push(`${name}：${detail}`);
  console.log(`${TAG} ${name}：${ok ? 'PASS' : 'FAIL'}`);
}

async function caseUpdate() {
  const { session, close } = await openPage({ holidaySync: sync(), holidayTable: { revision: 1, table: table(2026) } });
  await expectState(session, 'idle', { ...IDLE, text: `休市表：已是最新|${OLD}`, calls: 0 });
  const before = await notice(session);
  check('提醒引導同步', before.includes('東京（TYO）沒有 2027 年的資料') && before.includes('「同步休市表」'), before);

  await click(session);
  await emit(session, sync({ running: true }));
  await click(session); // 停用中，不會再送一次
  await expectState(session, 'running', { button: '同步中…', disabled: true, text: '休市表：同步中…', calls: 1 });

  // 宿主先換好休市表才發事件。把 3 秒輪詢停掉，確認提醒是因為事件而重算。
  await evaluate(
    session,
    `for (let i = setInterval(() => {}, 1e6); i > 0; i--) clearInterval(i);
     window.__bridgeTest.holidayTable = ${JSON.stringify({ revision: 2, table: table(2027) })};`,
  );
  await emit(session, sync({ revision: 2, last_success: NOW, outcome: { kind: 'updated', markets: ['TYO', 'HKG'] } }));
  await expectState(session, 'updated', { ...IDLE, text: '休市表：已更新：東京、香港|上次檢查：2026-12-12 09:05' });
  await new Promise((r) => setTimeout(r, 200));
  check('更新後提醒立即重算', (await notice(session)) === '', await notice(session));
  check(
    '狀態列可被讀屏軟體得知',
    await evaluate(session, "document.getElementById('holiday-sync-status').getAttribute('role') === 'status'"),
    '狀態列沒有 role="status"',
  );
  await close();
}

async function caseResults() {
  const { session, close } = await openPage({ holidaySync: sync({ last_success: null, outcome: null }) });
  await expectState(session, 'never', { ...IDLE, text: '休市表：尚未檢查' });
  await emit(session, sync({ last_success: NOW }));
  await expectState(session, 'up-to-date', { ...IDLE, text: '休市表：已是最新|上次檢查：2026-12-12 09:05' });
  for (const [reason, text] of [
    ['network', '無法連線，稍後會自動再試'],
    ['invalid', '下載的資料有誤，沿用目前的休市表'],
    ['needs_update', '需要先更新程式'],
    ['save', '無法存檔，稍後會自動再試'],
  ]) {
    await emit(session, failed(reason));
    await expectState(session, `failed-${reason}`, { ...IDLE, text: `休市表：${text}|上次成功檢查：2026-12-01 09:00` });
  }
  await close();
}

async function caseDisabled() {
  for (const [name, fetchStatus, reason] of [
    ['off', OFF_STATUS, '未抓取：已在設定關閉'],
    [
      'isolated',
      ISOLATED_STATUS,
      '未抓取：偵測到隔離環境（LOCALAPPDATA 與系統登記不同），可在設定檔將 data_fetch 設為 "on"，改完後重新啟動宿主',
    ],
  ]) {
    const { session, close } = await openPage({ fetchStatus, holidaySync: sync({ enabled: false }) });
    await click(session);
    await expectState(session, name, { button: '同步休市表', disabled: true, text: `休市表：${reason}|${OLD}`, calls: 0 });
    await close();
  }
}

async function caseRejected() {
  const error = '休市表同步沒有啟動，無法檢查';
  const { session, close } = await openPage({ holidaySync: sync(), requestHolidaySyncError: error });
  await click(session);
  await expectState(session, 'rejected', { ...IDLE, text: `休市表：無法同步：${error}|${OLD}`, calls: 1 });
  await close();
}

/** 查詢途中先收到事件：查詢回覆是舊的「閒置」，事件說「同步中」，以事件為準。 */
async function caseRace() {
  const script = `
    let bt;
    Object.defineProperty(window, '__bridgeTest', {
      get: () => bt,
      set(v) {
        bt = v;
        Object.defineProperty(v, 'holidaySync', {
          get() {
            v.emit('holiday-sync', ${JSON.stringify(sync({ running: true }))});
            return ${JSON.stringify(sync())};
          },
        });
      },
    });`;
  const { session, close } = await openPage({}, script);
  await expectState(session, 'race', { button: '同步中…', disabled: true, text: '休市表：同步中…' });
  await close();
}

if (shotsDir) await mkdir(shotsDir, { recursive: true });
server = await startServer(path.join(UI_DIR, 'fixtures', 'tw-events.json'));
try {
  edge = await launchEdge();
  for (const run of [caseUpdate, caseResults, caseDisabled, caseRejected, caseRace]) await run();
} finally {
  await edge?.close();
  await server.close({});
}
for (const f of failures) console.log(`${TAG} FAIL ${f}`);
console.log(`${TAG} VERDICT ${failures.length ? 'FAIL' : 'PASS'}`);
if (failures.length) process.exitCode = 1;
