# Design

## Context

- 擴充插槽 `custom1`–`custom5` 共用 `host/ui/widgets/custom.js`，各自有一個一行的薄包裝 `customN.js`。換成專屬模組只要改
  `custom1.js`（AGENTS.md「擴充插槽接法」）。
- 六市場的時區、時段與年度休市表在 `host/ui/wallpapers/config/wallpaper-config.default.json`，時鐘以
  `loadDefaultConfig()`（`host/ui/wallpapers/lib/default-config.mjs`）讀內建預設、`holidayOn()`
  （`host/ui/wallpapers/lib/config-holidays.mjs`）查表。行事曆沿用同一條路，和時鐘看到的資料一致。
- 小工具視窗不可聚焦（`WS_EX_NOACTIVATE`），能收滑鼠點擊與滾輪，收不到鍵盤；編輯版面期間整個內容是拖曳區。
- 倍率由 Rust 的 `WIDGET_SPECS` 最小框／舒適框決定（`layout::content_zoom`），頁面只負責填滿視窗。

## Goals / Non-Goals

**Goals：** 純前端完成；不改核心、視窗管理、設定結構；資料與時鐘同源。

**Non-Goals：**

- 不讀使用者的 `wallpaper-config.json`（與時鐘相同，只讀內建預設）。
- 不顯示延後開盤、縮短時段等特殊交易日（休市表目前沒有這類資料）。
- 不提供鍵盤操作（視窗不可聚焦）。
- 不改 `custom1` 的縮放框、預設格座標與預設開關（仍預設關閉）。

## Decisions

### D1：純邏輯模組＋薄顯示層

`host/ui/holiday-calendar.mjs`（不碰 DOM）負責：期間計算（`todayPeriod`、`shiftPeriod`）、月格資料（`monthGrid(config, year, month, markets, today)`：每格的日期、
是否本月、週末、今天、各市場狀態）、本月清單（`monthHolidayList`）、年檢視每日的休市市場數（`yearGrid`）、涵蓋範圍提示
（`coverageNotes`）、偏好的讀寫與正規化（`normalizePrefs`）。`custom1.js` 只把結果畫成 DOM 並接按鈕事件。
這樣規格裡的情境全部能在 Node 測試（`host/tests/holiday-calendar.test.mjs`），不必開瀏覽器。

替代方案：直接在 `custom1.js` 裡算。不採用：時鐘已示範「純函式＋薄顯示」的分工，測試也照這個模式寫。

### D2：市場狀態沿用 `holidayOn`

每個日期對每個市場呼叫 `holidayOn(config, id, date)`：`closed`→休市、`half`→半日市（附 `close`）、`unknown`→超出涵蓋範圍、
`open`→無標示。週末不查表（休市表只收平日）。日期就是交易所當地日期，不做時區換算：日曆格代表日曆日，休市表的日期本來
就以當地日期記錄。

### D3：偏好存在 `localStorage`

鍵 `fc-holiday-calendar`，值 `{ v: 1, view: 'month'|'year', markets: ['JP', ...] }`。讀到格式不對、未知市場或沒有值時退回
預設（月檢視、六個全開）；`markets` 為空陣列是合法的使用者選擇，照存。顯示期間（哪一年哪一月）不存，每次開啟回到今天。
WebView2 的小工具資料夾是持久的（`webview_env::with_widget_data_dir`），重新開啟與宿主重啟後都讀得到。

替代方案：寫進 `settings.json` 的 `widgets.custom1`。不採用：要改設定結構與 `merge_user_patch` 的白名單，違反「換成專屬
模組不需修改設定結構」；且這兩個偏好只有本小工具在用。

### D4：版面

- 頂端一列：標題「休市行事曆」與期間文字（`2026 年 11 月`／`2026 年`）；翻頁「‹」「今天」「›」與「月／年」切換放在第二列
  左側。頂列右側留給編輯版面的字級鈕（`.font-row`，右上角），兩者不重疊；沿用清單類 `.panel > header > .ttl` 的結構，
  讓 widget.css 既有的「編輯版面時標題讓位給字級鈕」規則直接適用。
- 只有頂列與按鈕列固定；市場開關鈕、日期格、清單、年格與底部提示都在既有的 `.scroll-area` 內（原生捲動，與清單類
  相同），最小框下捲動區仍有足夠高度。
- 第二列之後：六個市場開關鈕（簡寫＋市場色），關掉時變灰。
- 月檢視：7 欄日期格，每格右上日期數字、下方各市場的小色塊（休市＝實心、半日市＝外框）；格下方為本月清單，可捲動。
- 年檢視：十二個小月曆，欄數依寬度 2、3 或 4 欄（日期數字至少 9px，最窄寬度只放得下 2 欄）；有休市的日子以市場色（只開一個市場時）或依休市市場數加深的強調色標示。
- 底部：涵蓋範圍提示與「請至少選一個市場」「休市表讀取失敗」等訊息。
- 市場色固定六色，取在深色半透明背景上可分辨的色相（實作時以對比檢查定值，寫在 `widget.css` 的 CSS 變數）。

### D5：縮放框與名稱

`custom1` 沿用擴充插槽的縮放框（最小 239 × 136、舒適 470 × 204），預設格座標也不變：行事曆的內容高於框時整塊以原生捲動
瀏覽（與清單類小工具相同），不必把最小框拉高到月曆的自然高度。這樣 `DEFAULT_GRID_RECTS` 的「不小於最小格數」屬性測試
（`layout.rs` 的 `preset_rects_fit_min_size_on_workspaces_with_aspect_ratio_at_least_0_53`）與舊設計高度對照測試都不受影響，
主規格「預設版面」只需改名稱。頂列在窄寬度時換行（期間文字一列、按鈕一列），市場開關鈕可換行，保證在 239 寬內不出現
水平捲動；以瀏覽器驗證腳本量測。

替代方案：給行事曆自己的較高最小框。不採用：預設格 14 × 8 在高寬比 0.53 的小螢幕上撐不起較高的最小框，得重排五個插槽的
預設格並改版面屬性測試與主規格，代價大於收益（使用者本來就可在編輯版面拉大）。

顯示名稱改為「休市行事曆」：`WIDGET_SPECS` 的 `display_name`（系統匣「空間不足，暫時隱藏」用）、`settings.html` 的
`WIDGET_LABELS`（並把 `custom1` 加進 `FINANCE_WIDGET_IDS`，列在「財經小工具」群組）、`widget.html` 的
`WIDGET_DISPLAY_NAMES`（編輯版面佔位外框）。

### D6：日期換日

每分鐘重算一次「今天」，跨日時重畫（今天標示移動；顯示的期間不自動跳月，避免使用者翻頁中被拉回）。`visibilitychange` 回到
可見時也重算一次。

### D7：測試與既有腳本

- 既有腳本把 `custom1` 當成空白插槽的代表（`verify-4.7-scroll.mjs`、`verify-font-controls-geometry.mjs`、
  `measure-list-collapse.mjs` 等）。改指向 `custom2`，行為不變。
- `compare.mjs` 新增行事曆情境（固定日期 2026-12-01、預設偏好）與基準檔；時間由既有的固定時間注入決定。
  `localStorage` 在每次測試的暫存 profile 中是空的，預設偏好成立。需要非預設偏好的情境（只開 US、年檢視、重新載入保留）
  放在 `verify-holiday-calendar.mjs`，以點擊按鈕操作或 `Page.addScriptToEvaluateOnNewDocument` 預先寫入 `localStorage`。
- 真正的 WebView2 小工具資料夾在宿主重啟後保留 `localStorage`，headless 驗證涵蓋不到，列為實機驗收項目。

## Risks / Trade-offs

- [預設格 14 × 8 對月曆偏矮] → 內容需要捲動才看得到整個月；使用者可在編輯版面拉大（D5）。
- [`localStorage` 被清除（例如重灌 WebView2 資料夾）] → 退回預設偏好，不影響功能。
- [休市表不完整（如 HK 2027 只到 10-08）] → 以涵蓋範圍提示告知，見 spec「休市表涵蓋範圍提示」。

## Migration Plan

無資料遷移。使用者原本若在 `custom1` 放了 `custom1.json`，更新後改顯示行事曆，該檔不再被顯示（通道仍註冊，資料檔不刪）。
