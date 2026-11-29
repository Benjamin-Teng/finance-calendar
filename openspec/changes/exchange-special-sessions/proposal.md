# Proposal

## Why

時段模型只能把收盤提前（半日市），表達不了延後開盤或整天順延。KRX 每年有兩天這樣調整：年初開盤日正規盤延後到 10:00 開盤
（收盤仍 15:30，KRX 每年發臨時變更公告，例：2025 年公告 `https://kind.krx.co.kr/external/2024/12/17/000102/20241216000236/70780.htm`），
大學修學能力試驗當天整天順延 1 小時（正規盤 10:00–16:30）。這兩天時鐘的 KR 格會在 09:00–10:00 誤顯示開盤、修能日 15:30–16:30
誤顯示收盤。來源：change `clock-six-exchanges` 的審查（kata `147x`）。

## What Changes

- 休市表的日期列新增「特殊交易時段」：`session.open`（延後開盤到指定的當地時刻）與 `session.shift`（現貨時段整體順延指定分鐘），
  兩者可並用；只調整該市場的現貨正規盤與集合競價時段，盤前盤後與期貨夜盤不變。
- 時段展開、星盤狀態與時鐘開收盤依調整後的時段判斷；「接下來」的開盤時刻跟著移動。
- 設定檔讀取端檢查與 JSON schema 接受並檢查新欄位；設定檔說明文件補語意。
- 內建資料本次不新增日期：KRX 2027 年開盤日（2027-01-04）與 2027 年修能日的官方公告尚未發布，另開待辦在公告後補。

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

- `wallpaper-themes`：新增「休市表的特殊交易時段」requirement（設定檔可標示延後開盤與整天順延，星盤依此呈現）。
- `finance-widgets`：新增「時鐘依特殊交易時段判斷開收盤」requirement。

## Impact

- 前端純邏輯：`host/ui/wallpapers/lib/config-holidays.mjs`（`holidayOn` 回傳新狀態、`validateThemeConfig` 檢查）、
  `host/ui/wallpapers/lib/astrolabe-sessions.mjs`（`expandMarket` 套用調整）。時鐘 `host/ui/exchange-clock.mjs` 經 `marketState`
  自動生效，不需改。
- 設定檔：`host/ui/wallpapers/config/wallpaper-config.schema.json`、`config/README.md`；預設檔內容不變。
- 測試：`host/tests/wallpapers/astrolabe-sessions.test.mjs`、`config-holidays.test.mjs`、`host/tests/exchange-clock.test.mjs`、
  schema 樣本 `host/tests/wallpapers/config-valid/`、`config-invalid/`。
- Rust 不變（只做頂層鍵合併，巢狀內容以頁面為準）。
