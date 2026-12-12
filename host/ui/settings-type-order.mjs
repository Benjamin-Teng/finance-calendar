// host/ui/settings-type-order.mjs
//
// 設定視窗「內容」的台股動態事件類型排序（dynamic-event-types-reorder design D3；spec finance-widgets
// 「排列事件類型」）：拖曳把手或在把手上按上、下方向鍵移動一列。清單與核取方塊由 settings.html 建立。
//
// 拖曳用 Pointer Events：Tauri 在 Windows 預設攔截視窗的拖放，HTML5 drag and drop 在 WebView2 內收不到事件。
//
// 移動時搬的是其他列，正在操作的那一列留在原節點位置：節點一旦離開文件就會失去焦點與 pointer capture。

/**
 * 讓 `list` 的列可以排序。每一列是帶 `data-type`（類型鍵）的直接子元素，內含一個 `.type-handle` 按鈕。
 *
 * @param {HTMLElement} list
 * @param {object} deps
 * @param {() => string[]} deps.savedOrder 最後一份已知設定的順序
 * @param {(order: string[], type: string) => Promise<boolean>} deps.save 送出整組順序，回傳是否成功
 * @param {(type: string) => string} deps.labelOf 類型的顯示名稱
 * @param {(text: string) => void} deps.announce 播報給螢幕閱讀器
 * @returns {{ sync: () => void }} `sync`：設定更新後呼叫，讓清單對齊已儲存的順序
 */
export function attachTypeOrder(list, { savedOrder, save, labelOf, announce }) {
  /** 進行中的拖曳：`{ pointerId, handle, row, before }`，`before`＝按下時的順序。 */
  let drag = null;
  /** 已送出、還沒收到回覆的筆數。 */
  let pending = 0;

  const rows = () => [...list.children];
  const order = () => rows().map((row) => row.dataset.type);
  const sameOrder = (a, b) => a.join() === b.join();

  function arrange(types) {
    if (sameOrder(types, order())) return;
    const sorted = types.map((type) => rows().find((row) => row.dataset.type === type));
    const at = sorted.findIndex((row) => row.contains(list.ownerDocument.activeElement));
    if (at < 0) {
      list.append(...sorted);
    } else {
      sorted[at].before(...sorted.slice(0, at));
      sorted[at].after(...sorted.slice(at + 1));
    }
  }

  /** 拖曳中與等待回覆時以使用者的操作為準；都結束後才對齊，存檔失敗因此回到已儲存的順序。 */
  function sync() {
    if (!drag && pending === 0) arrange(savedOrder());
  }

  async function commit(row) {
    const type = row.dataset.type;
    announce(`${labelOf(type)}移到第 ${rows().indexOf(row) + 1} 項，共 ${rows().length} 項`);
    pending += 1;
    const ok = await save(order(), type);
    pending -= 1;
    if (!ok) announce(`${labelOf(type)}的新順序沒有儲存`);
    sync();
  }

  function endDrag() {
    const ended = drag;
    drag = null;
    ended.row.classList.remove('dragging');
    return ended;
  }

  function cancelDrag() {
    arrange(endDrag().before);
    announce('已取消移動');
    sync();
  }

  list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.type-handle');
    if (!handle || drag || e.button !== 0) return;
    // 觸控按下不會自動取得焦點；有焦點才收得到 Esc 與失焦。拖曳中的列已有標示，不另外顯示鍵盤焦點框。
    handle.focus({ preventScroll: true, focusVisible: false });
    handle.setPointerCapture(e.pointerId);
    drag = { pointerId: e.pointerId, handle, row: handle.closest('[data-type]'), before: order() };
    drag.row.classList.add('dragging');
  });

  list.addEventListener('pointermove', (e) => {
    if (e.pointerId !== drag?.pointerId) return;
    const { row } = drag;
    const middle = (node) => {
      const { top, height } = node.getBoundingClientRect();
      return top + height / 2;
    };
    while (row.previousElementSibling && e.clientY < middle(row.previousElementSibling)) {
      row.after(row.previousElementSibling);
    }
    while (row.nextElementSibling && e.clientY > middle(row.nextElementSibling)) {
      row.before(row.nextElementSibling);
    }
  });

  list.addEventListener('pointerup', (e) => {
    if (e.pointerId !== drag?.pointerId) return;
    const { row, before } = endDrag();
    if (sameOrder(before, order())) sync();
    else commit(row);
  });

  // 放開之前就失去指標或焦點（系統接手觸控、切到別的視窗）等同取消。正常放開後也會收到
  // `lostpointercapture`，那時拖曳已經結束。
  for (const name of ['pointercancel', 'lostpointercapture']) {
    list.addEventListener(name, (e) => {
      if (e.pointerId === drag?.pointerId) cancelDrag();
    });
  }
  list.addEventListener('focusout', (e) => {
    if (drag && e.target === drag.handle) cancelDrag();
  });

  list.addEventListener('keydown', (e) => {
    const handle = e.target.closest('.type-handle');
    if (!handle) return;
    if (drag) {
      // 拖曳中只認 Esc；其他鍵不作用，焦點也不會被 Tab 移走。
      e.preventDefault();
      if (e.key === 'Escape') cancelDrag();
      return;
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault(); // 方向鍵不捲動頁面
    const row = handle.closest('[data-type]');
    const up = e.key === 'ArrowUp';
    const neighbour = up ? row.previousElementSibling : row.nextElementSibling;
    if (!neighbour) return;
    if (up) row.after(neighbour);
    else row.before(neighbour);
    row.scrollIntoView({ block: 'nearest' });
    commit(row);
  });

  return { sync };
}
