# Tasks

> 執行路徑：SDD｜觸發條件：②③

## 1. 行事曆純邏輯模組

- [x] 1.1 新增 `host/ui/holiday-calendar.mjs`：`monthGrid`、`monthHolidayList`、`yearGrid`、`coverageNotes`、`normalizePrefs`、`shiftPeriod`／`todayPeriod`、市場清單（id、簡寫、順序沿用 `exchange-clock.mjs` 的 `EXCHANGES`），以 `holidayOn` 查表（design D1–D3）；`node --test host/tests/holiday-calendar.test.mjs` 全過（需求：月檢視顯示各市場休市日）
- [x] 1.2 月檢視測試：聖誕節多市場休市、半日市收盤時間、今天標示、週日起算與週末格（測試：host/tests/holiday-calendar.test.mjs::月檢視：聖誕節多市場休市、::月檢視：半日市、::月檢視：今天）（需求：月檢視顯示各市場休市日）
- [x] 1.3 年檢視與翻頁測試：年格十二個月、休市市場數、翻到下一期與回到今天的期間計算、偏好沒有值時為月檢視（測試：host/tests/holiday-calendar.test.mjs::年檢視：休市日標示、::翻頁與回到今天、::預設月檢視）（需求：切換月檢視與年檢視）
- [x] 1.4 篩選與偏好測試：只開 US、全部關掉時沒有任何標示並回報「無市場」、偏好正規化（壞值、未知市場、空陣列保留）與序列化往返（測試：host/tests/holiday-calendar.test.mjs::篩選：只看美股、::篩選：全部關掉、::偏好：重新開啟保留）（需求：篩選市場）
- [x] 1.5 涵蓋範圍測試：HK 2027-11 提示「HK 資料只到 2027-10-08」（以測試內建的 config 片段固定，不依賴內建表日後更新）、2030 年尚無資料、config 為 null 時無標示並回報讀取失敗（測試：host/tests/holiday-calendar.test.mjs::涵蓋：香港資料只到 10 月、::涵蓋：尚無年度資料、::涵蓋：讀不到休市表、::涵蓋：待複核年度）（需求：休市表涵蓋範圍提示）

## 2. 顯示層、名稱與基準檔

- [x] 2.1 `host/ui/widgets/custom1.js` 換成行事曆顯示模組（design D4、D6）：頂列（標題＋期間）、按鈕列（翻頁、今天、月／年）與 `.scroll-area`（內含市場開關鈕、月格與清單、年格、底部提示）（含「請至少選一個市場」「休市表讀取失敗」）；偏好經 `localStorage`；每分鐘與 `visibilitychange` 重算今天（需求：月檢視顯示各市場休市日）
- [x] 2.2 `host/ui/widget.css` 加行事曆樣式與六個市場色 CSS 變數；窄寬度時頂列與開關鈕換行（design D5）（需求：窄小的框照常可用）
- [x] 2.3 `compare.mjs` 的 `scenarios.mjs` 新增情境 `holiday-calendar`（widget `custom1`、2026-12-01、預設偏好）並以 `--update` 產生基準檔、讀過 diff；`node host/tests/compare/compare.mjs` 全部 PASS（測試：host/tests/compare/golden/holiday-calendar.txt）（需求：月檢視顯示各市場休市日）
- [x] 2.4 新增 `host/tests/compare/verify-holiday-calendar.mjs`（chrome-headless-shell、fixture 模式），逐項斷言並輸出 PASS／FAIL：切年檢視（2026 年、12/25 有標示）；翻到下一月再按「今天」回到本月；只開 US 時 12/25 只標 US；全部關掉顯示「請至少選一個市場」；同一 profile 內切年檢視＋只開 JP 後重新載入，檢視與篩選保留、期間回到今天；固定時間 2026-11-28 23:59 推進到 11-29 00:01 後今天標示移動、月份不變；寬 239 CSS px、高 136 CSS px 時 `scrollWidth ≤ clientWidth`、每個按鈕完整在面板內，且 `.scroll-area` 的 `clientHeight` 不小於面板高度的一半、`scrollHeight > clientHeight`、設定 `scrollTop` 後確實捲動；編輯版面（模擬 `edit-mode` 與字級鈕）時 `.font-row` 與頂列、按鈕列的每個按鈕互不相交；`settings.html` 的 `custom1` 列顯示「休市行事曆」並在「財經小工具」群組（測試：host/tests/compare/verify-holiday-calendar.mjs::切到年檢視、::翻頁與回到今天、::只看美股、::全部關掉、::重新開啟保留篩選、::跨日、::預設大小、::編輯版面字級鈕不重疊、::設定中的休市行事曆）（需求：切換月檢視與年檢視）
- [x] 2.5 `host/src/widgets.rs` 的 `WIDGET_SPECS`：`custom1` 改用 `WidgetSpec` 直接建構，名稱「休市行事曆」、縮放框與 `custom_spec` 相同；新增測試 `custom1_is_holiday_calendar_with_slot_zoom_box`；`cargo test` 與 `cargo clippy --all-targets` 全過（測試：host/src/widgets.rs::custom1_is_holiday_calendar_with_slot_zoom_box）（需求：小工具清單）
- [x] 2.6 `host/ui/settings.html` 的 `WIDGET_LABELS.custom1` 改「休市行事曆」並把 `custom1` 加進 `FINANCE_WIDGET_IDS`；`host/ui/widget.html` 的 `WIDGET_DISPLAY_NAMES` 加 `custom1: '休市行事曆'`；由 2.4 的 `::設定中的休市行事曆` 驗證（需求：小工具清單）

## 3. 既有腳本改指 custom2

- [x] 3.1 以 `custom1` 代表空白插槽的腳本改指 `custom2`：`verify-4.7-scroll.mjs`、`verify-font-controls-geometry.mjs`、`measure-list-collapse.mjs`（`host/tests/*.test.mjs` 沒有需要改的案例：它們以 stub 取代模組或直接匯入 `custom.js`）；逐支重跑 PASS，並跑 `node host/tests/custom-null-snapshot.test.mjs` 確認插槽「尚未設定」與內容摘要不變（測試：host/tests/custom-null-snapshot.test.mjs）（需求：擴充插槽小工具）
- [x] 3.2 `cargo test` 中涵蓋預設開關與預設格的既有測試照常全過，證明預設版面不變（測試：host/src/widgets.rs::plan_creates_newly_enabled_and_closes_newly_disabled、host/src/layout.rs::preset_rects_fit_min_size_on_workspaces_with_aspect_ratio_at_least_0_53）（需求：預設版面）

## 4. 文件與實機驗收

- [x] 4.1 AGENTS.md「現況」與「擴充插槽接法」補休市行事曆（custom1 已是專屬模組、偏好存 localStorage、沿用插槽縮放框）；根目錄 `README.md` 使用者說明加一段；`npx markdownlint-cli2` 0 issue（infra）
- [x] 4.2 實機驗收清單（交使用者）：在正式宿主開啟休市行事曆、改檢視與篩選後結束並重新啟動宿主，偏好仍保留（WebView2 小工具資料夾的 `localStorage`，headless 涵蓋不到；design D7）（需求：篩選市場）
