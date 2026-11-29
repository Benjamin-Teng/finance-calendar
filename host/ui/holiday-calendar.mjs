// host/ui/holiday-calendar.mjs
//
// 休市行事曆小工具的資料模型（change holiday-calendar-widget，design.md D1–D3）：期間計算、月格、本月清單、
// 年格、涵蓋範圍提示與偏好正規化。純函式、不碰 DOM、不讀系統時鐘（「今天」由呼叫端傳入 'YYYY-MM-DD'）。
// 休市查詢沿用 `holidayOn`（與時鐘同源）；市場清單與順序沿用 `exchange-clock.mjs` 的 `EXCHANGES`。
//
// ## 名詞
//   code     市場簡寫（JP、KR、TW、HK、UK、US），對外一律用它；查休市表才換成 `EXCHANGES[].id`（TYO…）。
//   period   `{ view: 'month'|'year', year, month }`（month 為 1–12；年檢視也帶 month，翻頁與回到今天時保留）。
//   cell     月格／年格的一天：見各函式。標示（marks）只含 closed 與 half，open／unknown 與未知狀態一律不標。
//
// ## 函式
//   MARKETS                               → [{ id, code }]（顯示順序）
//   todayPeriod(view, today)              → period
//   shiftPeriod(period, delta)            → period（month 檢視 ±月、year 檢視 ±年）
//   monthGrid(config, year, month, markets, today) → 週陣列（每週 7 格，週日起算，含前後月補齊格）
//   monthHolidayList(config, year, month, markets) → [{ date, items: [mark] }]（只含本月）
//   yearGrid(config, year, markets, today)         → { year, months: [{ month, cells }] }
//   coverageNotes(config, markets, period)         → { loadFailed, notes }
//   normalizePrefs(input) / serializePrefs(prefs)  → 偏好（D3）

import { holidayOn } from './wallpapers/lib/config-holidays.mjs';
import { EXCHANGES } from './exchange-clock.mjs';

export const MARKETS = Object.freeze(EXCHANGES.map((e) => Object.freeze({ id: e.id, code: e.code })));

const ID_OF = new Map(MARKETS.map((m) => [m.code, m.id]));
const DEFAULT_VIEW = 'month';

const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** 'YYYY-MM-DD'（今天）拆成數字；格式不對回 null。 */
function parseDate(s) {
  const m = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
  return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
}

/** 傳入的簡寫清單依 `MARKETS` 順序去重並濾掉未知市場。 */
function selectedMarkets(markets) {
  const want = new Set(Array.isArray(markets) ? markets : []);
  return MARKETS.filter((m) => want.has(m.code));
}

/**
 * 某天各勾選市場的標示：`[{ code, status: 'closed'|'half', name, close? }]`（依 `MARKETS` 順序）。
 * 週末不查表（休市表只收平日）；config 為 null（讀取失敗）時一律無標示。
 */
function marksOn(config, selected, y, m, d) {
  if (!config || selected.length === 0) return [];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (dow === 0 || dow === 6) return [];
  const date = ymd(y, m, d);
  const out = [];
  for (const mk of selected) {
    const r = holidayOn(config, mk.id, date);
    if (r.status === 'closed') out.push({ code: mk.code, status: 'closed', name: r.name });
    else if (r.status === 'half') out.push({ code: mk.code, status: 'half', name: r.name, close: r.close });
  }
  return out;
}

/** 以今天算出顯示期間（今天所在的月或年）。`today` 格式不對時退回 1970-01。 */
export function todayPeriod(view, today) {
  const t = parseDate(today) ?? { y: 1970, m: 1 };
  return { view: view === 'year' ? 'year' : DEFAULT_VIEW, year: t.y, month: t.m };
}

/** 翻頁：月檢視前後移 `delta` 個月（跨年進位）、年檢視移 `delta` 年；不改原物件。 */
export function shiftPeriod(period, delta) {
  const n = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  if (period.view === 'year') return { ...period, year: period.year + n };
  const idx = period.year * 12 + (period.month - 1) + n;
  return { ...period, year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

/**
 * 月格：回傳週陣列，每週 7 格（週日起算）。格＝
 * `{ date, day, inMonth, weekend, today, marks }`；前後月補齊的格 `inMonth: false`（照樣標示，由顯示層決定淡化）。
 */
export function monthGrid(config, year, month, markets, today) {
  const selected = selectedMarkets(markets);
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = first.getUTCDay();
  const total = Math.ceil((lead + daysIn(year, month)) / 7) * 7;
  const weeks = [];
  for (let i = 0; i < total; i++) {
    const dt = new Date(Date.UTC(year, month - 1, 1 - lead + i));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    const dow = dt.getUTCDay();
    const date = ymd(y, m, d);
    if (dow === 0) weeks.push([]);
    weeks[weeks.length - 1].push({
      date,
      day: d,
      inMonth: y === year && m === month,
      weekend: dow === 0 || dow === 6,
      today: date === today,
      marks: marksOn(config, selected, y, m, d),
    });
  }
  return weeks;
}

/** 本月清單：依日期由早到晚，只列有標示的日子；`items` 為該日各市場標示（同 `monthGrid` 的 marks）。 */
export function monthHolidayList(config, year, month, markets) {
  const selected = selectedMarkets(markets);
  const out = [];
  for (let d = 1; d <= daysIn(year, month); d++) {
    const items = marksOn(config, selected, year, month, d);
    if (items.length > 0) out.push({ date: ymd(year, month, d), items });
  }
  return out;
}

/**
 * 年格：十二個月，每月 `cells`＝只含本月日期的格 `{ date, day, weekday, today, count, codes }`
 * （`weekday` 0＝週日，供顯示層補前導空格；`count`＝休市或半日市的市場數、`codes`＝這些市場簡寫）。
 */
export function yearGrid(config, year, markets, today) {
  const selected = selectedMarkets(markets);
  const months = [];
  for (let month = 1; month <= 12; month++) {
    const cells = [];
    for (let d = 1; d <= daysIn(year, month); d++) {
      const marks = marksOn(config, selected, year, month, d);
      const date = ymd(year, month, d);
      cells.push({
        date,
        day: d,
        weekday: new Date(Date.UTC(year, month - 1, d)).getUTCDay(),
        today: date === today,
        count: marks.length,
        codes: marks.map((x) => x.code),
      });
    }
    months.push({ month, cells });
  }
  return { year, months };
}

/**
 * 涵蓋範圍提示。回傳 `{ loadFailed, notes }`：
 *   - `config` 為 null（休市表讀取失敗）→ `{ loadFailed: true, notes: [] }`。
 *   - 否則 `loadFailed: false`；每個勾選市場在顯示期間（月檢視＝該月、年檢視＝該年）內，
 *     沒有該年度鍵 → `{ code, year, kind: 'no-year', text: 'HK 尚無 2030 年資料' }`；
 *     有年度鍵但期間末日晚於 `through` → `{ code, year, kind: 'through', through, text: 'HK 資料只到 2027-10-08' }`；
 *     年度標 `verified: false` → `{ code, year, kind: 'unverified', text: 'KR 資料待複核' }`（可與 through 提示並存）。
 *   `notes` 依 `MARKETS` 順序。超出範圍的日期本來就不標示（`holidayOn` 回 unknown）。
 */
export function coverageNotes(config, markets, period) {
  if (!config) return { loadFailed: true, notes: [] };
  const year = period.year;
  const end = period.view === 'year' ? ymd(year, 12, 31) : ymd(year, period.month, daysIn(year, period.month));
  const notes = [];
  for (const mk of selectedMarkets(markets)) {
    const years = config.holidays?.[mk.id];
    const y = years && typeof years === 'object' ? years[String(year)] : undefined;
    if (!y || typeof y !== 'object') {
      notes.push({ code: mk.code, year, kind: 'no-year', text: `${mk.code} 尚無 ${year} 年資料` });
    } else {
      if (typeof y.through === 'string' && end > y.through) {
        notes.push({ code: mk.code, year, kind: 'through', through: y.through, text: `${mk.code} 資料只到 ${y.through}` });
      }
      // 該年度標了 verified:false（待複核）：另列一則；已明列的休市標記照常
      if (y.verified === false) notes.push({ code: mk.code, year, kind: 'unverified', text: `${mk.code} 資料待複核` });
    }
  }
  return { loadFailed: false, notes };
}

/** 預設偏好：月檢視、六市場全開。 */
function defaultPrefs() {
  return { v: 1, view: DEFAULT_VIEW, markets: MARKETS.map((m) => m.code) };
}

/**
 * 偏好正規化：接受任意輸入（JSON 字串、物件、null、壞值），回傳合法偏好
 * `{ v: 1, view, markets }`。字串先 `JSON.parse`（失敗用預設）；欄位缺少時用該欄預設；
 * 欄位存在但格式不對（`view` 不是 month／year、`markets` 不是陣列或含任何未知代碼）整份退回預設
 * （月檢視、六市場全開）。合法的 `markets` 去重並依 `MARKETS` 順序，空陣列照留（使用者的選擇）。
 */
export function normalizePrefs(input) {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return defaultPrefs();
    }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return defaultPrefs();
  const known = new Set(MARKETS.map((m) => m.code));
  const viewOk = raw.view === undefined || raw.view === 'month' || raw.view === 'year';
  const marketsOk =
    raw.markets === undefined || (Array.isArray(raw.markets) && raw.markets.every((c) => known.has(c)));
  if (!viewOk || !marketsOk) return defaultPrefs();
  return {
    v: 1,
    view: raw.view === 'year' ? 'year' : DEFAULT_VIEW,
    markets: raw.markets === undefined ? defaultPrefs().markets : selectedMarkets(raw.markets).map((m) => m.code),
  };
}

/** 偏好序列化成要存進 `localStorage` 的字串（先正規化）；`normalizePrefs(serializePrefs(p))` 與 `normalizePrefs(p)` 相等。 */
export function serializePrefs(prefs) {
  return JSON.stringify(normalizePrefs(prefs));
}
