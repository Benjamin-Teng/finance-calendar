# Design

## Context

- 時段展開在 `host/ui/wallpapers/lib/astrolabe-sessions.mjs` 的 `expandMarket`：逐日查 `holidayOn`，`closed` 跳過整天、`half` 把非夜盤
  時段截到 `close`。時鐘（`host/ui/exchange-clock.mjs`）與星盤都經 `marketState` 取狀態，改一處兩邊同時生效。
- 休市表格式與檢查在 `host/ui/wallpapers/lib/config-holidays.mjs`（`holidayOn`、`validateThemeConfig`）與
  `config/wallpaper-config.schema.json`；語意說明在 `config/README.md`。宿主 Rust 只合併頂層鍵。
- KRX 首爾的時段表：NXT 盤前 08:00–08:50（pre）、正規盤 09:00–15:20（regular）、收盤集合競價 15:20–15:30（auction）、NXT 盤後 15:40–20:00
  （post）、KOSPI200 期貨夜盤 18:00–06:00（night）。NXT 是另一家交易所，不受 KRX 臨時變更約束。

## Goals / Non-Goals

**Goals：** 讓延後開盤與整天順延可以寫進休市表，並讓時鐘、星盤正確判斷。

**Non-Goals：**

- 本次不新增任何內建日期（官方公告未發布，見 proposal）。
- 不建模 KRX 自己的盤前盤後時間外市場（時段表本來就沒有）、期貨在特殊日的時段變化。
- 休市行事曆（change `holiday-calendar-widget`）不顯示特殊交易時段；它把新狀態當一般交易日。

## Decisions

### D1：欄位放在休市表的日期列，`session` 物件

`{ "date": "2027-01-04", "name": "年初開盤日（延後開盤）", "session": { "open": "10:00" }, "src": "..." }`；整天順延寫
`"session": { "shift": 60 }`。`session` 至少要有一個鍵；`open` 為 `HH:MM`、`shift` 為 1–180 的整數（分鐘，只往後順延）。`session` 與
`half` 不可並用（目前沒有這種日子，並用時語意不清）。

替代方案：在時段表（`markets[].segments`）加「某日覆寫」。不採用：特殊日跟休市日一樣是逐年公告的日期，放在同一張年度表，更新流程
（README「每年更新休市表」）不必多一處。

### D2：`holidayOn` 回傳 `status: 'special'`

明列且帶 `session` 的日期回 `{ status: 'special', name, session, src? }`。其他呼叫端（撕日曆、設定視窗提示、休市行事曆）只認 `closed`、
`half` 時，`special` 自然落到「不是休市日」那一邊。`session` 不合法（`validateThemeConfig` 會警告）時 `holidayOn` 仍回 `special`；
`expandMarket` 檢查整份 `session`（物件、至少一鍵、沒有其他鍵、`open` 為 HH:MM、`shift` 為 1–180 整數），任何一欄不合法就整份
忽略、當天照一般交易日並記警告（不逐欄套用，避免一半生效）。`session` 為 `null`、字串等非物件時同樣不拋錯。

### D3：套用順序與範圍

`expandMarket` 對 `special` 的那一天：只處理 `kind` 為 `regular` 或 `auction` 的時段——先把起訖各加 `shift` 分鐘，再以 `open` 裁切
（終點 ≤ `open` 的時段不畫，起點早於 `open` 的時段起點改為 `open`）。其餘時段原樣。`open` 晚於所有現貨時段時當天沒有開盤時刻，不拋錯。開盤（`isOpen`）、收盤（`isClose`）的判定沿用既有
規則，所以「接下來」自動移到新時刻。跨午夜時段的判定日期仍以起點日期為準（既有規則 g）。

### D4：測試以自造的 config 片段

內建表沒有特殊日，測試在內建設定的副本上加 SEL 的 `session` 日期，驗證星盤狀態、`upcomingEvents` 與時鐘 `exchangeRows` 的 `open`。
schema 另加合法與不合法樣本。

## Risks / Trade-offs

- [修能日其他時段（開盤集合競價、KRX 時間外市場）的官方細節未查到] → 只建模正規盤與收盤集合競價的順延；資料補進來時以官方公告為準。
- [使用者自己寫錯 `session`] → 讀取端警告、當天照一般交易日，不會讓整個市場消失。

## Migration Plan

無資料遷移；舊設定檔沒有 `session` 欄位，行為不變。
