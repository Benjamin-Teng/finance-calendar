# Proposal

## Why

休市表編在程式裡，交易所公布新年度後要等下一次發版才更新。設定視窗提示「請更新明年的休市表」時，使用者只能手動編輯設定檔。

## What Changes

- 核對過的休市表另外發布在專案網站，程式可以單獨下載，不必發新版。
- 設定視窗新增「同步休市表」按鈕與上次檢查結果；每個月自動檢查一次，當時沒開機就在下次啟動後補查。
- 時鐘、休市行事曆、動態桌布與年底提醒共用同步後的休市表，更新後立即生效。
- 年底提醒改為引導使用者按「同步休市表」。

## Capabilities

### New Capabilities

- `holiday-table-sync`: 休市表的發布、下載、驗證、採用與同步狀態。

### Modified Capabilities

- `holiday-calendar`: 月檢視依目前採用的休市表。
- `finance-widgets`: 時鐘依目前採用的休市表判斷開收盤。
- `wallpaper-themes`: 使用者設定檔與目前採用的休市表合併；年底提醒的引導文字。

## Impact

- 新模組 `host/src/holiday_sync.rs`（執行緒、指令、事件）與 `host/src/main.rs`、結束流程的接線。
- `host/ui/wallpapers/lib/default-config.mjs`、`astrolabe-draw.mjs`、`widgets/clock.js`、`widgets/custom1.js`、`settings.html`、`settings-wallpaper.mjs`。
- 新的公開檔 `docs/holidays.json` 與產生工具 `host/tools/publish-holidays.mjs`。不新增相依套件。
