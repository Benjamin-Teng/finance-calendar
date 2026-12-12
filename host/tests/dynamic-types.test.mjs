// host/tests/dynamic-types.test.mjs
//
// change dynamic-event-types-and-revenue task 3.1（design.md D7；spec finance-widgets「財經小工具顯示規則」）：
// 台股動態事件只顯示設定 `dynamic_types` 勾選的類型，節的順序固定，全部取消時顯示提示。
//
// 執行：node --test host/tests/dynamic-types.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { mountDynamic, types } from './dynamic-harness.mjs';

const TODAY = '2026-12-16';
const event = (type, code) => ({ type, code, name: type, date: TODAY, note: '' });
const DATA = {
  events: [event('meeting', '1'), event('conference', '2'), event('dividend', '3'), event('earnings', '4')],
  punish: [{ code: '5', name: 'punish', start: TODAY, end: TODAY, times: 1, market: '上市' }],
  revenue: {
    ym: '2026-11',
    checked: TODAY,
    ranked: ['6'],
    items: [{ code: '6', name: 'revenue', revenue: 100000, mom: 1, yoy: 1, seen: TODAY }],
  },
};
const ALL = types('earnings', 'conference', 'meeting', 'dividend', 'revenue', 'punish');
const NONE_SELECTED = '尚未選擇事件類型 —— 可在設定視窗「內容」勾選';
/** 各列的類型（測試資料把公司名稱設成類型鍵）。 */
const shown = (w) => w.rows().map((row) => row.find((text) => /^\d /.test(text)).slice(2));

test('全部勾選：預告清單（同日依財報、除權息、法說會、股東會）→ 處置股 → 月營收', (t) => {
  const w = mountDynamic(t, { today: TODAY, data: DATA, dynamicTypes: ALL });
  assert.deepEqual(shown(w), ['earnings', 'dividend', 'conference', 'meeting', 'punish', 'revenue']);
  assert.deepEqual(w.heads(), ['財報・除權息・法說會・股東會｜近兩週', '處置股｜今日', '月營收｜11月']);
});

test('取消勾選的類型不顯示', (t) => {
  const w = mountDynamic(t, { today: TODAY, data: DATA, dynamicTypes: ALL });
  w.applySettings({ ...ALL, punish: false, conference: false });
  assert.deepEqual(shown(w), ['earnings', 'dividend', 'meeting', 'revenue']);
  assert.deepEqual(w.heads(), ['財報・除權息・股東會｜近兩週', '月營收｜11月']);

  for (const key of Object.keys(ALL)) {
    w.applySettings(types(key));
    assert.deepEqual(shown(w), [key], `只勾選 ${key}`);
    assert.equal(w.heads().length, 1, `只勾選 ${key} 時只有一節`);
  }
});

test('全部取消顯示提示', (t) => {
  const w = mountDynamic(t, { today: TODAY, data: DATA, dynamicTypes: types() });
  assert.deepEqual(w.rows(), []);
  assert.deepEqual(w.heads(), [NONE_SELECTED]);
  w.applySettings(types('punish'));
  assert.deepEqual(shown(w), ['punish']);
});

test('還沒有資料時全部取消也顯示提示，勾回一項恢復無資料提示', (t) => {
  const w = mountDynamic(t, { today: TODAY, data: null, dynamicTypes: types() });
  assert.deepEqual(w.heads(), [NONE_SELECTED]);
  w.applySettings(types('earnings'));
  assert.equal(w.heads().length, 1);
  assert.match(w.heads()[0], /^尚無資料/);
  w.applySettings(types());
  assert.deepEqual(w.heads(), [NONE_SELECTED]);
});
