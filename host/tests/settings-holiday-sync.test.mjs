// host/tests/settings-holiday-sync.test.mjs
//
// 設定視窗「同步休市表」的純邏輯（host/ui/settings-holiday-sync.mjs，change holiday-sync design.md D6）與同步後
// 年底提醒的重算。頁面接線由 host/tests/compare/verify-settings-holiday-sync.mjs 在瀏覽器驗證。
//
// 執行：node --test host/tests/settings-holiday-sync.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';

import { holidaySyncDisplay, syncErrorNote, syncReplyNote } from '../ui/settings-holiday-sync.mjs';
import { NOT_FETCHED_ISOLATED, NOT_FETCHED_OFF } from '../ui/settings-fetch.mjs';
import { holidayNoticeText, holidayReminder, marketNames } from '../ui/settings-wallpaper.mjs';

const CONFIG = { markets: [{ id: 'TYO', name: '東京' }, { id: 'HKG', name: '香港' }] };
const names = marketNames(CONFIG);
const ACTIVE = { kind: 'active' };
const LAST = new Date(2026, 11, 12, 9, 5); // 本機時間
const sync = (over = {}) => ({
  running: false,
  enabled: true,
  revision: 2,
  last_success: LAST.toISOString(),
  outcome: { kind: 'up_to_date' },
  ...over,
});
const display = (over = {}, args = {}) => holidaySyncDisplay({ sync: sync(over), status: ACTIVE, names, ...args });

test('同步中停用按鈕', () => {
  const d = display({ running: true, outcome: { kind: 'failed', reason: 'network' } });
  assert.deepEqual(d.button, { text: '同步中…', disabled: true });
  assert.equal(d.text, '休市表：同步中…');
  assert.deepEqual(display().button, { text: '同步休市表', disabled: false });
  assert.equal(display({}, { requesting: true }).button.disabled, true, '要求還在途時不能連按');
});

test('各種結果的文字', () => {
  const at = (outcome, over = {}) => {
    const { text, detail, tone } = display({ outcome, ...over });
    return [text, ...detail, tone];
  };
  assert.deepEqual(at({ kind: 'updated', markets: ['TYO', 'HKG'] }), [
    '休市表：已更新：東京、香港', '上次檢查：2026-12-12 09:05', 'ok',
  ]);
  assert.deepEqual(at({ kind: 'up_to_date' }), ['休市表：已是最新', '上次檢查：2026-12-12 09:05', 'ok']);
  for (const [reason, text] of [
    ['network', '無法連線，稍後會自動再試'],
    ['invalid', '下載的資料有誤，沿用目前的休市表'],
    ['needs_update', '需要先更新程式'],
    ['save', '無法存檔，稍後會自動再試'],
  ]) {
    assert.deepEqual(at({ kind: 'failed', reason }), [`休市表：${text}`, '上次成功檢查：2026-12-12 09:05', 'warn']);
  }
  assert.deepEqual(at({ kind: 'failed', reason: 'network' }, { last_success: null }), [
    '休市表：無法連線，稍後會自動再試', 'warn',
  ]);
  assert.deepEqual(at(null, { last_success: null }), ['休市表：尚未檢查', 'off']);
});

test('未啟用時停用，原因與抓取狀態相同', () => {
  for (const [kind, reason] of [['off_by_setting', NOT_FETCHED_OFF], ['off_isolated', NOT_FETCHED_ISOLATED]]) {
    // 抓取狀態依當下設定現算，比同步狀態的 enabled 早知道。
    const d = display({ enabled: true }, { status: { kind } });
    assert.equal(d.button.disabled, true);
    assert.equal(d.text, `休市表：${reason}`);
    assert.equal(d.tone, 'off');
  }
  const unknown = display({ enabled: false }, { status: null });
  assert.equal(unknown.button.disabled, true);
  assert.equal(unknown.text, '休市表：抓取未啟用，無法同步');
});

test('同步狀態查不到時可以按，由宿主決定', () => {
  const d = display({}, { sync: null });
  assert.equal(d.text, '休市表：查詢失敗');
  assert.equal(d.button.disabled, false);
});

test('要求被拒的說明', () => {
  assert.equal(syncReplyNote({ outcome: 'started' }), null);
  assert.equal(syncReplyNote({ outcome: 'already_running' }), null);
  assert.equal(syncReplyNote({ outcome: 'disabled' }), '抓取未啟用，無法同步');
  const note = syncErrorNote('休市表同步沒有啟動，無法檢查');
  assert.equal(display({}, { note }).text, '休市表：無法同步：休市表同步沒有啟動，無法檢查');
});

test('更新後提醒重算：補上明年的市場不再列出，全部補齊就不提示', () => {
  const year = (y) => ({ through: `${y}-12-31`, days: [] });
  const config = (hkg) => ({
    ...CONFIG,
    holidays: { TYO: { 2026: year(2026), 2027: year(2027) }, HKG: hkg },
    holidaySources: {},
  });
  const before = holidayReminder(config({ 2026: year(2026) }), null, '2026-12-12');
  assert.deepEqual(before.markets.map((m) => m.id), ['HKG']);
  const text = holidayNoticeText(before);
  for (const part of ['香港（HKG）沒有 2027 年的資料', '「同步休市表」', '代表交易所尚未公布']) assert.ok(text.includes(part), text);

  assert.equal(holidayReminder(config({ 2026: year(2026), 2027: year(2027) }), null, '2026-12-12'), null);
});
