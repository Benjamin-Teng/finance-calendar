// host/tests/dynamic-order.test.mjs
//
// change dynamic-event-types-reorder task 1.2（design.md D2；spec finance-widgets「財經小工具顯示規則」）：
// 台股動態事件依設定 `dynamic_order` 分節，相鄰的日期類合併成一節。
//
// 執行：node --test host/tests/dynamic-order.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ORDER, mountDynamic, types } from './dynamic-harness.mjs';

const TODAY = '2026-12-16';
const TOMORROW = '2026-12-17';
/** 公司名稱設成類型鍵，代號順序刻意與任何預期的類型順序不同。 */
const event = (type, code, date = TODAY) => ({ type, code, name: type, date, note: '' });
const DATA = {
  events: [event('meeting', '1'), event('dividend', '2'), event('conference', '3'), event('earnings', '4')],
  punish: [{ code: '5', name: 'punish', start: TODAY, end: TODAY, times: 1, market: '上市' }],
  revenue: {
    ym: '2026-11',
    checked: TODAY,
    ranked: ['6'],
    items: [{ code: '6', name: 'revenue', revenue: 100000, mom: 1, yoy: 1, seen: TODAY }],
  },
};
const ALL = types(...DEFAULT_ORDER);
/** 各列的類型。 */
const shown = (w) => w.rows().map((row) => row.find((text) => /^\d /.test(text)).slice(2));

test('預設順序', (t) => {
  const w = mountDynamic(t, { today: TODAY, data: DATA, dynamicTypes: ALL });
  assert.deepEqual(w.heads(), ['財報・法說會・股東會・除權息｜近兩週', '處置股｜今日', '月營收｜11月']);
  assert.deepEqual(shown(w), DEFAULT_ORDER);
});

test('設定查詢失敗時用預設勾選與預設順序', (t) => {
  const w = mountDynamic(t, { today: TODAY, data: DATA, settings: null });
  assert.deepEqual(w.heads(), ['財報・法說會・股東會｜近兩週', '處置股｜今日', '月營收｜11月']);
  assert.deepEqual(shown(w), ['earnings', 'conference', 'meeting', 'punish', 'revenue']);
});

test('相鄰的日期類合併', (t) => {
  // 財報在明天、法說會在今天：合併的一節依日期混排，不是先列完一種再列另一種。
  const events = [event('earnings', '4', TOMORROW), event('conference', '3'), event('meeting', '1')];
  const w = mountDynamic(t, {
    today: TODAY,
    data: { ...DATA, events },
    dynamicTypes: { ...ALL, dividend: false },
    dynamicOrder: ['revenue', 'earnings', 'conference', 'punish', 'meeting', 'dividend'],
  });
  assert.deepEqual(w.heads(), ['月營收｜11月', '財報・法說會｜近兩週', '處置股｜今日', '股東會｜近兩週']);
  assert.deepEqual(shown(w), ['revenue', 'conference', 'earnings', 'punish', 'meeting']);
});

test('處置股與月營收相鄰時各自一節', (t) => {
  const w = mountDynamic(t, {
    today: TODAY,
    data: DATA,
    dynamicTypes: ALL,
    dynamicOrder: ['revenue', 'punish', 'earnings', 'conference', 'meeting', 'dividend'],
  });
  assert.deepEqual(w.heads(), ['月營收｜11月', '處置股｜今日', '財報・法說會・股東會・除權息｜近兩週']);
});

test('未勾選的類型不隔開兩側', (t) => {
  const order = ['earnings', 'punish', 'conference', 'meeting', 'dividend', 'revenue'];
  const w = mountDynamic(t, {
    today: TODAY,
    data: DATA,
    dynamicTypes: types('earnings', 'conference'),
    dynamicOrder: order,
  });
  assert.deepEqual(w.heads(), ['財報・法說會｜近兩週']);
  // 勾回處置股就隔成兩節，設定事件立即生效。
  w.applySettings(types('earnings', 'punish', 'conference'), order);
  assert.deepEqual(w.heads(), ['財報｜近兩週', '處置股｜今日', '法說會｜近兩週']);
});

test('同一天依排序', (t) => {
  const w = mountDynamic(t, {
    today: TODAY,
    data: DATA,
    dynamicTypes: types('earnings', 'conference', 'meeting', 'dividend'),
    dynamicOrder: ['dividend', 'conference', 'earnings', 'meeting', 'punish', 'revenue'],
  });
  assert.deepEqual(w.heads(), ['除權息・法說會・財報・股東會｜近兩週']);
  assert.deepEqual(shown(w), ['dividend', 'conference', 'earnings', 'meeting']);
});
