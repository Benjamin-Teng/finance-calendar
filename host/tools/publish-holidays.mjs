// host/tools/publish-holidays.mjs
//
// 由預設設定檔的 `holidays`、`holidaySources` 產生休市表發布檔 docs/holidays.json（GitHub Pages 發布，
// 已安裝的程式每月下載一次；同一份檔也編進執行檔，提供內建的版次）。
//
//   node host/tools/publish-holidays.mjs
//
// 改過 host/ui/wallpapers/config/wallpaper-config.default.json 的休市表就要執行；沒執行時
// host/tests/publish-holidays.test.mjs 會失敗。內容沒變就不寫檔，版次不動。

import { readFileSync, writeFileSync } from 'node:fs';
import { nextPublished } from './lib/holiday-publish.mjs';

const CONFIG = new URL('../ui/wallpapers/config/wallpaper-config.default.json', import.meta.url);
const PUBLISHED = new URL('../../docs/holidays.json', import.meta.url);

/** 讀目前的發布檔；只有檔案不存在才當成沒有，內容損壞要報錯，以免版次從 1 重來。 */
function readPublished() {
  try {
    return JSON.parse(readFileSync(PUBLISHED, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

const published = readPublished();
const next = nextPublished(JSON.parse(readFileSync(CONFIG, 'utf8')), published);
if (next === published) {
  console.log(`休市表沒有變動，維持 revision ${published.revision}`);
} else {
  writeFileSync(PUBLISHED, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`已寫入 docs/holidays.json，revision ${next.revision}`);
}
