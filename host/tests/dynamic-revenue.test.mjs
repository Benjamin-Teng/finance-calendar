// host/tests/dynamic-revenue.test.mjs
//
// change dynamic-event-types-and-revenue task 3.2（design.md D7；spec monthly-revenue「台股動態事件顯示月營收」）：
// 月營收節的顯示期間、排序、金額與增減率格式、「新」標記。版面（兩行、不裁切）由
// host/tests/compare/measure-list-collapse.mjs 量測。
//
// 執行：node --test host/tests/dynamic-revenue.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { mountDynamic, types } from './dynamic-harness.mjs';

const item = (code, seen, values = {}) => ({ code, name: '公司', revenue: 100000, mom: 1, yoy: 1, seen, ...values });
const mountRevenue = (t, today, items, ym = '2026-11') =>
  mountDynamic(t, { today, data: { revenue: { ym, checked: today, ranked: [], items } }, dynamicTypes: types('revenue') });
const codes = (w) => w.rows().map((row) => row.find((text) => / 公司$/.test(text)).split(' ')[0]);

test('今天抓到', (t) => {
  const tsmc = { code: '2330', name: '台積電', revenue: 561906541, mom: -4.25, yoy: 63.52, seen: '2026-12-10' };
  const w = mountRevenue(t, '2026-12-10', [tsmc]);
  assert.deepEqual(w.rows(), [['12/10 (四)', '月營收', '2330 台積電', '新', '5,619 億・年增 63.5%・月減 4.3%']]);
  assert.match(w.html(), /--c:var\(--c-rev\)/);
  w.tick('2026-12-11'); // 跨日後「新」標記消失
  assert.deepEqual(w.rows(), [['12/10 (四)', '月營收', '2330 台積電', '5,619 億・年增 63.5%・月減 4.3%']]);
});

test('滿七天', (t) => {
  const w = mountRevenue(t, '2026-12-16', [item('1', '2026-12-10')]);
  assert.deepEqual(codes(w), ['1']);
  w.tick('2026-12-17');
  assert.deepEqual(codes(w), []);
});

test('滿七天：跨月', (t) => {
  const w = mountRevenue(t, '2027-01-03', [item('1', '2026-12-28')]);
  assert.deepEqual(codes(w), ['1']);
  w.tick('2027-01-04');
  assert.deepEqual(codes(w), []);
});

test('不標日期的公司', (t) => {
  const w = mountRevenue(t, '2026-12-17', [item('1', null)]);
  assert.deepEqual(codes(w), ['1']);
  w.tick('2026-12-18');
  assert.deepEqual(codes(w), []);
});

test('不標日期的公司：12 月營收顯示到次年 1/17', (t) => {
  const w = mountRevenue(t, '2027-01-17', [item('1', null)], '2026-12');
  assert.deepEqual(codes(w), ['1']);
  w.tick('2027-01-18');
  assert.deepEqual(codes(w), []);
});

/** 每列日期欄的文字；沒有日期欄的列是 `null`。 */
const dateCells = (w) =>
  [...w.html().matchAll(/<li[\s\S]*?<\/li>/g)].map((m) => m[0].match(/<span class="d">([^<]*)<\/span>/)?.[1] ?? null);

test('全部沒有日期時標題寫公布日不明且沒有日期欄', (t) => {
  // 有日期但已滿七天的公司不顯示，標題只看顯示中的列。
  const w = mountRevenue(t, '2026-12-17', [item('1', null), item('2', null), item('3', '2026-12-10')]);
  assert.deepEqual(w.heads(), ['月營收｜11月・公布日不明']);
  assert.deepEqual(dateCells(w), [null, null]);
  assert.deepEqual(w.rows()[0], ['月營收', '1 公司', '1.0 億・年增 1.0%・月增 1.0%']);
});

test('部分沒有日期時標題寫部分公布日不明且日期欄空白', (t) => {
  const w = mountRevenue(t, '2026-12-17', [item('1', null), item('2', '2026-12-11')]);
  assert.deepEqual(w.heads(), ['月營收｜11月・部分公布日不明']);
  assert.deepEqual(dateCells(w), ['12/11 (五)', '']);
});

test('都有日期時標題只寫月份', (t) => {
  // 沒有日期的公司過了 17 日不顯示，標題只看顯示中的列。
  const w = mountRevenue(t, '2026-12-18', [item('1', null), item('2', '2026-12-12')]);
  assert.deepEqual(w.heads(), ['月營收｜11月']);
  assert.deepEqual(dateCells(w), ['12/12 (六)']);
});

test('新的在前、不標日期的最後，同日維持資料順序', (t) => {
  const items = [item('5', null), item('9', '2026-12-10'), item('3', '2026-12-11'), item('1', null), item('2', '2026-12-10')];
  assert.deepEqual(codes(mountRevenue(t, '2026-12-12', items)), ['3', '9', '2', '5', '1']);
});

test('營收金額：100 億以上取整數、以下一位小數，未滿 0.1 億用萬元', (t) => {
  const cases = [
    [844300000, '8,443 億'],
    [10000000, '100 億'],
    [9990000, '99.9 億'],
    [10000, '0.1 億'],
    [9990, '999 萬'],
    [0, '0 萬'],
    [-9990, '-999 萬'],
    [-2345678, '-23.5 億'],
    [-10000000, '-100 億'],
  ];
  const w = mountRevenue(t, '2026-12-12', cases.map(([revenue], i) => item(String(i), null, { revenue })));
  assert.deepEqual(w.rows().map((row) => row.at(-1).split('・')[0]), cases.map(([, text]) => text));
});

test('增減率：正為增、負為減，取一位小數，空值顯示「—」', (t) => {
  const cases = [
    [63.52, '年增 63.5%'],
    [-4.25, '年減 4.3%'],
    [1.15, '年增 1.2%'],
    [0, '年增 0.0%'],
    [-100, '年減 100.0%'],
    [1234.56, '年增 1,234.6%'],
    [null, '年增 —'],
  ];
  const w = mountRevenue(t, '2026-12-12', cases.map(([yoy], i) => item(String(i), null, { yoy, mom: null })));
  assert.deepEqual(w.rows().map((row) => row.at(-1)), cases.map(([, text]) => `1.0 億・${text}・月增 —`));
});

test('沒有可顯示的月營收', (t) => {
  const punish = [{ code: '5', name: '處置公司', start: '2026-12-18', end: '2026-12-18', times: 1, market: '上市' }];
  const revenue = { ym: '2026-11', checked: '2026-12-18', ranked: [], items: [item('1', null)] };
  const mountWith = (data) =>
    mountDynamic(t, { today: '2026-12-18', data: { punish, ...data }, dynamicTypes: types('punish', 'revenue') });
  const expired = mountWith({ revenue });
  assert.deepEqual(expired.heads(), ['處置股｜今日', '月營收｜11月', '近期無月營收']);
  assert.equal(expired.rows().length, 1);
  // 從未抓到過：整個鍵不存在。
  assert.deepEqual(mountWith({}).heads(), ['處置股｜今日', '月營收', '近期無月營收']);
});
