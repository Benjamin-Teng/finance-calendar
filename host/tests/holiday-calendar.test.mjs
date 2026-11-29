// host/tests/holiday-calendar.test.mjs
//
// 休市行事曆資料模型（host/ui/holiday-calendar.mjs，change holiday-calendar-widget）的單元測試：
// `node --test host/tests/holiday-calendar.test.mjs`。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MARKETS,
  coverageNotes,
  monthGrid,
  monthHolidayList,
  normalizePrefs,
  serializePrefs,
  shiftPeriod,
  todayPeriod,
  yearGrid,
} from '../ui/holiday-calendar.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CFG = JSON.parse(readFileSync(path.join(HERE, '..', 'ui', 'wallpapers', 'config', 'wallpaper-config.default.json'), 'utf8'));
const ALL = ['JP', 'KR', 'TW', 'HK', 'UK', 'US'];
const clone = (v) => JSON.parse(JSON.stringify(v));

/** 取月格中某天的格。 */
const cellOf = (weeks, date) => weeks.flat().find((c) => c.date === date);

/** 涵蓋範圍測試用的固定片段：HK 2027 只到 2027-10-08、只有 2027 一年；不依賴內建表日後更新。 */
const partialHk = () => ({
  markets: [{ id: 'HKG', tz: 'Asia/Hong_Kong' }],
  holidays: {
    HKG: {
      2027: { through: '2027-10-08', days: [{ date: '2027-10-01', name: '國慶日' }, { date: '2027-11-10', name: '補假' }] },
    },
  },
});

test('市場清單沿用時鐘的順序與簡寫', () => {
  assert.deepEqual(MARKETS.map((m) => m.code), ALL);
  assert.deepEqual(MARKETS.map((m) => m.id), ['TYO', 'SEL', 'TPE', 'HKG', 'LON', 'NYC']);
});

// ── 月檢視 ─────────────────────────────────────────────────────────────────────────────

test('月檢視：聖誕節多市場休市', () => {
  const weeks = monthGrid(CFG, 2026, 12, ALL, '2026-11-28');
  const c = cellOf(weeks, '2026-12-25');
  assert.equal(c.inMonth, true);
  assert.deepEqual(c.marks.map((m) => m.code), ['KR', 'TW', 'HK', 'UK', 'US']);
  assert.ok(c.marks.every((m) => m.status === 'closed'));
  const list = monthHolidayList(CFG, 2026, 12, ALL).find((e) => e.date === '2026-12-25');
  assert.deepEqual(list.items.map((m) => m.code), ['KR', 'TW', 'HK', 'UK', 'US']);
  assert.equal(list.items.find((m) => m.code === 'US').name, '聖誕節');
  assert.equal(list.items.find((m) => m.code === 'TW').name, '行憲紀念日');
});

test('月檢視：半日市', () => {
  const weeks = monthGrid(CFG, 2026, 12, ALL, '2026-11-28');
  const c = cellOf(weeks, '2026-12-24');
  assert.deepEqual(c.marks.map((m) => [m.code, m.status]), [['HK', 'half'], ['UK', 'half'], ['US', 'half']]);
  const list = monthHolidayList(CFG, 2026, 12, ALL).find((e) => e.date === '2026-12-24');
  assert.deepEqual(Object.fromEntries(list.items.map((m) => [m.code, m.close])), { HK: '12:00', UK: '12:30', US: '13:00' });
});

test('月檢視：今天', () => {
  const weeks = monthGrid(CFG, 2026, 11, ALL, '2026-11-28');
  assert.deepEqual(weeks.flat().filter((c) => c.today).map((c) => c.date), ['2026-11-28']);
  // 今天不在顯示的格子範圍內時沒有任何今天標示
  assert.equal(monthGrid(CFG, 2027, 3, ALL, '2026-11-28').flat().some((c) => c.today), false);
});

test('月檢視：週日起算、週末格與前後月補齊', () => {
  const weeks = monthGrid(CFG, 2026, 11, ALL, '2026-11-28'); // 2026-11-01 是週日
  assert.ok(weeks.every((w) => w.length === 7));
  assert.equal(weeks[0][0].date, '2026-11-01');
  assert.equal(weeks[0][0].weekend, true);
  assert.equal(weeks[0][1].weekend, false);
  assert.equal(weeks.at(-1).at(-1).date, '2026-12-05');
  assert.equal(weeks.at(-1).at(-1).inMonth, false);
  // 2026-12：12/1 是週二，前面補 11/29、11/30
  const dec = monthGrid(CFG, 2026, 12, ALL, '');
  assert.deepEqual(dec[0].slice(0, 3).map((c) => [c.date, c.inMonth]), [['2026-11-29', false], ['2026-11-30', false], ['2026-12-01', true]]);
  assert.equal(cellOf(dec, '2026-12-05').weekend, true);
  assert.equal(cellOf(dec, '2026-12-06').weekend, true);
});

// ── 年檢視與翻頁 ────────────────────────────────────────────────────────────────────────

test('年檢視：休市日標示', () => {
  const g = yearGrid(CFG, 2026, ALL, '2026-11-28');
  assert.deepEqual(g.months.map((m) => m.month), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(g.months[1].cells.length, 28);
  const xmas = g.months[11].cells.find((c) => c.date === '2026-12-25');
  assert.equal(xmas.count, 5);
  assert.deepEqual(xmas.codes, ['KR', 'TW', 'HK', 'UK', 'US']);
  assert.equal(xmas.weekday, 5);
  const eve = g.months[11].cells.find((c) => c.date === '2026-12-24');
  assert.equal(eve.count, 3);
  assert.equal(g.months[10].cells.find((c) => c.date === '2026-11-28').today, true);
  assert.equal(g.months[10].cells.find((c) => c.date === '2026-11-24').count, 0);
});

test('翻頁與回到今天', () => {
  const today = '2026-11-28';
  const p = todayPeriod('month', today);
  assert.deepEqual(p, { view: 'month', year: 2026, month: 11 });
  const next = shiftPeriod(p, 1);
  assert.deepEqual([next.year, next.month], [2026, 12]);
  assert.deepEqual(todayPeriod('month', today), p);
  // 跨年進位與退位
  assert.deepEqual(shiftPeriod({ view: 'month', year: 2026, month: 12 }, 1), { view: 'month', year: 2027, month: 1 });
  assert.deepEqual(shiftPeriod({ view: 'month', year: 2026, month: 1 }, -1), { view: 'month', year: 2025, month: 12 });
  assert.deepEqual(shiftPeriod({ view: 'month', year: 2026, month: 1 }, -13), { view: 'month', year: 2024, month: 12 });
  // 年檢視以年為單位，月份保留
  assert.deepEqual(shiftPeriod({ view: 'year', year: 2026, month: 11 }, 1), { view: 'year', year: 2027, month: 11 });
  assert.equal(todayPeriod('year', today).view, 'year');
});

test('預設月檢視', () => {
  assert.equal(normalizePrefs(null).view, 'month');
  assert.equal(normalizePrefs(undefined).view, 'month');
  assert.equal(todayPeriod(undefined, '2026-11-28').view, 'month');
  assert.deepEqual(normalizePrefs(null).markets, ALL);
});

// ── 篩選與偏好 ──────────────────────────────────────────────────────────────────────────

test('篩選：只看美股', () => {
  const weeks = monthGrid(CFG, 2026, 12, ['US'], '');
  assert.deepEqual(cellOf(weeks, '2026-12-25').marks.map((m) => m.code), ['US']);
  const list = monthHolidayList(CFG, 2026, 12, ['US']);
  assert.ok(list.every((e) => e.items.every((m) => m.code === 'US')));
  assert.ok(list.some((e) => e.date === '2026-12-25'));
  assert.equal(yearGrid(CFG, 2026, ['US'], '').months[11].cells.find((c) => c.date === '2026-12-25').count, 1);
});

test('篩選：全部關掉', () => {
  const weeks = monthGrid(CFG, 2026, 12, [], '');
  assert.ok(weeks.flat().every((c) => c.marks.length === 0));
  assert.deepEqual(monthHolidayList(CFG, 2026, 12, []), []);
  assert.ok(yearGrid(CFG, 2026, [], '').months.every((m) => m.cells.every((c) => c.count === 0)));
  assert.deepEqual(coverageNotes(CFG, [], { view: 'month', year: 2026, month: 12 }), { loadFailed: false, notes: [] });
  // 未知簡寫等同沒選
  assert.deepEqual(monthHolidayList(CFG, 2026, 12, ['XX']), []);
});

test('偏好：重新開啟保留', () => {
  const saved = serializePrefs({ v: 1, view: 'year', markets: ['JP'] });
  assert.deepEqual(normalizePrefs(saved), { v: 1, view: 'year', markets: ['JP'] });
  // 空陣列是合法選擇，必須保留
  assert.deepEqual(normalizePrefs(serializePrefs({ v: 1, view: 'month', markets: [] })), { v: 1, view: 'month', markets: [] });
  // 壞值：JSON 解析失敗、非物件、view 非法、markets 非陣列、未知與重複市場
  assert.deepEqual(normalizePrefs('{壞掉'), { v: 1, view: 'month', markets: ALL });
  assert.deepEqual(normalizePrefs('42'), { v: 1, view: 'month', markets: ALL });
  assert.deepEqual(normalizePrefs([]), { v: 1, view: 'month', markets: ALL });
  assert.deepEqual(normalizePrefs({ view: 'week', markets: 'US' }), { v: 1, view: 'month', markets: ALL });
  // 任何未知代碼或欄位格式不對：整份退回預設（不只濾掉未知代碼）
  const DEF = { v: 1, view: 'month', markets: ALL };
  assert.deepEqual(normalizePrefs({ view: 'year', markets: ['XX'] }), DEF);
  assert.deepEqual(normalizePrefs({ view: 'year', markets: ['JP', 'XX'] }), DEF);
  assert.deepEqual(normalizePrefs({ view: 'year', markets: ['US', 7] }), DEF);
  assert.deepEqual(normalizePrefs({ view: 'week', markets: ['JP'] }), DEF);
  assert.deepEqual(normalizePrefs({ view: 5, markets: [] }), DEF);
  // 合法值：去重並依 MARKETS 順序；空陣列保留
  assert.deepEqual(normalizePrefs({ view: 'year', markets: ['US', 'JP', 'US'] }), { v: 1, view: 'year', markets: ['JP', 'US'] });
  assert.deepEqual(normalizePrefs({ view: 'year', markets: [] }), { v: 1, view: 'year', markets: [] });
  // 往返等價
  const p = normalizePrefs({ view: 'year', markets: ['TW', 'HK'] });
  assert.deepEqual(normalizePrefs(serializePrefs(p)), p);
});

// ── 涵蓋範圍 ────────────────────────────────────────────────────────────────────────────

test('涵蓋：香港資料只到 10 月', () => {
  const cfg = partialHk();
  const r = coverageNotes(cfg, ALL, { view: 'month', year: 2027, month: 11 });
  assert.equal(r.loadFailed, false);
  const hk = r.notes.find((n) => n.code === 'HK');
  assert.equal(hk.text, 'HK 資料只到 2027-10-08');
  // 這份片段只有 HK 的資料；其他勾選市場沒有 2027 年度鍵
  assert.deepEqual(coverageNotes(cfg, ['HK'], { view: 'month', year: 2027, month: 11 }).notes.map((n) => n.text), ['HK 資料只到 2027-10-08']);
  // 期間完全在涵蓋內不提示
  assert.deepEqual(coverageNotes(cfg, ['HK'], { view: 'month', year: 2027, month: 10 }).notes.map((n) => n.text), ['HK 資料只到 2027-10-08']);
  assert.deepEqual(coverageNotes(cfg, ['HK'], { view: 'month', year: 2027, month: 9 }).notes, []);
  // 明列的日期即使晚於 through 也照標示（與時鐘一致），提示仍在；未明列的 11 月平日沒有標示
  const nov = monthGrid(cfg, 2027, 11, ['HK'], '');
  assert.deepEqual(cellOf(nov, '2027-11-10').marks.map((m) => [m.code, m.status, m.name]), [['HK', 'closed', '補假']]);
  assert.deepEqual(monthHolidayList(cfg, 2027, 11, ['HK']).map((e) => e.date), ['2027-11-10']);
  assert.deepEqual(cellOf(nov, '2027-11-11').marks, []);
  assert.deepEqual(nov.flat().filter((c) => c.inMonth && c.marks.length > 0).map((c) => c.date), ['2027-11-10']);
  // 明列的日期照樣標示
  assert.equal(cellOf(monthGrid(cfg, 2027, 10, ['HK'], ''), '2027-10-01').marks[0].status, 'closed');
});

test('涵蓋：尚無年度資料', () => {
  const r = coverageNotes(CFG, ALL, { view: 'year', year: 2030, month: 1 });
  assert.deepEqual(r.notes.map((n) => n.text), ALL.map((c) => `${c} 尚無 2030 年資料`));
  assert.ok(r.notes.every((n) => n.kind === 'no-year'));
  assert.ok(yearGrid(CFG, 2030, ALL, '').months.every((m) => m.cells.every((c) => c.count === 0)));
});

test('涵蓋：讀不到休市表', () => {
  const period = { view: 'month', year: 2026, month: 12 };
  assert.deepEqual(coverageNotes(null, ALL, period), { loadFailed: true, notes: [] });
  assert.ok(monthGrid(null, 2026, 12, ALL, '2026-12-01').flat().every((c) => c.marks.length === 0));
  assert.deepEqual(monthHolidayList(null, 2026, 12, ALL), []);
  assert.ok(yearGrid(null, 2026, ALL, '').months.every((m) => m.cells.every((c) => c.count === 0)));
});

test('涵蓋：內建表已涵蓋的期間沒有提示', () => {
  assert.deepEqual(coverageNotes(clone(CFG), ALL, { view: 'month', year: 2026, month: 12 }).notes, []);
});

test('涵蓋：待複核年度', () => {
  const mk = (verified) => {
    const y = { through: '2027-12-31', days: [{ date: '2027-12-24', name: '聖誕節前夕' }] };
    if (verified !== undefined) y.verified = verified;
    return { markets: [{ id: 'SEL', tz: 'Asia/Seoul' }], holidays: { SEL: { 2027: y } } };
  };
  const month = { view: 'month', year: 2027, month: 5 }; // 該月沒有明列日期
  const texts = (cfg, period) => coverageNotes(cfg, ['KR'], period).notes.map((n) => n.text);
  assert.deepEqual(texts(mk(false), month), ['KR 資料待複核']);
  assert.equal(coverageNotes(mk(false), ['KR'], month).notes[0].kind, 'unverified');
  assert.deepEqual(texts(mk(false), { view: 'year', year: 2027, month: 1 }), ['KR 資料待複核']);
  assert.deepEqual(texts(mk(undefined), month), []);
  assert.deepEqual(texts(mk(true), month), []);
  // 已明列的休市標記照常
  assert.equal(cellOf(monthGrid(mk(false), 2027, 12, ['KR'], ''), '2027-12-24').marks[0].status, 'closed');
  // 沒勾選該市場就沒有提示；年度鍵以外的年度不受影響
  assert.deepEqual(texts(mk(false), { view: 'month', year: 2026, month: 5 }), ['KR 尚無 2026 年資料']);
  assert.deepEqual(coverageNotes(mk(false), ['JP'], month).notes.map((n) => n.kind), ['no-year']);
});
