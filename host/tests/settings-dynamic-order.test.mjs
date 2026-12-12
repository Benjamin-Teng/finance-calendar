// host/tests/settings-dynamic-order.test.mjs
//
// dynamic-event-types-reorder task 2.1、2.2（design.md D3；spec finance-widgets「排列事件類型」）：
// 設定視窗類型清單的拖曳與鍵盤排序。
//
// 執行 settings.html 真正的 `patch`／`renderForm`／`buildContentSection` 與 settings-type-order.mjs，DOM 換成
// 最小的測試樁：每列高 30，節點離開文件時照瀏覽器的規則失去焦點與 pointer capture。真實瀏覽器的輸入由
// host/tests/compare/verify-settings-dynamic-order.mjs 驗證。
//
// 執行：node --test host/tests/settings-dynamic-order.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { attachTypeOrder } from '../ui/settings-type-order.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 統一成 LF：新 checkout 是 CRLF，下面以換行切原始碼。
const html = readFileSync(path.join(__dirname, '..', 'ui', 'settings.html'), 'utf8').replace(/\r\n/g, '\n');
const fixture = JSON.parse(readFileSync(path.join(__dirname, '..', 'ui', 'fixtures', 'settings.json'), 'utf8'));

const ROW_HEIGHT = 30;
const DEFAULT = ['earnings', 'conference', 'meeting', 'dividend', 'punish', 'revenue'];
const REVENUE_FIRST = ['revenue', 'earnings', 'conference', 'meeting', 'dividend', 'punish'];
const REVENUE_UP_ONE = ['earnings', 'conference', 'meeting', 'dividend', 'revenue', 'punish'];

function extract(startText, endText) {
  const start = html.indexOf(startText);
  assert.ok(start >= 0, `settings.html 找不到 ${startText}`);
  const end = html.indexOf(endText, start);
  assert.ok(end >= 0, `settings.html 找不到 ${startText} 的結尾`);
  return html.slice(start, end + endText.length);
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** 排序用得到的最小 DOM。事件只沿 `parent` 往上冒泡。 */
function fakeDom() {
  const document = { activeElement: null, capture: null };

  class FakeNode {
    constructor(tag, props, children) {
      this.tag = tag;
      this.props = props ?? {};
      this.id = this.props.id;
      this.dataset = { type: this.props['data-type'] };
      this.classes = new Set((this.props.class ?? '').split(' ').filter(Boolean));
      this.classList = { add: (c) => this.classes.add(c), remove: (c) => this.classes.delete(c) };
      this.children = [];
      this.parent = null;
      this.listeners = {};
      this.checked = false;
      this.textContent = '';
      this.ownerDocument = document;
      for (const child of children.flat()) {
        if (child instanceof FakeNode) this.append(child);
        else this.textContent += child;
      }
    }
    addEventListener(name, fn) {
      (this.listeners[name] ??= []).push(fn);
    }
    contains(node) {
      for (let n = node; n; n = n.parent) if (n === this) return true;
      return false;
    }
    closest(selector) {
      const match = selector.startsWith('.')
        ? (n) => n.classes.has(selector.slice(1))
        : (n) => selector === '[data-type]' && n.dataset.type !== undefined;
      for (let n = this; n; n = n.parent) if (match(n)) return n;
      return null;
    }
    detach() {
      if (!this.parent) return;
      if (this.contains(document.activeElement)) document.activeElement = null;
      if (this.contains(document.capture)) document.capture = null;
      this.parent.children.splice(this.parent.children.indexOf(this), 1);
      this.parent = null;
    }
    append(...nodes) {
      for (const node of nodes) {
        node.detach();
        node.parent = this;
        this.children.push(node);
      }
    }
    before(...nodes) {
      this.#insert(nodes, 0);
    }
    after(...nodes) {
      this.#insert(nodes, 1);
    }
    #insert(nodes, offset) {
      const { parent } = this;
      for (const node of nodes) node.detach();
      parent.children.splice(parent.children.indexOf(this) + offset, 0, ...nodes);
      for (const node of nodes) node.parent = parent;
    }
    #sibling(step) {
      return this.parent.children[this.parent.children.indexOf(this) + step] ?? null;
    }
    get previousElementSibling() {
      return this.#sibling(-1);
    }
    get nextElementSibling() {
      return this.#sibling(1);
    }
    getBoundingClientRect() {
      return { top: this.parent.children.indexOf(this) * ROW_HEIGHT, height: ROW_HEIGHT };
    }
    focus() {
      document.activeElement = this;
    }
    setPointerCapture() {
      document.capture = this;
    }
    scrollIntoView() {}
  }

  function fire(target, name, init = {}) {
    const event = { target, defaultPrevented: false, preventDefault: () => (event.defaultPrevented = true), ...init };
    for (let n = target; n; n = n.parent) for (const fn of n.listeners[name] ?? []) fn(event);
    return event;
  }

  return { document, fire, el: (tag, props, ...children) => new FakeNode(tag, props, children) };
}

/** 後端換成測試樁：每筆 `updateSettings` 停在 `requests`，由測試決定成敗與順序。 */
function build() {
  const dom = fakeDom();
  const state = { saved: structuredClone(fixture), requests: [], status: '' };
  const nodes = [];
  const others = {};
  dom.document.getElementById = (id) => nodes.find((n) => n.id === id) ?? (others[id] ??= { checked: false });
  const context = vm.createContext({
    WIDGET_IDS: [],
    renderTheme: () => {},
    setStatus: (text) => (state.status = text),
    isFocused: (id) => !!dom.document.activeElement && dom.document.activeElement.id === id,
    attachTypeOrder,
    bridge: {
      updateSettings: (obj) =>
        new Promise((resolve, reject) => state.requests.push({ patch: JSON.parse(JSON.stringify(obj)), resolve, reject })),
    },
    el: dom.el,
    document: dom.document,
  });
  vm.runInContext(
    [
      'let current = null;',
      extract('const DYNAMIC_TYPE_OPTIONS = [', '\n      ];\n'),
      extract('const dynamicTypePending = ', ';\n'),
      extract('let typeOrder = ', ';\n'),
      extract('async function patch(', '\n      }\n'),
      extract('function renderForm(', '\n      }\n'),
      extract('function buildContentSection(', '\n      }\n'),
      // 同 main() 的載入與 `settings` 事件處理。
      'globalThis.load = (s) => { current = s; renderForm(current); };',
      'globalThis.onSettingsEvent = (s) => { current = s; renderForm(current, { skipFocused: true }); };',
      'globalThis.__section = buildContentSection();',
    ].join('\n'),
    context,
  );
  (function walk(node) {
    nodes.push(node);
    node.children.forEach(walk);
  })(context.__section);
  context.load(structuredClone(state.saved));

  const list = nodes.find((n) => n.classes.has('type-options'));
  const live = nodes.find((n) => n.props['aria-live'] === 'polite');
  const row = (type) => list.children.find((n) => n.dataset.type === type);
  const handle = (type) => row(type).children.find((n) => n.classes.has('type-handle'));
  const checks = () =>
    Object.fromEntries(nodes.filter((n) => n.props.type === 'checkbox').map((n) => [n.id, n.checked]));

  return {
    dom,
    state,
    live,
    row,
    handle,
    checks,
    order: () => list.children.map((n) => n.dataset.type),
    orders: () => state.requests.map((r) => r.patch),
    dragging: () => list.children.filter((n) => n.classes.has('dragging')).map((n) => n.dataset.type),
    push(change) {
      Object.assign(state.saved, change);
      context.onSettingsEvent(structuredClone(state.saved));
    },
    down: (type, init) => dom.fire(handle(type), 'pointerdown', { pointerId: 1, button: 0, ...init }),
    /** 捕捉中的事件一律送到取得 capture 的節點。 */
    pointer: (name, init) => dom.fire(dom.document.capture ?? list, name, { pointerId: 1, ...init }),
    key: (type, key) => dom.fire(handle(type), 'keydown', { key }),
    /** 後端處理第 `i` 筆：成功先廣播 `settings` 再回覆，失敗不廣播。 */
    async settle(i, ok) {
      const { patch, resolve, reject } = state.requests[i];
      if (ok) {
        Object.assign(state.saved, patch);
        context.onSettingsEvent(structuredClone(state.saved));
        resolve(structuredClone(state.saved));
      } else {
        reject('存檔失敗（模擬）');
      }
      await flush();
    },
  };
}

test('每列是把手加核取方塊，把手是按鈕且名稱各不相同', () => {
  const page = build();
  assert.deepEqual(page.order(), DEFAULT);
  assert.deepEqual(
    DEFAULT.map((type) => [page.handle(type).tag, page.handle(type).props['aria-label']]),
    ['財報', '法說會', '股東會', '除權息', '處置股', '月營收'].map((label) => ['button', `移動${label}`]),
  );
  for (const type of DEFAULT) {
    assert.equal(page.row(type).children[1].children[0].id, `dynamic-type-${type}`);
  }
});

test('載入時依已儲存的順序排列', () => {
  const page = build();
  page.push({ dynamic_order: REVENUE_FIRST });
  assert.deepEqual(page.order(), REVENUE_FIRST);
});

test('拖曳後送出整組順序', async () => {
  const page = build();
  const before = page.checks();
  page.down('revenue');
  assert.deepEqual(page.dragging(), ['revenue']);

  page.pointer('pointermove', { clientY: 136 }); // 處置股（第 5 列）的中線在 135
  assert.deepEqual(page.order(), DEFAULT, '還沒越過中線');
  page.pointer('pointermove', { clientY: 134 });
  assert.deepEqual(page.order(), REVENUE_UP_ONE);
  page.pointer('pointermove', { clientY: -50 });
  assert.deepEqual(page.order(), REVENUE_FIRST);
  assert.deepEqual(page.orders(), [], '放開之前不送出');

  page.pointer('pointerup');
  page.pointer('lostpointercapture');
  assert.deepEqual(page.orders(), [{ dynamic_order: REVENUE_FIRST }]);
  assert.deepEqual(page.dragging(), []);
  assert.equal(page.live.textContent, '月營收移到第 1 項，共 6 項');

  await page.settle(0, true);
  assert.deepEqual(page.order(), REVENUE_FIRST);
  assert.deepEqual(page.checks(), before);
  assert.equal(page.state.status, '已套用：台股動態事件順序：月營收');
});

test('往下拖過多列', () => {
  const page = build();
  page.down('earnings');
  page.pointer('pointermove', { clientY: 106 }); // 除權息（第 4 列）的中線在 105
  page.pointer('pointerup');
  assert.deepEqual(page.orders(), [
    { dynamic_order: ['conference', 'meeting', 'dividend', 'earnings', 'punish', 'revenue'] },
  ]);
});

test('順序沒變就不送出', () => {
  const page = build();
  page.down('revenue');
  page.pointer('pointerup');

  page.down('revenue');
  page.pointer('pointermove', { clientY: 0 });
  page.pointer('pointermove', { clientY: 179 });
  page.pointer('pointerup');

  assert.deepEqual(page.order(), DEFAULT);
  assert.deepEqual(page.orders(), []);
  assert.deepEqual(page.dragging(), []);
  assert.equal(page.live.textContent, '');
});

// Esc、系統接手指標、沒有放開就失去 capture、視窗失焦。
for (const [name, cancel] of [
  ['Esc', (page) => page.key('revenue', 'Escape')],
  ['pointercancel', (page) => page.pointer('pointercancel')],
  ['lostpointercapture', (page) => page.pointer('lostpointercapture')],
  ['把手失焦', (page) => page.dom.fire(page.handle('revenue'), 'focusout')],
]) {
  test(`取消拖曳還原：${name}`, () => {
    const page = build();
    page.down('revenue');
    page.pointer('pointermove', { clientY: 0 });
    assert.deepEqual(page.order(), REVENUE_FIRST);
    cancel(page);
    assert.deepEqual(page.order(), DEFAULT);
    assert.deepEqual(page.dragging(), []);
    assert.equal(page.live.textContent, '已取消移動');

    page.pointer('pointermove', { clientY: 0 });
    page.pointer('pointerup');
    assert.deepEqual(page.order(), DEFAULT, '取消後的移動與放開不作用');
    assert.deepEqual(page.orders(), []);

    page.down('revenue');
    page.pointer('pointermove', { clientY: 0 });
    page.pointer('pointerup');
    assert.deepEqual(page.orders(), [{ dynamic_order: REVENUE_FIRST }], '之後仍可正常拖曳');
  });
}

test('上一次移動還沒回覆時取消拖曳：回到這次拖曳前的順序', async () => {
  const page = build();
  page.key('revenue', 'ArrowUp');
  page.down('earnings');
  page.pointer('pointermove', { clientY: 179 });
  page.key('earnings', 'Escape');
  assert.deepEqual(page.order(), REVENUE_UP_ONE);
  await page.settle(0, true);
  assert.deepEqual(page.order(), REVENUE_UP_ONE);
});

test('只認主按鍵與按下把手的那個指標', () => {
  const page = build();
  page.down('revenue', { button: 2 });
  assert.deepEqual(page.dragging(), []);

  page.down('revenue');
  page.down('earnings', { pointerId: 2 });
  assert.deepEqual(page.dragging(), ['revenue']);
  page.pointer('pointermove', { pointerId: 2, clientY: 0 });
  page.pointer('pointerup', { pointerId: 2 });
  page.pointer('pointercancel', { pointerId: 2 });
  assert.deepEqual(page.order(), DEFAULT);
  assert.deepEqual(page.dragging(), ['revenue']);
});

test('拖曳中收到設定更新不跳動', async () => {
  const page = build();
  page.down('revenue');
  page.pointer('pointermove', { clientY: 0 });
  page.push({ opacity: 0.8 });
  assert.deepEqual(page.order(), REVENUE_FIRST);
  assert.equal(page.dom.document.capture, page.handle('revenue'), '指標仍由把手追蹤');
  page.pointer('pointerup');
  assert.deepEqual(page.orders(), [{ dynamic_order: REVENUE_FIRST }]);
  await page.settle(0, true);
  assert.deepEqual(page.order(), REVENUE_FIRST);
});

test('拖曳中順序從別處改變：沒有移動就放開時對齊最新設定', () => {
  const page = build();
  page.down('revenue');
  page.push({ dynamic_order: REVENUE_UP_ONE });
  assert.deepEqual(page.order(), DEFAULT);
  page.pointer('pointerup');
  assert.deepEqual(page.order(), REVENUE_UP_ONE);
  assert.deepEqual(page.orders(), []);
});

test('方向鍵移動一列', async () => {
  const page = build();
  const before = page.checks();
  page.handle('revenue').focus();
  const event = page.key('revenue', 'ArrowUp');
  assert.equal(event.defaultPrevented, true, '頁面不跟著捲動');
  assert.deepEqual(page.order(), REVENUE_UP_ONE);
  assert.deepEqual(page.orders(), [{ dynamic_order: REVENUE_UP_ONE }]);
  assert.equal(page.live.textContent, '月營收移到第 5 項，共 6 項');
  assert.equal(page.dom.document.activeElement, page.handle('revenue'));
  await page.settle(0, true);
  assert.equal(page.dom.document.activeElement, page.handle('revenue'));
  assert.deepEqual(page.checks(), before);

  page.key('revenue', 'ArrowDown');
  assert.deepEqual(page.orders()[1], { dynamic_order: DEFAULT });
  assert.equal(page.dom.document.activeElement, page.handle('revenue'));
});

test('已在兩端、或在核取方塊上按方向鍵時不移動', () => {
  const page = build();
  page.key('earnings', 'ArrowUp');
  page.key('revenue', 'ArrowDown');
  page.dom.fire(page.row('meeting').children[1].children[0], 'keydown', { key: 'ArrowUp' });
  assert.deepEqual(page.order(), DEFAULT);
  assert.deepEqual(page.orders(), []);
});

test('存檔失敗回到已保存的順序', async () => {
  const page = build();
  const before = page.checks();
  page.handle('revenue').focus();
  page.key('revenue', 'ArrowUp');
  await page.settle(0, false);
  assert.deepEqual(page.order(), DEFAULT);
  assert.deepEqual(page.checks(), before);
  assert.equal(page.dom.document.activeElement, page.handle('revenue'));
  assert.match(page.state.status, /^套用失敗（台股動態事件順序：月營收）/);
  assert.equal(page.live.textContent, '月營收的新順序沒有儲存');
});

test('存檔失敗的回覆在下一次拖曳途中到達：等拖曳結束才對齊', async () => {
  const page = build();
  page.key('revenue', 'ArrowUp');
  page.down('earnings');
  await page.settle(0, false);
  assert.deepEqual(page.order(), REVENUE_UP_ONE);
  page.key('earnings', 'Escape');
  assert.deepEqual(page.order(), DEFAULT);
});

test('連續移動時較早的回覆不覆蓋較新的順序', async () => {
  const UP_TWO = ['earnings', 'conference', 'meeting', 'revenue', 'dividend', 'punish'];
  for (const [results, final] of [
    [[true, true], UP_TWO],
    [[false, true], UP_TWO],
    [[true, false], REVENUE_UP_ONE],
    [[false, false], DEFAULT],
  ]) {
    const page = build();
    page.key('revenue', 'ArrowUp');
    page.key('revenue', 'ArrowUp');
    assert.deepEqual(page.orders(), [{ dynamic_order: REVENUE_UP_ONE }, { dynamic_order: UP_TWO }]);
    await page.settle(0, results[0]);
    assert.deepEqual(page.order(), UP_TWO, `${results}：第二筆還沒回覆`);
    await page.settle(1, results[1]);
    assert.deepEqual(page.order(), final, `${results}`);
  }
});
