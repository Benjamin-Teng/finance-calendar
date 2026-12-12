// host/tests/dynamic-harness.mjs
//
// dynamic-types、dynamic-order、dynamic-revenue 三個測試共用：在 Node 以最小的 DOM 測試樁掛載真正的
// host/ui/widgets/dynamic.js（搭配真正的 common.js），讀回清單的內容。「今天」用 `window.__TEST_TODAY` 指定。

import * as common from '../ui/common.js';
import { mount } from '../ui/widgets/dynamic.js';

function element() {
  return {
    innerHTML: '',
    textContent: '',
    children: [],
    classList: { add() {} },
    append(...nodes) {
      this.children.push(...nodes);
    },
    insertAdjacentHTML(_position, html) {
      this.innerHTML += html;
    },
  };
}

/** 宿主的預設順序（host/src/settings.rs `Settings::dynamic_order`）。 */
export const DEFAULT_ORDER = ['earnings', 'conference', 'meeting', 'dividend', 'punish', 'revenue'];

/** 六個類型全關，`on` 列出的打開。 */
export function types(...on) {
  return Object.fromEntries(DEFAULT_ORDER.map((key) => [key, on.includes(key)]));
}

/**
 * 掛載小工具；`data` 為 `null`＝還沒有有效快照（empty），`settings` 為 `null`＝設定查詢失敗。`t` 是 node:test 的測試環境，結束時自動卸載。
 * @returns {{ html: () => string, heads: () => string[], rows: () => string[][],
 *   applySettings: (dynamicTypes: object, dynamicOrder?: string[]) => void, tick: (today: string) => void }}
 *   `heads`＝各節標題與提示文字，`rows`＝每列的非空文字（日期、標籤、公司、標記、數值）。
 */
export function mountDynamic(t, {
  today,
  data,
  dynamicTypes,
  dynamicOrder = DEFAULT_ORDER,
  settings = { dynamic_types: dynamicTypes, dynamic_order: dynamicOrder },
}) {
  const onSettings = [];
  const listeners = {};
  globalThis.window = { __TEST_TODAY: today };
  globalThis.document = {
    hidden: false,
    createElement: element,
    documentElement: { style: { setProperty() {} } },
    addEventListener: (name, fn) => {
      listeners[name] = fn;
    },
    removeEventListener() {},
  };
  const container = element();
  const snapshot = data
    ? { channel: 'tw-events', status: 'ok', data: { events: [], punish: [], holidays: [], ...data } }
    : { channel: 'tw-events', status: 'empty', data: null };
  const unmount = mount(container, {
    common,
    snapshot,
    settings,
    onData() {},
    onSettings: (fn) => onSettings.push(fn),
  });
  t.after(unmount);
  const list = container.children[1];
  const texts = (html) => [...html.matchAll(/>([^<]+)</g)].map((m) => m[1].trim()).filter(Boolean);
  return {
    html: () => list.innerHTML,
    heads: () => [...list.innerHTML.matchAll(/<div class="(?:dayhead|empty)">([^<]*)</g)].map((m) => m[1]),
    rows: () => [...list.innerHTML.matchAll(/<li[\s\S]*?<\/li>/g)].map((m) => texts(m[0])),
    applySettings: (next, order = DEFAULT_ORDER) =>
      onSettings.forEach((fn) => fn({ dynamic_types: next, dynamic_order: order })),
    tick: (next) => {
      window.__TEST_TODAY = next;
      listeners.visibilitychange();
    },
  };
}
