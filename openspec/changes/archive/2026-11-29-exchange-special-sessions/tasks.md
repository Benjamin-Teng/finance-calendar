# Tasks

> 執行路徑：SDD｜觸發條件：②③

## 1. 休市表格式與讀取端檢查

- [x] 1.1 `host/ui/wallpapers/lib/config-holidays.mjs`：`holidayOn` 對帶 `session` 的日期回 `{ status: 'special', name, session, src? }`；`validateThemeConfig` 檢查 `session` 為物件、至少一個鍵、`open` 為 HH:MM、`shift` 為 1–180 整數、不得與 `half` 並用、不得有其他鍵（design D1、D2）；更新檔頭語意說明（需求：休市表的特殊交易時段）
- [x] 1.2 測試：`special` 狀態與 `session` 原樣回傳、各種不合法 `session` 都回警告（含 `open: '25:00'`、`session: null`、`shift: 60.5`、多餘鍵、與 `half` 並用）、內建預設檔仍零警告（測試：host/tests/wallpapers/config-holidays.test.mjs::holidayOn：特殊交易時段、::validateThemeConfig：特殊交易時段設定錯誤）（需求：休市表的特殊交易時段）
- [x] 1.3 `config/wallpaper-config.schema.json` 的 `holidayDay` 加 `session`（`open`、`shift` 的型別與範圍、與 `half` 互斥，附 description），並更新 `holidays` 與 `holidayDay` 的 description 提到特殊交易時段；`host/tests/wallpapers/config-valid/` 加一份含兩種 session 的合法樣本、`config-invalid/` 加 `session-bad-open.json` 與 `session-with-half.json`（錯誤樣本由該目錄的 `generate.mjs` 產生，改 generate.mjs 後重產）；`bash host/tests/wallpapers/check-config-schema.sh` 輸出 PASS（需求：休市表的特殊交易時段）
- [x] 1.4 `config/README.md`：休市表語意加一條「特殊交易時段」（欄位、套用順序與範圍、整份忽略規則、與半日市互斥、目前內建表沒有這類日期）；同步改格式列 `<id>.<year>.days[]`（加 session 形式）、讀取端檢查清單（加 session 檢查），並改寫「待查證與已知限制」中「半日市以外的特殊交易日（延後開盤、縮短時段等）未建模」那一句；`npx markdownlint-cli2` 0 issue（infra）

## 2. 時段展開、星盤與時鐘

- [x] 2.1 `host/ui/wallpapers/lib/astrolabe-sessions.mjs` 的 `expandMarket`：`special` 當天只對 `regular`／`auction` 先加 `shift` 再以 `open` 裁切；`session` 任何一欄不合法就整份忽略、當天照一般交易日並記警告（design D2、D3）；更新檔頭規則說明（需求：休市表的特殊交易時段）
- [x] 2.2 星盤測試：延後開盤（首爾 09:30 非交易中、接下來的首爾開盤 10:00、15:30 收盤不變）、整天順延（16:25 集合競價、16:30 起非現貨）、順延並延後開盤（shift 60＋open 10:30：10:15 非交易中、接下來開盤 10:30、收盤 16:30）、其他時段不變（NXT 盤前盤後與夜盤的 t0／t1 與一般日相同）、設定錯誤（`open: '25:00'` 加 `shift: 60` 整份忽略、照一般交易日並有警告；`session: null` 不拋錯）（測試：host/tests/wallpapers/astrolabe-sessions.test.mjs::特殊交易時段：延後開盤、::特殊交易時段：整天順延、::特殊交易時段：順延並延後開盤、::特殊交易時段：其他時段不變、::特殊交易時段：設定錯誤）（需求：休市表的特殊交易時段）
- [x] 2.3 時鐘測試：延後開盤日 KR 09:30 灰、10:00 白；順延日 KR 09:30 灰、16:00 白、16:30 灰（測試：host/tests/exchange-clock.test.mjs::特殊交易時段：年初延後開盤、::特殊交易時段：修能日整天順延）（需求：時鐘依特殊交易時段判斷開收盤）
- [x] 2.4 全部前端相關測試與基準檔不變：`node --test "host/tests/wallpapers/*.test.mjs"`、`node --test host/tests/exchange-clock.test.mjs`、`node host/tests/compare/compare.mjs` 全過（infra）
