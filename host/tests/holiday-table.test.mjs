// host/tests/holiday-table.test.mjs
//
// 頁面取得「目前採用的休市表」（change holiday-sync，design.md D3／D5）：lib/default-config.mjs 的載入與
// 重新載入，以及時鐘、休市行事曆、桌布繪圖模組是否真的用到它。bridge.js 用真的（fixture 模式），
// 宿主的回覆由 `__bridgeTest.holidayTable` 指定，事件由 `__bridgeTest.emit` 送出。
//
// 執行：node --test host/tests/holiday-table.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.window = {};
const { loadDefaultConfig, followDefaultConfig, DEFAULT_CONFIG_URL } = await import(
  '../ui/wallpapers/lib/default-config.mjs'
);
const { holidayOn, mergeThemeConfig } = await import('../ui/wallpapers/lib/config-holidays.mjs');
const { mount: mountClock } = await import('../ui/widgets/clock.js');
const { mount: mountCalendar } = await import('../ui/widgets/custom1.js');
const { drawAstrolabe } = await import('../ui/wallpapers/lib/astrolabe-draw.mjs');
const { drawTearoff } = await import('../ui/wallpapers/lib/tearoff-draw.mjs');
const { drawSkyline } = await import('../ui/wallpapers/lib/skyline-draw.mjs');
const { prepareIntraday } = await import('../ui/wallpapers/lib/intraday-page.mjs');

const bridge = window.__bridgeTest;
const BUILTIN = JSON.parse(readFileSync(new URL(DEFAULT_CONFIG_URL), 'utf8'));

let fetches = 0;
let fetchOk = true;
globalThis.fetch = async () => {
  fetches += 1;
  return { ok: fetchOk, status: fetchOk ? 200 : 404, json: async () => structuredClone(BUILTIN) };
};

/** 內建表加上一天休市（預設為 2026-12-14 週一的紐約與香港），包成宿主的回覆。 */
function reply(revision, date = '2026-12-14', name = '臨時休市') {
  const holidays = structuredClone(BUILTIN.holidays);
  for (const id of ['NYC', 'HKG']) holidays[id]['2026'].days.push({ date, name, src: 'synced' });
  return { revision, table: { holidays, holidaySources: { ...BUILTIN.holidaySources, synced: { title: '同步' } } } };
}

/** 設定 `get_holiday_table` 的回覆；傳函式時每次查詢都呼叫（可拋錯或回傳 Promise）。 */
function setReply(value) {
  Object.defineProperty(bridge, 'holidayTable', {
    configurable: true,
    get: typeof value === 'function' ? value : () => value,
  });
}
const emit = (revision) =>
  bridge.emit('holiday-sync', { running: false, enabled: true, revision, last_success: null, outcome: null });
const settle = () => new Promise((r) => setTimeout(r, 5));

test.beforeEach((t) => {
  fetches = 0;
  fetchOk = true;
  setReply({ revision: 1, table: null });
  t.mock.method(console, 'warn', () => {});
});

function follow(t) {
  const seen = { configs: [], errors: [] };
  const f = followDefaultConfig((c) => seen.configs.push(c), (e) => seen.errors.push(e));
  t.after(f.stop);
  return Object.assign(seen, f);
}

test('套用同步後的休市表：只換休市表與出處，其他設定仍是內建', async () => {
  assert.deepEqual(await loadDefaultConfig(), BUILTIN, '採用內建時不變');
  const r = reply(2);
  setReply(r);
  assert.deepEqual(await loadDefaultConfig(), { ...BUILTIN, ...r.table });
});

test('桌布繪圖模組都以目前採用的休市表為預設設定', async () => {
  setReply(reply(2));
  for (const draw of [drawAstrolabe, drawTearoff, drawSkyline, prepareIntraday]) {
    let defaults;
    const env = {
      withDefaults(d) {
        defaults = d;
        throw new Error('到此為止');
      },
    };
    await assert.rejects(draw(env, {}), /到此為止/, draw.name);
    assert.equal(holidayOn(defaults, 'NYC', '2026-12-14').status, 'closed', draw.name);
  }
});

test('指令失敗時用內建', async () => {
  setReply(() => {
    throw new Error('休市表狀態尚未就緒');
  });
  assert.deepEqual(await loadDefaultConfig(), BUILTIN);
});

test('指令沒有回應時，兩秒後用內建，渲染不會卡住', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  setReply(() => new Promise(() => {}));
  const loading = loadDefaultConfig();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  t.mock.timers.tick(2000);
  assert.deepEqual(await loading, BUILTIN);
});

test('收到新版時重新載入，版次沒變不重新載入', async (t) => {
  const seen = follow(t);
  await seen.ready;
  assert.equal(seen.configs.length, 1);
  assert.equal(fetches, 1);

  emit(1);
  await settle();
  assert.equal(fetches, 1, '版次相同不重新載入');

  setReply(reply(2));
  emit(2);
  await settle();
  assert.equal(seen.configs.length, 2);
  assert.equal(holidayOn(seen.configs[1], 'NYC', '2026-12-14').status, 'closed');

  emit(2);
  await settle();
  assert.equal(fetches, 2);

  seen.stop();
  setReply(reply(3));
  emit(3);
  await settle();
  assert.equal(seen.configs.length, 2, '停止後不再回呼');
});

test('重新載入失敗時保留已載入的休市表，下一次事件再試', async (t) => {
  setReply(reply(2));
  const seen = follow(t);
  await seen.ready;

  setReply(() => {
    throw new Error('失敗');
  });
  emit(3);
  await settle();
  fetchOk = false;
  emit(3);
  await settle();
  assert.equal(seen.configs.length, 1);
  assert.equal(seen.errors.length, 0);

  fetchOk = true;
  setReply(reply(3));
  emit(3);
  await settle();
  assert.equal(seen.configs.length, 2);
});

test('載入途中收到新版：較晚回來的舊結果不會蓋掉新的', async (t) => {
  let releaseOld;
  setReply(() => new Promise((r) => (releaseOld = r)));
  const seen = follow(t);
  await settle();
  setReply(reply(2));
  emit(2);
  await settle();
  releaseOld({ revision: 1, table: null });
  await seen.ready;
  await settle();
  assert.equal(seen.configs.length, 1);
  assert.equal(holidayOn(seen.configs[0], 'NYC', '2026-12-14').status, 'closed');
});

test('第一次就讀不到內建設定時回報錯誤', async (t) => {
  fetchOk = false;
  const seen = follow(t);
  await seen.ready;
  assert.equal(seen.configs.length, 0);
  assert.equal(seen.errors.length, 1);
});

test('使用者自加日期仍保留：與同步後的休市表合併', async () => {
  setReply(reply(2));
  const user = {
    holidays: {
      NYC: {
        2026: {
          through: '2026-12-31',
          days: [
            { date: '2026-12-15', name: '我的休市' },
            { date: '2026-12-25', name: '聖誕節', src: BUILTIN.holidays.NYC['2026'].days[0].src },
          ],
        },
      },
    },
  };
  const { value } = mergeThemeConfig(await loadDefaultConfig(), user);
  assert.equal(holidayOn(value, 'NYC', '2026-12-15').name, '我的休市');
  assert.equal(holidayOn(value, 'NYC', '2026-12-14').name, '臨時休市');
});

// ── 時鐘與休市行事曆：以最小的 DOM 測試樁掛載真正的模組 ──

function element(tag = 'div') {
  const classes = new Set();
  const listeners = {};
  return {
    tag,
    children: [],
    dataset: {},
    hidden: false,
    textContent: '',
    set className(v) {
      classes.clear();
      v.split(' ').filter(Boolean).forEach((c) => classes.add(c));
    },
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    get childElementCount() {
      return this.children.length;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
    setAttribute() {},
    addEventListener: (name, fn) => (listeners[name] = fn),
    click: () => listeners.click(),
    /** 子孫中帶有 `cls` 的節點。 */
    all(cls) {
      return this.children.flatMap((c) => [...(c.classList.contains(cls) ? [c] : []), ...c.all(cls)]);
    },
  };
}

function mountWidget(t, mount) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-14T15:00:00Z') });
  globalThis.document = {
    hidden: false,
    createElement: element,
    createDocumentFragment: element,
    addEventListener() {},
    removeEventListener() {},
  };
  const container = element();
  t.after(mount(container, { common: { applyAppearance() {} }, settings: {}, onSettings() {} }));
  return container;
}

test('時鐘：新的休市表把今天列為紐約休市後，隨即變成收盤', async (t) => {
  const container = mountWidget(t, mountClock);
  await settle();
  const us = () => container.all('xrow')[5].classList.contains('open');
  assert.equal(us(), true, '前提：紐約週一 10:00 開盤');
  setReply(reply(2));
  emit(2);
  await settle();
  assert.equal(us(), false);
});

test('休市行事曆：新的休市表隨即標示，期間與市場篩選不變；重新載入失敗時保留', async (t) => {
  const container = mountWidget(t, mountCalendar);
  await settle();
  container.all('hc-next')[0].click(); // 翻到 2027 年 1 月
  container.all('hc-prev')[0].click();
  container.all('hc-prev')[0].click(); // 停在 2026 年 11 月，不是今天所在的月份
  for (const code of ['JP', 'KR', 'TW', 'UK', 'US']) container.all(`mk-${code}`).find((b) => b.classList.contains('hc-mk')).click();

  const state = () => ({
    period: container.all('hc-period')[0].textContent,
    view: container.dataset.view,
    config: container.dataset.config,
    on: container.all('hc-mk').filter((b) => !b.classList.contains('off')).map((b) => b.dataset.code),
    marks: container.all('hc-cell').find((c) => c.dataset.date === '2026-11-18').all('hc-m').map((m) => m.dataset.code),
  });
  const before = { period: '2026 年 11 月', view: 'month', config: 'ok', on: ['HK'], marks: [] };
  assert.deepEqual(state(), before);

  setReply(reply(2, '2026-11-18'));
  emit(2);
  await settle();
  assert.deepEqual(state(), { ...before, marks: ['HK'] });

  fetchOk = false;
  emit(3);
  await settle();
  assert.deepEqual(state(), { ...before, marks: ['HK'] });
});
