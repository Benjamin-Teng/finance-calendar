#!/usr/bin/env node
// host/tests/compare/verify-holiday-calendar.mjs
//
// 休市行事曆（custom1，change holiday-calendar-widget tasks.md 2.4）的瀏覽器驗證：chrome-headless-shell、
// fixture 模式（`widget.html?w=custom1&fixtures=/fixtures/`）、固定時區 Asia/Taipei 與固定時間
// （capture-utils.mjs 的 `buildOverrideScript`）。操作一律是頁面內的 DOM `click()`，不注入系統輸入。
// 逐項輸出 PASS／FAIL：
//   ::切到年檢視            月檢視（2026-11）按「年」→ 期間「2026 年」、十二個月、12/25 有休市標示
//   ::翻頁與回到今天        11 月 → 「›」→ 12 月 → 「今天」→ 11 月，11/28 有今天標示
//   ::只看美股              只開 US、翻到 12 月 → 12/25 只標 US，清單不列其他市場
//   ::全部關掉              六個都關 → 日期格無任何標示、顯示「請至少選一個市場」
//   ::重新開啟保留篩選      年檢視＋只開 JP、翻到 2027 年後同一分頁 `Page.reload` → 年檢視、只開 JP、期間回到 2026 年
//   ::跨日                  2026-11-28 23:59 → 11-29 00:01（觸發 60 秒計時器）→ 今天標示移動、月份不變；
//                           再推到 11-30 00:01 以 visibilitychange 觸發，同樣移動
//   ::跨日後立即按今天      11-30 23:59 載入 → 時間推到 12-01 00:01、不觸發計時器 → 按「今天」顯示 2026 年 12 月
//   ::月檢視標示樣式        每個標記恰有 closed／half 其一；12/24 HK、UK、US 半日市，12/25 KR、TW、HK、UK、US 休市；
//                           休市方塊有不透明背景、半日市為透明底＋可見外框
//   ::涵蓋不足不說沒有休市  只開 HK、翻到 2028 年 3 月（內建表無 HK 2028）→ 沒有「本月沒有休市日」、有「HK 尚無 2028 年資料」；
//                           對照組只開 US、2026 年 8 月 → 顯示「本月沒有休市日」
//   ::預設大小             239×136 CSS px：無水平捲動、每個按鈕完整在面板內（市場鈕在捲動區可見範圍內），
//                           `.scroll-area` 高度 ≥ 面板一半、內容可捲、設定 scrollTop 後確實捲動；年檢視同樣無水平捲動
//   ::編輯版面字級鈕不重疊  模擬 edit-mode（解鎖）與字級鈕：`.font-row` 與頂列、按鈕列每個按鈕不相交（最小框與舒適寬）
//   ::設定中的休市行事曆    settings.html 的 custom1 列顯示「休市行事曆」、位在「財經小工具」群組
//
// 每個情境開新分頁；同一個瀏覽器 profile 的 localStorage 會跨分頁共用，所以每個分頁第一次載入時先依情境
// 清掉或寫入偏好（以 sessionStorage 記號判斷「第一次」，同一分頁重新載入時不再覆寫）。
//
// 用法：node host/tests/compare/verify-holiday-calendar.mjs
// 結束碼：0＝全部 PASS；1＝有 FAIL；2＝執行錯誤。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';
import { launchEdge, newTarget, closeTarget, CDPTarget, waitForPageCondition, evaluate } from './cdp.mjs';
import { taipeiDateStr, buildOverrideScript } from './capture-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const FIXTURE = path.join(REPO_ROOT, 'host', 'ui', 'fixtures', 'tw-events.json');
const PREFS_KEY = 'fc-holiday-calendar';

const CAPTURE_TIMERS = `(() => {
  window.__capturedTimers = [];
  const real = window.setInterval.bind(window);
  window.setInterval = (fn, delay, ...rest) => {
    window.__capturedTimers.push({ fn, delay });
    return real(fn, delay, ...rest);
  };
})();`;

/** 分頁第一次載入時設定偏好：`prefs` 為 null＝清掉（預設偏好），否則寫入該物件。 */
const seedPrefs = (prefs) => `(() => {
  try {
    if (sessionStorage.getItem('__hcSeeded')) return;
    sessionStorage.setItem('__hcSeeded', '1');
    ${prefs === null ? `localStorage.removeItem(${JSON.stringify(PREFS_KEY)});` : `localStorage.setItem(${JSON.stringify(PREFS_KEY)}, ${JSON.stringify(JSON.stringify(prefs))});`}
  } catch {}
})();`;

/** 頁面內把 `Date` 換成新的固定時刻（不重新載入）。 */
const setNow = (iso) => {
  const ms = Date.parse(iso);
  return `(() => {
    const FIXED_MS = ${ms};
    const RealDate = window.Date;
    class FixedDate extends RealDate {
      constructor(...a) { if (a.length === 0) { super(FIXED_MS); } else { super(...a); } }
      static now() { return FIXED_MS; }
    }
    window.Date = FixedDate;
    window.__TEST_TODAY = ${JSON.stringify(taipeiDateStr(ms))};
    return true;
  })()`;
};

const READY = "document.querySelector('.hcal') && document.querySelector('.hcal').dataset.config === 'ok'";

async function openWidget(edge, server, { now, prefs = null, size = null, font = null }) {
  const target = await newTarget(edge.port, 'about:blank');
  const session = new CDPTarget(target.webSocketDebuggerUrl);
  await session.connect();
  await session.send('Page.enable');
  await session.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Taipei' });
  if (size) {
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: size.w,
      height: size.h,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }
  const ms = Date.parse(now);
  const init = font ? `window.__bridgeTestInit = { widgetFontState: ${JSON.stringify(font)} };\n` : '';
  await session.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `${init}${buildOverrideScript(ms, taipeiDateStr(ms))}\n${CAPTURE_TIMERS}\n${seedPrefs(prefs)}`,
  });
  await session.send('Page.navigate', { url: `${server.url}/new/widget.html?w=custom1&fixtures=/fixtures/` });
  await waitForPageCondition(session, READY);
  await evaluate(session, 'document.fonts ? document.fonts.ready.then(() => true) : true');
  await new Promise((r) => setTimeout(r, 150));
  const close = async () => {
    session.close();
    await closeTarget(edge.port, target.id);
  };
  return { session, close };
}

// 頁面內的共用小工具：讀狀態、點按鈕。
const STATE = `(() => {
  const q = (s) => document.querySelector(s);
  const cellMarks = (date) => {
    const c = q('.hc-cell[data-date="' + date + '"]');
    // 每個標記必須恰有 closed 或 half 其中一個 class，否則記成 BAD（斷言會 FAIL）。
    const kind = (m) => {
      const c = m.classList.contains('closed');
      const h = m.classList.contains('half');
      return c !== h ? (c ? 'closed' : 'half') : 'BAD';
    };
    return c ? [...c.querySelectorAll('.hc-m')].map((m) => m.dataset.code + ':' + kind(m)) : null;
  };
  return {
    marks1224: cellMarks('2026-12-24'),
    badMarks: [...document.querySelectorAll('.hc-m')].filter((m) => m.classList.contains('closed') === m.classList.contains('half')).length,
    empty: !!q('.hc-empty'),
    period: q('.hc-period').textContent,
    view: q('.hcal').dataset.view,
    on: [...document.querySelectorAll('.hc-mk')].filter((b) => !b.classList.contains('off')).map((b) => b.dataset.code),
    today: [...document.querySelectorAll('.hc-cell.today, .hc-yd.today')].map((c) => c.dataset.date),
    marks1225: cellMarks('2026-12-25'),
    anyMark: document.querySelectorAll('.hc-m').length,
    listCodes: [...document.querySelectorAll('.hc-it')].map((i) => i.dataset.code),
    notes: [...document.querySelectorAll('.hc-note')].map((n) => n.textContent),
    months: document.querySelectorAll('.hc-ym').length,
    year1225: (() => {
      const d = q('.hc-yd[data-date="2026-12-25"]');
      return d ? { hol: d.classList.contains('hol'), count: Number(d.dataset.count) } : null;
    })(),
  };
})()`;

const click = (sel) => `(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return false; b.click(); return true; })()`;
const clickMarket = (code) => click(`.hc-mk[data-code="${code}"]`);

async function state(session) {
  return evaluate(session, STATE);
}

const results = [];
function record(name, problems, detail) {
  const ok = problems.length === 0;
  results.push({ name, ok });
  console.log(`[holiday-calendar] ::${name} ${ok ? 'PASS' : 'FAIL'} ${detail ? JSON.stringify(detail) : ''}`);
  for (const p of problems) console.log(`    - ${p}`);
}

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function caseYearView(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-11-28T10:00:00+08:00' });
  try {
    const p = [];
    const before = await state(session);
    if (before.view !== 'month' || before.period !== '2026 年 11 月') p.push(`前提：應為 2026 年 11 月月檢視，實際 ${before.view} ${before.period}`);
    await evaluate(session, click('.hc-view-year'));
    const s = await state(session);
    if (s.view !== 'year') p.push(`檢視 ${s.view}`);
    if (s.period !== '2026 年') p.push(`期間「${s.period}」`);
    if (s.months !== 12) p.push(`月數 ${s.months}`);
    if (!s.year1225 || !s.year1225.hol || s.year1225.count < 5) p.push(`12/25 標示 ${JSON.stringify(s.year1225)}`);
    if (!eq(s.today, ['2026-11-28'])) p.push(`今天標示 ${JSON.stringify(s.today)}`);
    record('切到年檢視', p, { period: s.period, months: s.months, year1225: s.year1225 });
  } finally {
    await close();
  }
}

async function casePaging(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-11-28T10:00:00+08:00' });
  try {
    const p = [];
    const a = await state(session);
    if (a.period !== '2026 年 11 月') p.push(`初始期間「${a.period}」`);
    if (!eq(a.today, ['2026-11-28'])) p.push(`初始今天標示 ${JSON.stringify(a.today)}`);
    await evaluate(session, click('.hc-next'));
    const b = await state(session);
    if (b.period !== '2026 年 12 月') p.push(`下一月「${b.period}」`);
    await evaluate(session, click('.hc-today'));
    const c = await state(session);
    if (c.period !== '2026 年 11 月') p.push(`按今天後「${c.period}」`);
    await evaluate(session, click('.hc-prev'));
    const d = await state(session);
    if (d.period !== '2026 年 10 月') p.push(`上一月「${d.period}」`);
    record('翻頁與回到今天', p, { seq: [a.period, b.period, c.period, d.period] });
  } finally {
    await close();
  }
}

async function caseOnlyUs(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-11-28T10:00:00+08:00' });
  try {
    const p = [];
    for (const code of ['JP', 'KR', 'TW', 'HK', 'UK']) await evaluate(session, clickMarket(code));
    await evaluate(session, click('.hc-next'));
    const s = await state(session);
    if (!eq(s.on, ['US'])) p.push(`開啟的市場 ${JSON.stringify(s.on)}`);
    if (!eq(s.marks1225, ['US:closed'])) p.push(`12/25 標示 ${JSON.stringify(s.marks1225)}`);
    if (s.listCodes.length === 0 || s.listCodes.some((c) => c !== 'US')) p.push(`清單市場 ${JSON.stringify(s.listCodes)}`);
    record('只看美股', p, { marks1225: s.marks1225, listCodes: s.listCodes });
  } finally {
    await close();
  }
}

async function caseAllOff(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-12-01T10:00:00+08:00' });
  try {
    const p = [];
    const before = await state(session);
    if (before.anyMark === 0) p.push('前提：全開時 12 月應有標示');
    for (const code of ['JP', 'KR', 'TW', 'HK', 'UK', 'US']) await evaluate(session, clickMarket(code));
    const s = await state(session);
    if (s.on.length !== 0) p.push(`仍開啟 ${JSON.stringify(s.on)}`);
    if (s.anyMark !== 0) p.push(`日期格仍有 ${s.anyMark} 個標示`);
    if (s.listCodes.length !== 0) p.push(`清單仍有 ${JSON.stringify(s.listCodes)}`);
    if (!s.notes.includes('請至少選一個市場')) p.push(`提示 ${JSON.stringify(s.notes)}`);
    await evaluate(session, click('.hc-view-year'));
    const y = await state(session);
    if (y.year1225 && y.year1225.hol) p.push('年檢視 12/25 仍有標示');
    record('全部關掉', p, { notes: s.notes });
  } finally {
    await close();
  }
}

async function caseReload(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-11-28T10:00:00+08:00' });
  try {
    const p = [];
    await evaluate(session, click('.hc-view-year'));
    for (const code of ['KR', 'TW', 'HK', 'UK', 'US']) await evaluate(session, clickMarket(code));
    await evaluate(session, click('.hc-next'));
    const before = await state(session);
    if (before.period !== '2026 年' && before.period !== '2027 年') p.push(`前提期間「${before.period}」`);
    if (before.period !== '2027 年') p.push(`翻頁後應為 2027 年，實際「${before.period}」`);
    const stored = await evaluate(session, `localStorage.getItem(${JSON.stringify(PREFS_KEY)})`);
    await session.send('Page.reload', {});
    await new Promise((r) => setTimeout(r, 200));
    await waitForPageCondition(session, READY);
    await new Promise((r) => setTimeout(r, 150));
    const s = await state(session);
    if (s.view !== 'year') p.push(`重新載入後檢視 ${s.view}`);
    if (!eq(s.on, ['JP'])) p.push(`重新載入後市場 ${JSON.stringify(s.on)}`);
    if (s.period !== '2026 年') p.push(`重新載入後期間「${s.period}」（應回到今天）`);
    record('重新開啟保留篩選', p, { stored, after: { view: s.view, on: s.on, period: s.period } });
  } finally {
    await close();
  }
}

async function caseMidnight(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-11-28T23:59:00+08:00' });
  try {
    const p = [];
    const a = await state(session);
    if (!eq(a.today, ['2026-11-28'])) p.push(`初始今天標示 ${JSON.stringify(a.today)}`);
    await evaluate(session, setNow('2026-11-29T00:01:00+08:00'));
    const fired = await evaluate(
      session,
      `(() => { const ts = window.__capturedTimers.filter((t) => t.delay === 60000); ts.forEach((t) => t.fn()); return ts.length; })()`,
    );
    if (fired === 0) p.push('沒有捕捉到 60 秒計時器');
    const b = await state(session);
    if (!eq(b.today, ['2026-11-29'])) p.push(`計時器後今天標示 ${JSON.stringify(b.today)}`);
    if (b.period !== '2026 年 11 月') p.push(`計時器後期間「${b.period}」`);
    await evaluate(session, setNow('2026-11-30T00:01:00+08:00'));
    await evaluate(session, `document.dispatchEvent(new Event('visibilitychange'))`);
    const c = await state(session);
    if (!eq(c.today, ['2026-11-30'])) p.push(`visibilitychange 後今天標示 ${JSON.stringify(c.today)}`);
    if (c.period !== '2026 年 11 月') p.push(`visibilitychange 後期間「${c.period}」`);
    record('跨日', p, { today: [a.today, b.today, c.today], period: c.period });
  } finally {
    await close();
  }
}

// 標記樣式：休市方塊要有不透明背景，半日市要有可見外框（以 inset box-shadow 畫）且背景透明。
const MARK_STYLE = `(() => {
  const isClear = (c) => c === 'transparent' || /rgba\\([^)]*,\\s*0\\)$/.test(c);
  const pick = (date, cls) => document.querySelector('.hc-cell[data-date="' + date + '"] .hc-m.' + cls);
  const closed = pick('2026-12-25', 'closed');
  const half = pick('2026-12-24', 'half');
  const cs = (el) => (el ? getComputedStyle(el) : null);
  const c = cs(closed);
  const h = cs(half);
  return {
    closedBg: c && c.backgroundColor,
    closedFilled: !!c && !isClear(c.backgroundColor),
    halfBg: h && h.backgroundColor,
    halfShadow: h && h.boxShadow,
    halfOutlined: !!h && isClear(h.backgroundColor) && h.boxShadow !== 'none' && !/^rgba\\([^)]*,\\s*0\\)/.test(h.boxShadow),
  };
})()`;

async function caseMarkStyle(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-12-01T10:00:00+08:00' });
  try {
    const p = [];
    const s = await state(session);
    if (s.badMarks !== 0) p.push(`${s.badMarks} 個標記不是恰有 closed／half 其中一個 class`);
    if (!eq(s.marks1224, ['HK:half', 'UK:half', 'US:half'])) p.push(`12/24 標示 ${JSON.stringify(s.marks1224)}`);
    if (!eq(s.marks1225, ['KR:closed', 'TW:closed', 'HK:closed', 'UK:closed', 'US:closed'])) {
      p.push(`12/25 標示 ${JSON.stringify(s.marks1225)}`);
    }
    const st = await evaluate(session, MARK_STYLE);
    if (!st.closedFilled) p.push(`休市標記背景 ${st.closedBg}（應為不透明色塊）`);
    if (!st.halfOutlined) p.push(`半日市標記 背景 ${st.halfBg}／外框 ${st.halfShadow}（應為透明底＋可見外框）`);
    record('月檢視標示樣式', p, { marks1224: s.marks1224, marks1225: s.marks1225, style: st });
  } finally {
    await close();
  }
}

async function caseCoverageGap(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-11-28T10:00:00+08:00', prefs: { v: 1, view: 'month', markets: ['HK'] } });
  try {
    const p = [];
    // 2026-11 → 2028-03：往後翻 16 個月（內建表 HK 沒有 2028 年）。
    for (let i = 0; i < 16; i++) await evaluate(session, click('.hc-next'));
    const s = await state(session);
    if (s.period !== '2028 年 3 月') p.push(`期間「${s.period}」`);
    if (!eq(s.on, ['HK'])) p.push(`市場 ${JSON.stringify(s.on)}`);
    if (s.empty) p.push('涵蓋不足卻顯示「本月沒有休市日」');
    if (!s.notes.includes('HK 尚無 2028 年資料')) p.push(`提示 ${JSON.stringify(s.notes)}`);
    // 對照組：只開 US、2026 年 8 月（有涵蓋、沒有休市）仍要顯示「本月沒有休市日」。
    await evaluate(session, clickMarket('US'));
    await evaluate(session, clickMarket('HK'));
    await evaluate(session, click('.hc-today'));
    for (let i = 0; i < 3; i++) await evaluate(session, click('.hc-prev'));
    const c = await state(session);
    if (c.period !== '2026 年 8 月' || !eq(c.on, ['US'])) p.push(`對照組前提：${c.period} ${JSON.stringify(c.on)}`);
    if (c.listCodes.length !== 0) p.push(`對照組 2026-08 US 應無休市，清單 ${JSON.stringify(c.listCodes)}`);
    if (!c.empty) p.push('對照組：涵蓋完整且無休市時應顯示「本月沒有休市日」');
    record('涵蓋不足不說沒有休市', p, { gap: { period: s.period, notes: s.notes, empty: s.empty }, control: { period: c.period, empty: c.empty } });
  } finally {
    await close();
  }
}

async function caseTodayAfterMidnight(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-11-30T23:59:00+08:00' });
  try {
    const p = [];
    const a = await state(session);
    if (a.period !== '2026 年 11 月') p.push(`初始期間「${a.period}」`);
    await evaluate(session, setNow('2026-12-01T00:01:00+08:00'));
    await evaluate(session, click('.hc-today'));
    const b = await state(session);
    if (b.period !== '2026 年 12 月') p.push(`按今天後期間「${b.period}」（應為 2026 年 12 月）`);
    if (!eq(b.today, ['2026-12-01'])) p.push(`按今天後今天標示 ${JSON.stringify(b.today)}`);
    record('跨日後立即按今天', p, { before: a.period, after: b.period, today: b.today });
  } finally {
    await close();
  }
}

const GEOMETRY = `(() => {
  const problems = [];
  const r = (el) => el.getBoundingClientRect();
  const fmt = (b) => '[' + [b.left, b.top, b.right, b.bottom].map((v) => Math.round(v * 10) / 10).join(',') + ']';
  const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
  const de = document.documentElement;
  if (de.scrollWidth > de.clientWidth) problems.push('頁面水平捲動 ' + de.scrollWidth + ' > ' + de.clientWidth);
  const panel = document.querySelector('.hcal');
  const area = panel.querySelector('.scroll-area');
  for (const el of [panel, panel.querySelector('header'), panel.querySelector('.hc-bar'), area]) {
    if (el.scrollWidth > el.clientWidth) problems.push((el.className || el.tagName) + ' 水平溢出 ' + el.scrollWidth + ' > ' + el.clientWidth);
  }
  const pb = r(panel);
  const ab = r(area);
  for (const b of panel.querySelectorAll('header button, .hc-bar button')) {
    if (!inside(r(b), pb)) problems.push('按鈕「' + b.textContent + '」' + fmt(r(b)) + ' 不在面板 ' + fmt(pb) + ' 內');
  }
  for (const b of panel.querySelectorAll('.hc-mk')) {
    if (!inside(r(b), ab)) problems.push('市場鈕 ' + b.dataset.code + ' ' + fmt(r(b)) + ' 不在捲動區可見範圍 ' + fmt(ab) + ' 內');
  }
  return { problems, panel: fmt(pb), area: fmt(ab), areaClient: area.clientHeight, areaScroll: area.scrollHeight, panelHeight: pb.height };
})()`;

async function caseDefaultSize(edge, server) {
  const { session, close } = await openWidget(edge, server, { now: '2026-12-01T10:00:00+08:00', size: { w: 239, h: 136 } });
  try {
    const p = [];
    const vp = await evaluate(session, '[innerWidth, innerHeight]');
    if (!eq(vp, [239, 136])) p.push(`viewport ${JSON.stringify(vp)}`);
    const g = await evaluate(session, GEOMETRY);
    p.push(...g.problems);
    if (g.areaClient < g.panelHeight / 2) p.push(`.scroll-area clientHeight ${g.areaClient} < 面板高 ${g.panelHeight} 的一半`);
    if (!(g.areaScroll > g.areaClient)) p.push(`.scroll-area 不可捲（scrollHeight ${g.areaScroll} ≤ clientHeight ${g.areaClient}）`);
    const scrolled = await evaluate(
      session,
      `(() => { const a = document.querySelector('.hcal .scroll-area'); a.scrollTop = 60; return a.scrollTop; })()`,
    );
    if (!(scrolled > 0)) p.push(`設定 scrollTop 後 scrollTop=${scrolled}`);
    await evaluate(session, `document.querySelector('.hcal .scroll-area').scrollTop = 0`);
    await evaluate(session, click('.hc-view-year'));
    const y = await evaluate(session, GEOMETRY);
    for (const x of y.problems) p.push(`年檢視：${x}`);
    record('預設大小', p, { month: { area: g.area, client: g.areaClient, scroll: g.areaScroll, panelHeight: g.panelHeight }, scrolled });
  } finally {
    await close();
  }
}

const EDIT = `(async () => {
  const bridge = await import('/new/bridge.js');
  const s = await bridge.getSettings();
  window.__bridgeTest.emit('settings', Object.assign({}, s, { layout_locked: false }));
  window.__bridgeTest.emit('edit-mode', true);
  return true;
})()`;

const FONT_OVERLAP = `(() => {
  const problems = [];
  const box = (el) => el.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const fmt = (b) => '[' + [b.left, b.top, b.right, b.bottom].map((v) => Math.round(v * 10) / 10).join(',') + ']';
  const row = document.querySelector('.font-row');
  if (!row) return { problems: ['找不到 .font-row'] };
  const rb = box(row);
  const targets = [['.ttl', document.querySelector('.hcal > header > .ttl')]];
  document.querySelectorAll('.hcal > header button, .hcal .hc-bar button').forEach((b) => targets.push(['按鈕「' + b.textContent + '」', b]));
  for (const [name, el] of targets) {
    if (el && hit(rb, box(el))) problems.push('.font-row ' + fmt(rb) + ' 與 ' + name + ' ' + fmt(box(el)) + ' 相交');
  }
  return { problems, row: fmt(rb), buttons: targets.length - 1 };
})()`;

async function caseEditFont(edge, server) {
  const p = [];
  const details = [];
  for (const size of [
    { w: 239, h: 136 },
    { w: 470, h: 204 },
  ]) {
    const { session, close } = await openWidget(edge, server, {
      now: '2026-12-01T10:00:00+08:00',
      size,
      font: { font_scale: 1, at_cap: false },
    });
    try {
      await evaluate(session, EDIT);
      await waitForPageCondition(session, "!!document.querySelector('.font-row')");
      await new Promise((r) => setTimeout(r, 150));
      const m = await evaluate(session, FONT_OVERLAP);
      for (const x of m.problems) p.push(`${size.w}×${size.h}：${x}`);
      if (!m.buttons) p.push(`${size.w}×${size.h}：沒有量到任何按鈕`);
      details.push({ size: `${size.w}x${size.h}`, row: m.row, buttons: m.buttons });
    } finally {
      await close();
    }
  }
  record('編輯版面字級鈕不重疊', p, details);
}

async function caseSettings(edge, server) {
  const target = await newTarget(edge.port, 'about:blank');
  const session = new CDPTarget(target.webSocketDebuggerUrl);
  try {
    await session.connect();
    await session.send('Page.enable');
    await session.send('Page.navigate', { url: `${server.url}/new/settings.html` });
    await waitForPageCondition(session, "!!document.getElementById('widget-custom1-enabled')");
    const info = await evaluate(
      session,
      `(() => {
        const tr = document.getElementById('widget-custom1-enabled').closest('tr');
        let g = tr.previousElementSibling;
        while (g && !g.querySelector('td.group')) g = g.previousElementSibling;
        const others = ['custom2', 'custom3', 'custom4', 'custom5'].map((id) => {
          const row = document.getElementById('widget-' + id + '-enabled').closest('tr');
          let h = row.previousElementSibling;
          while (h && !h.querySelector('td.group')) h = h.previousElementSibling;
          return [row.querySelector('td.name').textContent, h ? h.textContent : null];
        });
        return { name: tr.querySelector('td.name').textContent, group: g ? g.textContent : null, others };
      })()`,
    );
    const p = [];
    if (info.name !== '休市行事曆') p.push(`custom1 名稱「${info.name}」`);
    if (info.group !== '財經小工具') p.push(`custom1 群組「${info.group}」`);
    info.others.forEach(([name, group], i) => {
      if (name !== `擴充插槽 ${i + 2}` || group !== '擴充插槽') p.push(`custom${i + 2}：「${name}」／「${group}」`);
    });
    record('設定中的休市行事曆', p, info);
  } finally {
    session.close();
    await closeTarget(edge.port, target.id);
  }
}

async function run() {
  const server = await startServer(FIXTURE);
  const edge = await launchEdge();
  console.log(`[holiday-calendar] chrome-headless-shell devtools port=${edge.port}；伺服器 ${server.tmpRootDisplay}`);
  try {
    await caseYearView(edge, server);
    await casePaging(edge, server);
    await caseOnlyUs(edge, server);
    await caseAllOff(edge, server);
    await caseReload(edge, server);
    await caseMidnight(edge, server);
    await caseTodayAfterMidnight(edge, server);
    await caseMarkStyle(edge, server);
    await caseCoverageGap(edge, server);
    await caseDefaultSize(edge, server);
    await caseEditFont(edge, server);
    await caseSettings(edge, server);
  } finally {
    await edge.close();
    await server.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(failed.length === 0 ? `[holiday-calendar] PASS（${results.length} 項）` : `[holiday-calendar] FAIL（${failed.length}／${results.length} 項）`);
  return failed.length === 0 ? 0 : 1;
}

run()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`[holiday-calendar] 執行錯誤：${err.stack || err.message}`);
    process.exit(2);
  });
