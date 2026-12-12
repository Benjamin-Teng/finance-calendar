// host/ui/settings-holiday-sync.mjs
//
// 設定視窗「資料來源」區的休市表同步狀態與「同步休市表」按鈕的純邏輯（change holiday-sync，design.md D6）。
// 不依賴 DOM，測試見 host/tests/settings-holiday-sync.test.mjs；畫面與 IPC 在 settings.html。
//
// 同步狀態來自 `get_holiday_sync`／`holiday-sync` 事件：
//   { running, enabled, revision, last_success: RFC 3339 或 null,
//     outcome: null | { kind: 'updated', markets: [市場 id] } | { kind: 'up_to_date' }
//              | { kind: 'failed', reason: 'network' | 'invalid' | 'needs_update' | 'save' } }
// `running` 為真時 `outcome` 是上一次的結果。

import { NOT_FETCHED_ISOLATED, NOT_FETCHED_OFF, fetchEnabled } from './settings-fetch.mjs';
import { localDateString } from './settings-wallpaper.mjs';

export const SYNC_LABEL = '同步休市表';
export const SYNC_RUNNING_LABEL = '同步中…';
export const SYNC_DISABLED_NOTE = '抓取未啟用，無法同步';

const FAILURES = {
  network: '無法連線，稍後會自動再試',
  invalid: '下載的資料有誤，沿用目前的休市表',
  needs_update: '需要先更新程式',
  save: '無法存檔，稍後會自動再試',
};

const pad2 = (n) => String(n).padStart(2, '0');

/** RFC 3339 → 本機時間 'YYYY-MM-DD HH:MM'；沒有或讀不懂時回 null。 */
function localTime(stamp) {
  const d = new Date(stamp ?? NaN);
  return Number.isNaN(d.getTime()) ? null : `${localDateString(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function outcomeDisplay(outcome, names) {
  switch (outcome?.kind) {
    case 'updated':
      return { text: `已更新：${outcome.markets.map((id) => names.get(id) ?? id).join('、')}`, tone: 'ok' };
    case 'up_to_date':
      return { text: '已是最新', tone: 'ok' };
    case 'failed':
      return { text: FAILURES[outcome.reason] ?? '同步失敗', tone: 'warn' };
    default:
      return { text: '尚未檢查', tone: 'off' };
  }
}

/** 抓取停用的原因，與抓取狀態同一組文字。 */
function disabledReason(status) {
  if (status?.kind === 'off_by_setting') return NOT_FETCHED_OFF;
  if (status?.kind === 'off_isolated') return NOT_FETCHED_ISOLATED;
  return SYNC_DISABLED_NOTE;
}

/**
 * 休市表狀態列與按鈕要顯示的內容。
 * @param {object} args
 * @param {object | null} args.sync  同步狀態；null＝查詢失敗，等事件校正
 * @param {object | null} args.status  `get_fetch_status` 的回覆（啟用與否及原因以它為準，查不到才看 `sync.enabled`）
 * @param {boolean} [args.requesting]  `request_holiday_sync` 還在途
 * @param {string | null} [args.note]  按下後被拒的說明
 * @param {Map<string, string>} [args.names]  市場 id → 中文名稱
 * @returns {{ text: string, detail: string[], tone: 'ok' | 'warn' | 'off', button: { text: string, disabled: boolean } }}
 */
export function holidaySyncDisplay({ sync, status, requesting = false, note = null, names = new Map() }) {
  const running = sync?.running === true;
  const enabled = fetchEnabled(status, sync);
  const button = {
    text: running ? SYNC_RUNNING_LABEL : SYNC_LABEL,
    disabled: running || !enabled || requesting,
  };
  if (running) return { text: `休市表：${SYNC_RUNNING_LABEL}`, detail: [], tone: 'ok', button };

  const when = localTime(sync?.last_success);
  const detail = when ? [`上次檢查：${when}`] : [];
  if (!enabled) return { text: `休市表：${disabledReason(status)}`, detail, tone: 'off', button };
  if (note) return { text: `休市表：${note}`, detail, tone: 'warn', button };
  if (!sync) return { text: '休市表：查詢失敗', detail, tone: 'warn', button };

  const { text, tone } = outcomeDisplay(sync.outcome, names);
  // last_success 是上次成功檢查的時間；失敗時寫明，免得被看成這一次。
  if (sync.outcome?.kind === 'failed') {
    return { text: `休市表：${text}`, detail: when ? [`上次成功檢查：${when}`] : [], tone, button };
  }
  return { text: `休市表：${text}`, detail, tone, button };
}

/** `request_holiday_sync` 回覆後的說明；null＝不需要，畫面由隨後的事件更新。 */
export function syncReplyNote(reply) {
  switch (reply?.outcome) {
    case 'started':
    case 'already_running':
      return null;
    case 'disabled':
      return SYNC_DISABLED_NOTE;
    default:
      return '無法同步：宿主回覆無法辨識';
  }
}

/** `request_holiday_sync` 被拒（沒有同步執行緒、正在因更新結束）時的說明。 */
export function syncErrorNote(err) {
  return `無法同步：${err?.message ?? err}`;
}
