// host/tools/lib/holiday-publish.mjs
//
// 休市表發布檔（docs/holidays.json）的內容規則；讀寫檔案在 ../publish-holidays.mjs。
// 程式端的驗證與採用在 host/src/holiday_sync.rs，`SCHEMA` 要與那裡一致。

import { isDeepStrictEqual } from 'node:util';

/** 發布檔格式版本。增加選填欄位維持原值；會讓已安裝的程式誤讀的改變才加 1（它們會停止採用並提示更新）。 */
export const SCHEMA = 1;

/**
 * 由預設設定檔與目前的發布檔（沒有就傳 null）算出新的發布檔物件。
 * 內容與目前相同時原樣回傳 `published`（版次不動）；不同時版次加 1，第一份是 1。
 */
export function nextPublished(config, published) {
  const { holidays, holidaySources } = config;
  if (published === null) return { schema: SCHEMA, revision: 1, holidays, holidaySources };
  // 版次算錯會讓已安裝的程式再也收不到更新，所以目前的版次不合法就停下來，不從 1 重來
  if (!Number.isSafeInteger(published.revision) || published.revision < 1) {
    throw new Error(`目前發布檔的 revision（${String(published.revision)}）不是正整數`);
  }
  // 使用者設定檔裡的舊版內建副本靠出處代碼辨認（config-holidays.mjs）；少了代碼，舊日期會被當成使用者自己加的
  const removed = Object.keys(published.holidaySources).filter((key) => !(key in holidaySources));
  if (removed.length > 0) {
    throw new Error(`holidaySources 的代碼只增不刪，缺少：${removed.join('、')}`);
  }
  const next = { schema: SCHEMA, revision: published.revision, holidays, holidaySources };
  if (isDeepStrictEqual(next, published)) return published;
  return { ...next, revision: published.revision + 1 };
}
