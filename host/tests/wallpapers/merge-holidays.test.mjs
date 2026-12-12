// host/tests/wallpapers/merge-holidays.test.mjs
//
// 休市表新舊資料合併（lib/config-holidays.mjs 的 `mergeThemeConfig`；spec wallpaper-themes
// 「休市表新舊資料合併」）。內建資料用本檔自訂的小休市表，不受日後更新內建休市表影響；真正的舊版設定檔
// 在 host/tests/settings-wallpaper.test.mjs「升級前寫出的舊設定檔」。
//
// 執行：node --test host/tests/wallpapers/merge-holidays.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { holidayOn, mergeThemeConfig } from '../../ui/wallpapers/lib/config-holidays.mjs';

const NEW_YEAR = { date: '2027-01-01', name: '元旦', src: 'official' };
const EXAM = { date: '2027-11-18', name: '大學入學考試', session: { open: '10:00', shift: 60 }, src: 'official' };
const XMAS = { date: '2027-12-24', name: '平安夜', half: true, close: '12:00', src: 'official' };

/** 內建預設：一個市場、一個年度。`year` 可換掉年度層的欄位。 */
function builtin(year = {}) {
  return {
    markets: [{ id: 'SEL', name: '首爾', tz: 'Asia/Seoul' }],
    holidaySources: { official: { name: '官方' } },
    holidays: { SEL: { 2027: { through: '2027-12-31', days: [NEW_YEAR, EXAM, XMAS], ...year } } },
  };
}

/** 使用者設定檔只含 SEL 2027 時的合併結果：`{ year, value, warnings }`。 */
function merge(defaults, userYear, extra = {}) {
  const { value, warnings } = mergeThemeConfig(defaults, { ...extra, holidays: { SEL: { 2027: userYear } } });
  return { year: value.holidays.SEL['2027'], value, warnings };
}

test('涵蓋範圍相同但內建有更新：採用內建新增的特殊交易時段與改過的內容', () => {
  const staleXmas = { date: '2027-12-24', name: '舊名稱', src: 'official' };
  const { year, value, warnings } = merge(builtin(), { through: '2027-12-31', days: [NEW_YEAR, staleXmas] });
  assert.deepEqual(year, { through: '2027-12-31', days: [NEW_YEAR, EXAM, XMAS] });
  assert.deepEqual(holidayOn(value, 'SEL', '2027-11-18').session, { open: '10:00', shift: 60 });
  assert.deepEqual(warnings, []);
});

test('內建已移除、仍在舊副本裡的日期不保留', () => {
  const stale = { date: '2027-05-03', name: '舊副本才有', src: 'official' };
  assert.deepEqual(merge(builtin(), { through: '2027-12-31', days: [NEW_YEAR, stale] }).year.days, [NEW_YEAR, EXAM, XMAS]);
});

test('使用者自己加的休市日：沒有 src 或 src 不是內建出處都保留，依日期排序', () => {
  const typhoon = { date: '2027-07-15', name: '臨時休市' };
  const noted = { date: '2027-03-02', name: '自己查的', src: 'mine' };
  // 使用者在自己的檔登記出處：判斷要看內建的 holidaySources，不是合併後的
  const { year, value, warnings } = merge(
    builtin(),
    { through: '2027-12-31', days: [typhoon, NEW_YEAR, noted] },
    { holidaySources: { mine: { name: '自己' } } },
  );
  assert.deepEqual(year.days, [NEW_YEAR, noted, typhoon, EXAM, XMAS]);
  assert.equal(holidayOn(value, 'SEL', '2027-07-15').status, 'closed');
  assert.deepEqual(warnings, []);
});

test('同一天兩邊都有：使用者拿掉 src 的內容優先，且只留一筆', () => {
  const mine = { date: '2027-12-24', name: '全天休市' };
  const { year, value, warnings } = merge(builtin(), { through: '2027-12-31', days: [NEW_YEAR, mine] });
  assert.deepEqual(year.days, [NEW_YEAR, EXAM, mine]);
  assert.equal(holidayOn(value, 'SEL', '2027-12-24').status, 'closed');
  assert.deepEqual(warnings, []);
});

test('使用者涵蓋得比內建晚：晚於內建 through 的日期保留（含有內建出處的），through 與 verified 用使用者的', () => {
  const defaults = builtin({ through: '2027-10-08', verified: false, days: [NEW_YEAR] });
  const onBoundary = { date: '2027-10-08', name: '舊副本', src: 'official' };
  const { year, warnings } = merge(defaults, { through: '2027-12-31', verified: true, days: [onBoundary, XMAS] });
  assert.deepEqual(year, { through: '2027-12-31', verified: true, days: [NEW_YEAR, XMAS] });
  assert.deepEqual(warnings, []);
});

test('使用者涵蓋得不比內建晚：through 與 verified 以內建為準', () => {
  for (const through of ['2027-10-08', '2027-12-31']) {
    const stale = { through, verified: false, days: [NEW_YEAR] };
    assert.deepEqual(merge(builtin(), stale).year, { through: '2027-12-31', days: [NEW_YEAR, EXAM, XMAS] }, through);
    assert.equal(merge(builtin({ verified: false }), { ...stale, verified: true }).year.verified, false, through);
  }
});

test('使用者的 through 不是真實日期：用內建的並記警告', () => {
  const { year, warnings } = merge(builtin(), { through: '2027-12-99', days: [] });
  assert.equal(year.through, '2027-12-31');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /SEL\.2027\.through（2027-12-99）/);
});

test('內建沒有的年度、市場照用使用者的整份內容，既有年度不受影響', () => {
  const y2028 = { through: '2028-06-30', verified: false, days: [{ date: '2028-01-03', name: '補假', src: 'official' }] };
  const { value, warnings } = mergeThemeConfig(builtin(), { holidays: { SEL: { 2028: y2028 } } });
  assert.deepEqual(value.holidays.SEL['2028'], y2028);
  assert.deepEqual(value.holidays.SEL['2027'], builtin().holidays.SEL['2027']);
  assert.deepEqual(warnings, []);
});

test('壞元素原樣保留並記警告；days 不是陣列時用內建並記警告', () => {
  const noDate = { name: '沒有日期' };
  const { year, warnings } = merge(builtin(), { through: '2027-12-31', days: [NEW_YEAR, null, noDate] });
  assert.deepEqual(year.days, [null, noDate, NEW_YEAR, EXAM, XMAS]);
  assert.match(warnings.join('\n'), /days\[0\] 型別應為物件/);
  assert.match(warnings.join('\n'), /days\[1\]\.date（undefined）/);

  const notArray = merge(builtin(), { through: '2027-12-31', days: 'x' });
  assert.deepEqual(notArray.year.days, [NEW_YEAR, EXAM, XMAS]);
  assert.equal(notArray.warnings.length, 1);
  assert.match(notArray.warnings[0], /days 型別應為 array/);
});

test('合併不改動內建預設與使用者設定', () => {
  const defaults = builtin();
  const config = { holidays: { SEL: { 2027: { through: '2027-10-08', days: [XMAS, { date: '2027-07-15', name: '臨時休市' }] } } } };
  const before = structuredClone({ defaults, config });
  mergeThemeConfig(defaults, config);
  assert.deepEqual({ defaults, config }, before);
});
