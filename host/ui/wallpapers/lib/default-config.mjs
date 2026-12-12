// host/ui/wallpapers/lib/default-config.mjs
//
// 頁面共用的預設設定：內建的 config/wallpaper-config.default.json（與編進宿主的是同一份），其中休市表
// （`holidays`、`holidaySources`）換成宿主目前採用的那一份（change holiday-sync，design.md D3）。
// 五套桌布、時鐘、休市行事曆與設定視窗的年底提醒都經由這裡取得。需要 fetch（瀏覽器），Node 測試自備替身。

import { getHolidayTable, listen } from '../../bridge.js';

/** 內建預設設定檔的網址（相對本模組）。 */
export const DEFAULT_CONFIG_URL = new URL('../config/wallpaper-config.default.json', import.meta.url).href;

/** 等宿主回覆休市表的上限。桌布渲染總時限 30 秒，逾時就用內建的畫完。 */
const TABLE_TIMEOUT_MS = 2000;

async function readBuiltin(url) {
  let res;
  try {
    res = await fetch(url, { cache: 'no-store' });
  } catch (e) {
    throw new Error(`內建預設設定讀取失敗：${url}（${e?.message || e}）`);
  }
  if (!res.ok) {
    throw new Error(`內建預設設定讀取失敗：HTTP ${res.status} ${url}`);
  }
  return res.json();
}

/** 宿主採用的休市表 `{ revision, table }`；沒有宿主、指令失敗或逾時時版次為 0（宿主的版次從 1 起）。 */
async function adoptedTable() {
  const none = { revision: 0, table: null };
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('逾時')), TABLE_TIMEOUT_MS);
  });
  try {
    return (await Promise.race([getHolidayTable(), timeout])) ?? none;
  } catch (e) {
    console.warn('宿主的休市表讀取失敗，使用內建的：', e?.message || e);
    return none;
  } finally {
    clearTimeout(timer);
  }
}

async function loadWithRevision(url) {
  const [config, { revision, table }] = await Promise.all([readBuiltin(url), adoptedTable()]);
  return { revision, config: table ? { ...config, ...table } : config };
}

/** 讀預設設定並套用目前採用的休市表；內建檔讀不到就拋錯（桌布整張失敗、宿主保留舊圖）。 */
export async function loadDefaultConfig(url = DEFAULT_CONFIG_URL) {
  return (await loadWithRevision(url)).config;
}

/**
 * 載入預設設定，之後宿主採用更新的休市表時重新載入。先監聽再載入。版次只增不減，所以只採用版次更大的結果：
 * 較晚回來的舊結果、以及重新載入時指令失敗（版次 0），都不會蓋掉已載入的休市表。
 * @param {(config: object) => void} onConfig 每次採用新的設定
 * @param {(err: Error) => void} onError 載入失敗，而且還沒有任何可用的設定
 * @returns {{ ready: Promise<void>, stop: () => void }} `ready`＝第一次載入結束（不論成敗，不會 reject）
 */
export function followDefaultConfig(onConfig, onError) {
  let loaded = -1; // 還沒載入
  let stopped = false;
  let unlisten = () => {};

  async function load() {
    try {
      const next = await loadWithRevision(DEFAULT_CONFIG_URL);
      if (stopped || next.revision <= loaded) return;
      loaded = next.revision;
      onConfig(next.config);
    } catch (e) {
      if (!stopped && loaded < 0) onError(e);
    }
  }

  async function start() {
    try {
      unlisten = await listen('holiday-sync', (event) => {
        if (!stopped && event.payload.revision > loaded) load();
      });
      if (stopped) unlisten();
    } catch (e) {
      console.warn('休市表更新事件監聽失敗，重新開啟後才會換成新的休市表：', e?.message || e);
    }
    await load();
  }

  return {
    ready: start(),
    stop() {
      stopped = true;
      unlisten();
    },
  };
}
