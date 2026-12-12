// host/tests/publish-holidays.test.mjs
//
// 休市表發布檔（docs/holidays.json）與產生規則（host/tools/lib/holiday-publish.mjs）。
// 執行：node --test host/tests/publish-holidays.test.mjs
// 比對的是解析後的內容，與 checkout 的換行無關。

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nextPublished } from '../tools/lib/holiday-publish.mjs';

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const config = readJson('../ui/wallpapers/config/wallpaper-config.default.json');
const published = readJson('../../docs/holidays.json');

test('發布檔與內建資料一致', () => {
  const hint = '休市表改過後要執行 node host/tools/publish-holidays.mjs';
  assert.deepEqual(published.holidays, config.holidays, hint);
  assert.deepEqual(published.holidaySources, config.holidaySources, hint);
  assert.deepEqual(Object.keys(published), ['schema', 'revision', 'holidays', 'holidaySources']);
  assert.equal(published.schema, 1);
  assert.ok(Number.isSafeInteger(published.revision) && published.revision >= 1);
});

test('內容有變才升版', () => {
  const holidays = { HKG: { 2027: { through: '2027-12-31', days: [] } } };
  const holidaySources = { hkex: { title: 'HKEX' } };
  const cfg = { version: 1, holidays, holidaySources, phrases: {} };
  const first = nextPublished(cfg, null);
  assert.deepEqual(first, { schema: 1, revision: 1, holidays, holidaySources });

  const current = { ...first, revision: 7 };
  assert.equal(nextPublished(cfg, current), current, '內容相同時原樣回傳');
  assert.equal(nextPublished({ ...cfg, phrases: { a: 1 } }, current), current, '其他設定不影響版次');

  const more = { HKG: { ...holidays.HKG, 2028: { through: '2028-12-31', days: [] } } };
  assert.deepEqual(nextPublished({ ...cfg, holidays: more }, current), {
    schema: 1,
    revision: 8,
    holidays: more,
    holidaySources,
  });
  const sources = { hkex: { title: 'HKEX', checked: '2027-11-01' } };
  assert.equal(nextPublished({ ...cfg, holidaySources: sources }, current).revision, 8);
});

test('出處代碼只增不刪', () => {
  const [removed] = Object.keys(config.holidaySources);
  const holidaySources = { ...config.holidaySources, 'new-source': { title: '新出處' } };
  assert.equal(nextPublished({ ...config, holidaySources }, published).revision, published.revision + 1);
  delete holidaySources[removed];
  assert.throws(
    () => nextPublished({ ...config, holidaySources }, published),
    (e) => e.message.includes(removed),
  );
});

test('目前發布檔的版次不合法時停止', () => {
  for (const revision of [undefined, 0, 1.5, '3']) {
    assert.throws(() => nextPublished(config, { ...published, revision }), /revision/);
  }
});
