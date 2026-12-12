# Tasks

> 執行路徑：SDD｜觸發條件：①②③

## 1. 發布檔與驗證採用

- [x] 1.1 `host/tools/publish-holidays.mjs` 與 `docs/holidays.json`（revision 1），測試核對與預設設定檔一致、內容未變不升 revision（需求：發布核對過的休市表）（測試：host/tests/publish-holidays.test.mjs::發布檔與內建資料一致、內容有變才升版）
- [x] 1.2 `holiday_sync` 的表格驗證、採用判定、同步檔與狀態檔讀寫、變更市場比較（design D2）（需求：只採用有效且較新的休市表）（測試：host/src/holiday_sync.rs::valid_newer_table_is_adopted、invalid_table_is_rejected_whole、missing_current_year_is_rejected、newer_builtin_wins_after_upgrade、corrupt_files_fall_back_to_builtin）

## 2. 同步執行緒、指令與事件

- [x] 2.1 到期判斷與執行緒（design D4），沿用閘門與 HTTP 用戶端（需求：每月自動檢查）（測試：host/src/holiday_sync.rs::due_once_per_taipei_month、missed_month_is_checked_after_start、failure_retries_after_six_hours、disabled_gate_makes_no_request）
- [x] 2.2 `request_holiday_sync`、`get_holiday_sync`、`get_holiday_table` 與 `holiday-sync` 事件，更新後喚醒桌布協調迴圈（design D3、D5）（需求：手動同步休市表、同步後立即生效）（測試：host/src/holiday_sync.rs::manual_request_starts_immediately、running_request_is_absorbed、only_settings_window_can_request、adoption_order_is_file_memory_event_wake）
- [x] 2.3 `StartGate` 許可與三條結束路徑接線，停止後不寫檔不發事件（需求：同步不影響程式結束）（測試：host/src/holiday_sync.rs::stop_prevents_writes_and_events）

## 3. 頁面與設定視窗

- [x] 3.1 `loadDefaultConfig` 套用目前採用的休市表，星盤改用同一函式；時鐘與休市行事曆收到新 revision 時重新載入（design D3、D5）（需求：同步後立即生效、月檢視顯示各市場休市日、時鐘顯示六個交易所時間、休市表新舊資料合併）（測試：host/tests/holiday-table.test.mjs::套用同步後的休市表、指令失敗時用內建、收到新版時重新載入、使用者自加日期仍保留）
- [x] 3.2 設定視窗狀態列、按鈕與年底提醒文字（design D6）（需求：手動同步休市表、可編輯的主題設定檔）（測試：host/tests/settings-holiday-sync.test.mjs::同步中停用按鈕、各種結果的文字、未啟用時停用、更新後提醒重算）
- [x] 3.3 `config/README.md` 的維護者發布步驟、`README.md`、`AGENTS.md`、`host/README.md`（infra）

## 4. 整合驗證

- [x] 4.1 以本機 HTTP 伺服器走完整下載流程：更新、已是最新、壞資料、較新 schema、連線失敗（需求：只採用有效且較新的休市表、手動同步休市表）（測試：host/src/holiday_sync.rs::end_to_end_over_loopback）
- [x] 4.2 fmt、三組 clippy、三組 test、全部前端測試與 compare 通過，輸出附在回報（infra）
