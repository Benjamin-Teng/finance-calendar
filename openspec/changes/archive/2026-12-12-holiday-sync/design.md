# Design

## Context

休市表的唯一來源是 `host/ui/wallpapers/config/wallpaper-config.default.json` 的 `holidays` 與 `holidaySources`。時鐘與休市行事曆以
`loadDefaultConfig()` 讀它；桌布頁面與設定視窗再以 `mergeThemeConfig` 合併使用者檔；星盤在 `astrolabe-draw.mjs` 自己讀同一份檔。
六家交易所中，倫敦與紐約的官方頁面要以瀏覽器渲染，逐家解析在使用者端不可靠。

## Goals / Non-Goals

**Goals:** 維護者推一次資料，所有已安裝的程式在一個月內自動取得；下載到壞資料時維持原本的休市表。

**Non-Goals:** 在使用者端解析交易所網站；自動偵測交易所公告（維護者流程）；同步交易時段、詞庫等其他設定。

## Decisions

### D1 發布檔

`docs/holidays.json` 由 GitHub Pages 發布在 `https://benjamin-teng.github.io/finance-calendar/holidays.json`，內容為
`{ "schema": 1, "revision": <正整數>, "holidays": …, "holidaySources": … }`。由 `host/tools/publish-holidays.mjs` 從預設設定檔產生：內容有變才把
`revision` 加 1。同一份檔以 `include_str!` 編進執行檔，提供內建的 `revision`。測試核對它與預設設定檔的兩個鍵相同，忘記產生就會失敗。

增加選填欄位維持 `schema` 1；會讓舊程式誤讀的改變才加 1。程式遇到較大的 `schema` 時不採用，並提示更新程式。

不另加簽章：傳輸用 HTTPS 嚴格驗證，內容只影響日期標示，且經 D2 驗證。

### D2 驗證與採用

下載內容上限 1 MiB，通過下列檢查才採用，任何一項不符就整份拒絕：`schema`、`revision`；六個市場都在；年度鍵為四位數；`through` 與日期為真實日期且屬於該年度；
`verified` 有填時為布林；同年度日期不重複；名稱非空；半日市有合法 `close`；特殊時段格式合法且不與半日市並用；`src` 在 `holidaySources` 內。不認得的欄位忽略。
另外，下載的表不得比目前採用的表少掉今年（含）以後的年度。

目前採用的表＝通過驗證的同步檔與內建表中 `revision` 較大者，相同時用內建。升級後內建較新時，舊同步檔自然失效。

同步檔存 `%LOCALAPPDATA%\tw.fintools.fc-host\holidays.json`，狀態存同層 `holiday-sync-state.json`（上次成功檢查時間、上次嘗試時間與結果）。都以原子寫檔；
讀不到或損壞時當成沒有。同步檔每次載入都重新驗證。

### D3 頁面取得休市表

指令 `get_holiday_table` 回傳 `{ revision, table }`；`table` 在採用同步檔時為 `{ holidays, holidaySources }`，採用內建時為 `null`。資料是公開的日期，不限制呼叫端。
`loadDefaultConfig()` 讀內建檔後以 `table` 取代這兩個鍵；沒有宿主或指令失敗時用內建。星盤改用同一個函式。因此 `mergeThemeConfig` 的「內建」即目前採用的表，
使用者自行加入的日期照既有規則保留。

### D4 同步執行緒

獨立執行緒 `fc-holiday-sync`，約每 60 秒醒來做純判斷。不併入資料抓取的排程執行緒：一輪抓取可能等網路數分鐘，按鈕會跟著卡住；
它只寫自己的兩個檔案，不影響資料檔的唯一寫入者規則。

- **自動檢查**：上次成功檢查的台北年月不是本月就到期。啟動或到期後延遲 30–120 秒隨機開始；自動或手動檢查失敗後隔 6 小時自動再試，當月先前成功過也一樣。
- **手動**：`request_holiday_sync` 只收設定視窗，立即開始，不受上述間隔限制；進行中時由該次滿足。
- **閘門**：沿用 `decide_gate`。`data_fetch` 為 `off` 或隔離環境時自動與手動都不連網。
- **網路**：沿用 `fetch::http::ReqwestFetch`（含自動代理）。
- **生命週期**：啟動前先取 `StartGate` 許可並持有到登記完成；系統匣結束、因更新結束與事件迴圈結束時要求停止，不等待進行中的請求。停止之後不寫檔、不發事件。

### D5 狀態與事件

`holiday-sync` 事件與 `get_holiday_sync`（設定視窗用）的內容相同：`{ running, enabled, revision, last_success, outcome }`。`outcome` 為 `null`、
`{ kind: "updated", markets: […] }`、`{ kind: "up_to_date" }`、`{ kind: "failed", reason: "network" | "invalid" | "needs_update" | "save" }`。`save` 是資料有效但同步檔寫不進去，
這時不採用新表、記憶體也不換，避免重新啟動後無聲退回舊表。`markets` 是內容有改變的市場 id。
事件不含個人資料，採廣播，並加進 `BARE_PROBE_EVENTS`。

採用新表的順序：寫同步檔 → 更新記憶體 → 發事件 → 喚醒桌布協調迴圈重畫。時鐘與休市行事曆在 `revision` 改變時重新載入；頁面先監聽再載入。

### D6 設定視窗

「資料來源」區加一列休市表狀態與「同步休市表」按鈕。文字：進行中「同步中…」；成功「已更新：香港、日本」或「已是最新」，附上次檢查日期；失敗依原因顯示
「無法連線，稍後會自動再試」「下載的資料有誤，沿用目前的休市表」「需要先更新程式」「無法存檔，稍後會自動再試」。未啟用時按鈕停用，原因沿用抓取狀態的說明。

年底提醒保留市場與涵蓋範圍，改為引導按「同步休市表」，並說明同步後仍提示代表交易所尚未公布。同步更新後提醒立即重算。

## Risks / Trade-offs

- [維護者沒更新發布檔] → 按鈕回「已是最新」而提醒仍在；提醒文字說明原因，維護步驟寫進 `config/README.md`。
- [Pages 快取約 10 分鐘] → 每月檢查不受影響。
- [網址寫死在已安裝的程式] → 發布檔路徑視為對外協定，不搬移。
