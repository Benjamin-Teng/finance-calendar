# Spec Delta

## MODIFIED Requirements

### Requirement: 輸出檔契約

每輪抓取 SHALL 寫出 `<data_dir>/tw_events.json`：UTF-8、無 BOM、合法 JSON。頂層鍵、子結構的鍵名、型別與語意 MUST
與 `update_tw_events.py` 相同，包括 `updated`、`fetched`、`window`、`counts`、`errors`、`wallpaper_errors`、`sources`、
`macro_meta`、`macro`、`events`、`punish`、`quotes`、`top100`、`top100_date`、`holidays`、`twii_intraday`、`twii_daily`、
`margin`，以及各鍵「何時省略」的條件；`revenue` 為宿主獨有。`updated` 與 `fetched` MUST 是**本機系統時區**的 `YYYY-MM-DD HH:MM`。寫檔
MUST 先寫暫存檔再以改名取代，讀取端不得讀到半份內容。宿主 MUST NOT 寫出 `tw_events.js`，也 MUST NOT 寫入 Lively
的資料夾。

#### Scenario: 寫檔期間輪詢

- **WHEN** 宿主的資料輪詢恰好在寫檔期間讀取 `tw_events.json`
- **THEN** 讀到的是完整的舊檔或完整的新檔，不會是解析失敗的半份

#### Scenario: 人在其他時區

- **WHEN** 系統時區是 UTC+9，抓取發生在台北時間 15:02
- **THEN** `updated` 是 `…16:02`，事件窗口、休市判定與時點仍以台北日期計算

#### Scenario: 從未抓到月營收

- **WHEN** 沒有上一份輸出，且月營收來源失敗
- **THEN** 輸出不含 `revenue` 鍵，其餘鍵照常寫出

### Requirement: 與 Python 版行為等價

在相同的來源回應、相同的上一份輸出與相同的「現在時間」下，宿主產出的 `tw_events.json` SHALL 與 `update_tw_events.py`
的產出在 JSON 語意上相等（不計鍵序、縮排、換行與浮點數寫法），僅「刻意改良」所列差異與宿主獨有的 `revenue`（含其錯誤訊息與對 `fetched` 的影響）除外。比對前，`errors` 與
`wallpaper_errors` 中每筆訊息 MUST 正規化為「訊息前綴」（例外說明 `{e}` 的部分去掉）；前綴、筆數與順序必須相同。
這 MUST 以錄製的真實回應樣本，加上涵蓋各來源邊界情況的樣本，讓兩邊各跑一次並比對的自動化測試驗證。

#### Scenario: 錄製樣本對照

- **WHEN** 以同一組錄製回應、同一份上一份輸出與同一個凍結時間，分別執行 Python 版與宿主的抓取邏輯
- **THEN** 兩份輸出在正規化錯誤訊息後解析成 JSON 相等

#### Scenario: 昨收取自收盤序列

- **WHEN** 行情回應的 `chartPreviousClose` 是數個交易日前的收盤，收盤序列中有前一交易日的收盤
- **THEN** 漲跌幅以前一交易日收盤計算，與 Python 版相同

### Requirement: 來源失敗時沿用舊資料

任一來源失敗時，宿主 SHALL 沿用上一份輸出中對應的資料，粒度與 Python 版相同，宿主獨有的月營收則整鍵沿用：總經整鍵；台股事件依類型分三組（除權息、
股東會、法說會與財報）；處置股依市場；行情逐檔；SOFR、休市日曆、盤中走勢、日 K、券資比各自獨立。失敗訊息 MUST 記入
`errors`；盤中走勢、日 K、券資比的失敗 MUST 記入 `wallpaper_errors`，不得記入 `errors`。

#### Scenario: 上櫃處置股來源失敗

- **WHEN** 上市處置股抓取成功、上櫃處置股來源回 HTTP 500
- **THEN** 輸出的上市處置股為新資料、上櫃處置股為上一份輸出中的上櫃部分，`errors` 多一筆上櫃失敗訊息

#### Scenario: 全部來源失敗

- **WHEN** 一輪抓取中所有來源都失敗
- **THEN** 宿主仍寫出檔案，內容是沿用的舊資料，`updated` 為本輪時間、`fetched` 維持舊值

### Requirement: fetched 只在抓到新資料時刷新

`fetched` SHALL 只在本輪至少一個「計入新鮮度」的來源真正抓到新資料時改為本輪時間。計入的來源除宿主獨有的月營收外與 Python 版相同：總經、
除權息、股東會、非快取命中的市值前百大、法說會（含備援）、SOFR、休市日曆。處置股、Yahoo 行情、盤中走勢、日 K、
券資比，以及當日已算過、直接沿用的市值前百大 MUST NOT 使 `fetched` 刷新。

#### Scenario: 只有行情抓得到

- **WHEN** 一輪中只有 Yahoo 行情成功，其餘全部失敗
- **THEN** `fetched` 維持舊值，小工具照常顯示「已 N 天未更新」

#### Scenario: 只有月營收抓得到

- **WHEN** 一輪中只有月營收來源成功，其餘全部失敗
- **THEN** `fetched` 改為本輪時間
