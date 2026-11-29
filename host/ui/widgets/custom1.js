// host/ui/widgets/custom1.js
//
// 休市行事曆小工具（change holiday-calendar-widget，design.md D4–D6）：六個市場的年度休市表畫成月檢視
// 或年檢視，可逐一開關市場。資料模型在 `../holiday-calendar.mjs`（純函式，測試見
// host/tests/holiday-calendar.test.mjs），本檔只把結果畫成 DOM 並接按鈕事件。
//
// - 休市表讀內建的 wallpaper-config.default.json（與時鐘同源，只讀內建預設）；讀到之前日期格照常顯示、
//   不標示，讀取失敗時另顯示「休市表讀取失敗」。
// - 不吃快照：custom1 雖然仍訂閱同名通道，`ctx.snapshot`／`ctx.onData` 用不到。
// - 版面：頂列（標題＋期間）與按鈕列固定，市場開關鈕、日期格、清單、年格與底部提示都在 `.scroll-area`
//   內原生捲動。頂列沿用 `.panel > header > .ttl`，編輯版面時標題讓位給右上角字級鈕的既有規則直接適用。
// - 偏好（檢視、市場）存 `localStorage` 的 `fc-holiday-calendar`，讀寫一律經 `normalizePrefs`；
//   `localStorage` 不可用（拋錯）時照預設運作。顯示期間不存，每次開啟回到今天。
// - 「今天」＝本機日期；每分鐘與 `visibilitychange` 重算，跨日時重畫（顯示的期間不跟著跳，D6）。
// - 視窗不可聚焦、只有滑鼠：控制項一律是 `<button>`。

import {
  MARKETS,
  todayPeriod,
  shiftPeriod,
  monthGrid,
  monthHolidayList,
  yearGrid,
  coverageNotes,
  normalizePrefs,
  serializePrefs,
} from '../holiday-calendar.mjs';
import { loadDefaultConfig } from '../wallpapers/lib/default-config.mjs';

export const PREFS_KEY = 'fc-holiday-calendar';
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

const pad2 = (n) => String(n).padStart(2, '0');

/** 本機日期 'YYYY-MM-DD'（零參數 `new Date()`，測試以固定時間覆寫）。 */
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function readPrefs() {
  try {
    return normalizePrefs(window.localStorage.getItem(PREFS_KEY));
  } catch {
    return normalizePrefs(null);
  }
}

function writePrefs(prefs) {
  try {
    window.localStorage.setItem(PREFS_KEY, serializePrefs(prefs));
  } catch {
    // localStorage 不可用：本次照常運作，只是下次開啟不保留。
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text, label) {
  const b = el('button', className, text);
  b.type = 'button';
  if (label) {
    b.title = label;
    b.setAttribute('aria-label', label);
  }
  return b;
}

/** 清單與提示用的日期文字：'12/24（四）'。 */
function listDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${m}/${d}（${WEEKDAYS[dow]}）`;
}

function markTitle(mark) {
  return mark.status === 'half' ? `${mark.code} ${mark.name}（半日市，${mark.close} 收盤）` : `${mark.code} ${mark.name}（休市）`;
}

/**
 * @param {HTMLElement} container widget.html 建立的內容容器。
 * @param {{ common: typeof import('../common.js'), settings: object,
 *   onSettings: (fn: (settings: object) => void) => void }} ctx widget.html 組好的執行環境。
 * @returns {() => void} 卸載函式（清掉計時器與事件）。
 */
export function mount(container, ctx) {
  const { common } = ctx;
  common.applyAppearance(ctx.settings);
  ctx.onSettings((settings) => common.applyAppearance(settings));

  container.classList.add('panel', 'hcal');

  // ── 固定區：頂列（標題＋期間）與按鈕列 ──
  const header = el('header');
  const ttl = el('div', 'ttl', '休市行事曆');
  const periodEl = el('div', 'sub hc-period');
  header.append(ttl, periodEl);

  const bar = el('div', 'hc-bar');
  const prevBtn = button('hc-prev', '‹', '上一期');
  const todayBtn = button('hc-today', '今天', '回到今天');
  const nextBtn = button('hc-next', '›', '下一期');
  const monthBtn = button('hc-view hc-view-month', '月', '月檢視');
  const yearBtn = button('hc-view hc-view-year', '年', '年檢視');
  const nav = el('div', 'hc-nav');
  nav.append(prevBtn, todayBtn, nextBtn);
  const views = el('div', 'hc-views');
  views.append(monthBtn, yearBtn);
  bar.append(nav, views);

  // ── 捲動區：市場開關鈕、月格＋清單或年格、底部提示 ──
  const body = el('div', 'scroll-area hc-body');
  const marketsEl = el('div', 'hc-markets');
  const marketBtns = MARKETS.map(({ code }) => {
    const b = button(`hc-mk mk-${code}`, undefined, `${code}：顯示／隱藏`);
    b.dataset.code = code;
    b.append(el('span', 'hc-sw'), el('span', 'hc-code', code));
    b.addEventListener('click', () => toggleMarket(code));
    marketsEl.append(b);
    return b;
  });
  const viewEl = el('div', 'hc-view-body');
  const notesEl = el('div', 'hc-notes');
  body.append(marketsEl, viewEl, notesEl);

  container.append(header, bar, body);

  let prefs = readPrefs();
  let today = localToday();
  let period = todayPeriod(prefs.view, today);
  let config = null;
  let configState = 'loading'; // 'loading'｜'ok'｜'failed'
  let disposed = false;

  function savePrefs() {
    writePrefs(prefs);
  }

  function toggleMarket(code) {
    const on = new Set(prefs.markets);
    if (on.has(code)) on.delete(code);
    else on.add(code);
    prefs = normalizePrefs({ view: prefs.view, markets: MARKETS.map((m) => m.code).filter((c) => on.has(c)) });
    savePrefs();
    render();
  }

  function setView(view) {
    if (prefs.view === view) return;
    prefs = normalizePrefs({ view, markets: prefs.markets });
    period = { ...period, view };
    savePrefs();
    render();
  }

  prevBtn.addEventListener('click', () => {
    period = shiftPeriod(period, -1);
    render();
  });
  nextBtn.addEventListener('click', () => {
    period = shiftPeriod(period, 1);
    render();
  });
  todayBtn.addEventListener('click', () => {
    // 先重算今天：跨日後計時器還沒觸發時按「今天」，也要回到真正的今天。
    today = localToday();
    period = todayPeriod(period.view, today);
    render();
  });
  monthBtn.addEventListener('click', () => setView('month'));
  yearBtn.addEventListener('click', () => setView('year'));

  function renderMonth(cfg) {
    const frag = document.createDocumentFragment();
    const grid = el('div', 'hc-grid');
    for (const w of WEEKDAYS) grid.append(el('div', 'hc-wd', w));
    for (const week of monthGrid(cfg, period.year, period.month, prefs.markets, today)) {
      for (const cell of week) {
        const c = el('div', 'hc-cell');
        c.dataset.date = cell.date;
        c.classList.toggle('out', !cell.inMonth);
        c.classList.toggle('weekend', cell.weekend);
        c.classList.toggle('today', cell.today);
        c.append(el('span', 'hc-d', String(cell.day)));
        if (cell.marks.length > 0) {
          const marks = el('div', 'hc-marks');
          for (const mk of cell.marks) {
            const m = el('span', `hc-m mk-${mk.code} ${mk.status}`);
            m.dataset.code = mk.code;
            m.title = markTitle(mk);
            marks.append(m);
          }
          c.append(marks);
          c.title = cell.marks.map(markTitle).join('\n');
        }
        grid.append(c);
      }
    }
    frag.append(grid);

    if (prefs.markets.length > 0 && configState === 'ok') {
      const list = monthHolidayList(cfg, period.year, period.month, prefs.markets);
      // 「本月沒有休市日」只在每個勾選市場的休市表都涵蓋整個月時才成立；有任何市場涵蓋不足時，
      // 沒有標示不代表沒有休市（spec「休市表涵蓋範圍提示」），只留底部的涵蓋提示。
      const covered = coverageNotes(cfg, prefs.markets, period).notes.length === 0;
      if (list.length === 0) {
        if (covered) frag.append(el('div', 'hc-empty', '本月沒有休市日'));
      } else {
        const ul = el('ul', 'hc-list');
        for (const day of list) {
          const li = el('li', 'hc-li');
          li.dataset.date = day.date;
          li.append(el('span', 'hc-ld', listDate(day.date)));
          const items = el('div', 'hc-items');
          for (const mk of day.items) {
            const it = el('div', `hc-it ${mk.status}`);
            it.dataset.code = mk.code;
            it.append(el('span', `hc-ic mk-${mk.code}`, mk.code), el('span', 'hc-in', mk.name));
            if (mk.status === 'half') it.append(el('span', 'hc-ih', `半日市 ${mk.close}`));
            items.append(it);
          }
          li.append(items);
          ul.append(li);
        }
        frag.append(ul);
      }
    }
    return frag;
  }

  function renderYear(cfg) {
    const single = prefs.markets.length === 1 ? prefs.markets[0] : null;
    const wrap = el('div', 'hc-year');
    for (const mo of yearGrid(cfg, period.year, prefs.markets, today).months) {
      const box = el('div', 'hc-ym');
      box.append(el('div', 'hc-ymt', `${mo.month} 月`));
      const g = el('div', 'hc-yg');
      const lead = mo.cells[0].weekday;
      for (let i = 0; i < lead; i++) g.append(el('span', 'hc-yd blank'));
      for (const cell of mo.cells) {
        const d = el('span', 'hc-yd', String(cell.day));
        d.dataset.date = cell.date;
        d.dataset.count = String(cell.count);
        d.classList.toggle('weekend', cell.weekday === 0 || cell.weekday === 6);
        d.classList.toggle('today', cell.today);
        if (cell.count > 0) {
          d.classList.add('hol');
          if (single) d.classList.add(`mk-${single}`, 'single');
          else d.classList.add(`n${Math.min(cell.count, 6)}`);
          d.title = cell.codes.join('、');
        }
        g.append(d);
      }
      box.append(g);
      wrap.append(box);
    }
    return wrap;
  }

  function renderNotes(cfg) {
    notesEl.replaceChildren();
    const add = (cls, text) => notesEl.append(el('div', `hc-note ${cls}`, text));
    if (prefs.markets.length === 0) add('warn', '請至少選一個市場');
    if (configState === 'failed') {
      add('warn', '休市表讀取失敗');
    } else if (configState === 'ok' && prefs.markets.length > 0) {
      for (const n of coverageNotes(cfg, prefs.markets, period).notes) add('cover', n.text);
    }
    notesEl.hidden = notesEl.childElementCount === 0;
  }

  function render() {
    const cfg = configState === 'ok' ? config : null;
    periodEl.textContent = period.view === 'year' ? `${period.year} 年` : `${period.year} 年 ${period.month} 月`;
    monthBtn.classList.toggle('on', period.view === 'month');
    yearBtn.classList.toggle('on', period.view === 'year');
    monthBtn.setAttribute('aria-pressed', String(period.view === 'month'));
    yearBtn.setAttribute('aria-pressed', String(period.view === 'year'));
    const on = new Set(prefs.markets);
    for (const b of marketBtns) {
      const active = on.has(b.dataset.code);
      b.classList.toggle('off', !active);
      b.setAttribute('aria-pressed', String(active));
    }
    container.dataset.view = period.view;
    container.dataset.config = configState; // 驗證腳本等休市表讀完再量

    viewEl.replaceChildren(period.view === 'year' ? renderYear(cfg) : renderMonth(cfg));
    renderNotes(cfg);
  }

  render();

  loadDefaultConfig().then(
    (loaded) => {
      if (disposed) return;
      config = loaded;
      configState = 'ok';
      render();
    },
    (e) => {
      if (disposed) return;
      console.warn('[holiday-calendar] 休市表讀取失敗：', e?.message || e);
      configState = 'failed';
      render();
    },
  );

  // 跨日：只有今天變了才重畫（今天標示移動），顯示的期間不動。
  function checkToday() {
    const now = localToday();
    if (now !== today) {
      today = now;
      render();
    }
  }
  const timer = setInterval(checkToday, 60000);
  const onVisible = () => {
    if (!document.hidden) checkToday();
  };
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    disposed = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
