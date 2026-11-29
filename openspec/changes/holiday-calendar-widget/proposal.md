# Proposal

## Why

時鐘只告訴使用者「現在」哪個市場開盤，想知道「哪天休市」還得一個個交易所的官網去翻。宿主已內建六個市場的年度休市表
（動態桌布與時鐘共用），把它畫成一份可篩選的日曆，就能一眼看出各市場的休市日與半日市。來源：使用者 2026-11-26 需求
（kata `zgcb`）。

## What Changes

- 擴充插槽 `custom1` 換成專屬顯示模組「休市行事曆」：時鐘那六個市場（JP／KR／TW／HK／UK／US）的休市日與半日市疊在同一份
  日曆上。
- 月檢視與年檢視可切換，預設月檢視；可往前、往後翻頁並回到今天。
- 使用者可勾選要看的市場，預設六個全選；檢視與篩選記在小工具本身，重新開啟後保留。
- 休市表沒涵蓋的月份與年度標示「資料只到某日」，不把未知日子畫成正常交易日而不提示。
- `custom1` 在設定視窗、系統匣訊息中的名稱改為「休市行事曆」。`custom2`–`custom5` 不變。

## Capabilities

### New Capabilities

- `holiday-calendar`：休市行事曆小工具的顯示內容、檢視切換、市場篩選與資料涵蓋提示。

### Modified Capabilities

- `finance-widgets`：「小工具清單」改為五個財經小工具、休市行事曆與四個擴充插槽；「擴充插槽小工具」的範圍改為 `custom2`–`custom5`。
- `widget-host-windows`：「預設版面」的預設關閉清單改為休市行事曆與四個擴充插槽（預設格座標不變）。

## Impact

- 前端：`host/ui/widgets/custom1.js`（換成行事曆）、新增純邏輯模組 `host/ui/holiday-calendar.mjs`、`host/ui/widget.css`、
  `host/ui/settings.html` 與 `host/ui/widget.html`（顯示名稱）。
- Rust：`host/src/widgets.rs` 的 `WIDGET_SPECS` 只改 `custom1` 的顯示名稱；縮放框、預設格座標、核心、視窗管理、設定結構
  不變，`custom1` 通道仍保留註冊（行事曆不讀它）。
- 資料：只讀內建 `host/ui/wallpapers/config/wallpaper-config.default.json` 的 `markets` 與 `holidays`，不新增抓取。
- 測試：新增 `host/tests/holiday-calendar.test.mjs`；`compare.mjs` 加行事曆情境與基準檔。
