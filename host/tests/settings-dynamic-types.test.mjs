// host/tests/settings-dynamic-types.test.mjs
//
// dynamic-event-types-and-revenue task 2.2（design.md D6）：設定視窗「內容」的六個台股動態事件類型。
// 鎖住：項目的預設順序與文字、切換只送該項的 patch、送出失敗時還原勾選，以及表單回填。
// 排序由 settings-dynamic-order.test.mjs 負責，這裡換成不作用的測試樁。
//
// 做法比照 settings-font-scale.test.mjs：從 settings.html 抽出原始碼，在 Node vm context 內以測試樁執行。
//
// 執行：node --test host/tests/settings-dynamic-types.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 統一成 LF：新 checkout 是 CRLF，下面以換行切原始碼。
const html = readFileSync(path.join(__dirname, '..', 'ui', 'settings.html'), 'utf8').replace(/\r\n/g, '\n');
const fixture = JSON.parse(readFileSync(path.join(__dirname, '..', 'ui', 'fixtures', 'settings.json'), 'utf8'));

function extract(startText, endText) {
  const start = html.indexOf(startText);
  assert.ok(start >= 0, `settings.html 找不到 ${startText}`);
  const end = html.indexOf(endText, start);
  assert.ok(end >= 0, `settings.html 找不到 ${startText} 的結尾`);
  return html.slice(start, end + endText.length);
}

const OPTIONS_SOURCE =
  extract('const DYNAMIC_TYPE_OPTIONS = [', '\n      ];\n') + extract('const dynamicTypePending = ', ';\n');
const EXPECTED = [
  ['dynamic-type-earnings', '財報'],
  ['dynamic-type-conference', '法說會'],
  ['dynamic-type-meeting', '股東會'],
  ['dynamic-type-dividend', '除權息'],
  ['dynamic-type-punish', '處置股'],
  ['dynamic-type-revenue', '月營收'],
];

function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const child of node.children) walk(child, fn);
}

/**
 * 執行 settings.html 真正的 `patch`／`renderForm`／`buildContentSection`。後端換成測試樁：每筆
 * `updateSettings` 停在 `requests`，由測試決定成敗與順序；`focusedId` 是目前有焦點的控制項。
 */
function build() {
  const state = { saved: structuredClone(fixture), requests: [], focusedId: null };
  const nodes = [];
  const others = {};
  const context = vm.createContext({
    WIDGET_IDS: [],
    renderTheme: () => {},
    setStatus: () => {},
    attachTypeOrder: () => ({ sync: () => {} }),
    isFocused: (id) => id === state.focusedId,
    bridge: {
      updateSettings: (obj) =>
        new Promise((resolve, reject) => state.requests.push({ patch: JSON.parse(JSON.stringify(obj)), resolve, reject })),
    },
    el: (tag, props, ...children) => ({ tag, props, children: children.flat(), checked: false }),
    document: {
      getElementById: (id) => nodes.find((n) => n.props.id === id) ?? (others[id] ??= { checked: false }),
    },
  });
  vm.runInContext(
    [
      'let current = null;',
      'let typeOrder = null;',
      OPTIONS_SOURCE,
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
  walk(context.__section, (n) => nodes.push(n));
  context.load(structuredClone(state.saved));

  const boxes = Object.fromEntries(
    nodes.filter((n) => n.props.type === 'checkbox').map((n) => [n.props.id, n]),
  );
  return {
    state,
    nodes,
    boxes,
    /** 使用者點一下：瀏覽器先改 checked、給焦點，再觸發 change。 */
    click(id) {
      state.focusedId = id;
      boxes[id].checked = !boxes[id].checked;
      return boxes[id].props.onchange();
    },
    /** 後端處理第 `i` 筆：`event` 是 `settings` 事件相對於回覆的先後（失敗不廣播）。 */
    async settle(i, ok, event = 'before') {
      const { patch, resolve, reject } = state.requests[i];
      if (!ok) {
        reject('存檔失敗（模擬）');
      } else {
        Object.assign(state.saved.dynamic_types, patch.dynamic_types);
        const merged = structuredClone(state.saved);
        if (event === 'before') context.onSettingsEvent(structuredClone(merged));
        resolve(merged);
        if (event === 'after') {
          await flush();
          context.onSettingsEvent(structuredClone(merged));
        }
      }
      await flush();
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('六個核取方塊依序排列，各有標籤，並以 fieldset／legend 成組', () => {
  const { nodes } = build();
  const fieldset = nodes.find((n) => n.tag === 'fieldset');
  assert.ok(fieldset, '應有 fieldset');
  assert.equal(fieldset.children[0].tag, 'legend');
  assert.deepEqual([...fieldset.children[0].children], ['台股動態事件']);

  const labels = [];
  walk(fieldset, (n) => {
    if (n.tag === 'label') labels.push([n.children[0].props.id, n.children[1]]);
  });
  assert.deepEqual(labels, EXPECTED);
});

test('切換單一類型只送該欄位', async () => {
  for (const [id] of EXPECTED) {
    const key = id.replace('dynamic-type-', '');
    const page = build();
    for (const i of [0, 1]) {
      const checked = !page.boxes[id].checked;
      page.click(id);
      assert.deepEqual(page.state.requests[i].patch, { dynamic_types: { [key]: checked } });
      await page.settle(i, true);
      assert.equal(page.boxes[id].checked, checked, '成功時維持使用者的選擇');
    }
  }
});

test('送出失敗時還原勾選', async () => {
  for (const id of ['dynamic-type-revenue', 'dynamic-type-dividend']) {
    const page = build();
    const before = page.boxes[id].checked;
    page.click(id);
    await page.settle(0, false);
    assert.equal(page.boxes[id].checked, before);
  }
});

// 回覆之前就連點：不論各筆成敗、`settings` 事件比回覆先到或後到，最後畫面都要等於已儲存值。
for (const [name, results] of [
  ['兩次皆失敗', [false, false]],
  ['先成功後失敗', [true, false]],
  ['先失敗後成功', [false, true]],
  ['兩次皆成功', [true, true]],
  ['三次、只有第一次失敗', [false, true, true]],
]) {
  test(`連點同一個核取方塊：${name}`, async () => {
    for (const event of ['before', 'after']) {
      for (const id of ['dynamic-type-revenue', 'dynamic-type-dividend']) {
        const page = build();
        for (const _ of results) page.click(id);
        for (const [i, ok] of results.entries()) await page.settle(i, ok, event);
        const saved = page.state.saved.dynamic_types[id.replace('dynamic-type-', '')];
        assert.equal(page.boxes[id].checked, saved, `${id}，事件 ${event}`);
      }
    }
  });
}

test('第一筆回覆後、第二筆回覆前再點第三次：送出的值與最後畫面都照使用者的操作', async () => {
  const id = 'dynamic-type-dividend'; // 預設未勾選
  for (const event of ['before', 'after']) {
    for (const firstOk of [true, false]) {
      const page = build();
      page.click(id); // 勾
      page.click(id); // 取消
      await page.settle(0, firstOk, event);
      assert.equal(page.boxes[id].checked, false, '第二筆還沒回覆，維持使用者最後的操作');

      page.click(id); // 再勾
      assert.deepEqual(page.state.requests[2].patch, { dynamic_types: { dividend: true } });
      await page.settle(1, true, event);
      assert.equal(page.boxes[id].checked, true, '第三筆還沒回覆，維持使用者最後的操作');
      await page.settle(2, true, event);
      assert.equal(page.boxes[id].checked, true);
      assert.equal(page.state.saved.dynamic_types.dividend, true);
    }
  }
});

test('回覆在途時焦點移到別的核取方塊，回填也不覆蓋還在等的那一格', async () => {
  const id = 'dynamic-type-dividend';
  const other = 'dynamic-type-punish';
  for (const event of ['before', 'after']) {
    const page = build();
    page.click(id); // 勾
    page.click(id); // 取消
    page.click(other); // 焦點移走，renderForm 不再以焦點略過 id
    await page.settle(0, true, event);
    assert.equal(page.boxes[id].checked, false);
    assert.equal(page.boxes[other].checked, false);

    await page.settle(1, true, event);
    await page.settle(2, true, event);
    assert.equal(page.boxes[id].checked, page.state.saved.dynamic_types.dividend);
    assert.equal(page.boxes[other].checked, page.state.saved.dynamic_types.punish);
  }
});

/** 以 `focusedId` 為目前焦點執行 renderForm，回傳六個核取方塊的勾選狀態。 */
function render(settings, { focusedId, skipFocused } = {}) {
  const els = {};
  const context = vm.createContext({
    WIDGET_IDS: [],
    renderTheme: () => {},
    typeOrder: { sync: () => {} },
    isFocused: (id) => id === focusedId,
    document: { getElementById: (id) => (els[id] ??= { checked: false }) },
  });
  vm.runInContext(`${OPTIONS_SOURCE}\n${extract('function renderForm(', '\n      }\n')}`, context);
  context.renderForm(settings, { skipFocused });
  return Object.fromEntries(EXPECTED.map(([id]) => [id, els[id]?.checked ?? false]));
}

test('表單依設定回填，預設只有除權息未勾選', () => {
  assert.deepEqual(
    render(fixture),
    Object.fromEntries(EXPECTED.map(([id]) => [id, id !== 'dynamic-type-dividend'])),
  );
});

test('回填時略過使用者正在操作的核取方塊，其他項照常更新', () => {
  const shown = render(fixture, { focusedId: 'dynamic-type-punish', skipFocused: true });
  assert.equal(shown['dynamic-type-punish'], false);
  assert.equal(shown['dynamic-type-earnings'], true);
});
