# Proposal

## Why

使用者在「台股動態事件」找不到台積電 11 月營收：小工具只收財報、法說會、股東會、處置股與（選用的）除權息，月營收只在
「台股固定事件」顯示公布截止日。同時，事件類型越來越多，使用者需要自己決定要看哪些。

## What Changes

- 抓取新增來源：公開資訊觀測站的上市公司月營收彙總頁，只收上市市值前百大，輸出到 `tw_events.json` 的新頂層鍵 `revenue`。
- 「台股動態事件」新增一節「月營收」，標籤為紫色「月營收」，列出公布日、當月營收、年增率與月增率；新抓到的排前面、保留 7 天。
- 設定視窗「內容」的單一「顯示除權息」改為逐項勾選：財報、法說會、股東會、除權息、月營收、處置股。預設除了除權息以外全部勾選。
- 既有設定檔的「顯示除權息」在載入時遷移到新設定；設定欄位 `show_dividend` 移除。

## Capabilities

### New Capabilities

- `monthly-revenue`: 上市市值前百大月營收的抓取、首次抓到日的判定與保留，以及在台股動態事件中的顯示。

### Modified Capabilities

- `finance-widgets`: 財經小工具顯示規則——台股動態事件的內容改由使用者勾選的事件類型決定。
- `widget-host-lifecycle`: 設定持久化——「顯示除權息」換成「台股動態事件類型」，並沿用舊設定值。
- `market-data-fetch`: 輸出檔契約、與 Python 版行為等價、來源失敗沿用、`fetched` 刷新條件納入新鍵 `revenue`（Rust 版獨有）。

## Impact

- 宿主：`host/src/fetch/`（新來源與組裝）、`host/src/settings.rs`、`host/src/desktop/`（Big5 解碼）。
- 前端：`host/ui/widgets/dynamic.js`、`host/ui/widget.css`、`host/ui/settings.html`、`host/ui/bridge.js`。
- 測試與工具：`host/tests/`、`host/tools/verify-5.2.ps1`、`verify-5.4.ps1`。
- 文件：`README.md`、`AGENTS.md`。
- 不新增相依套件；每輪抓取多兩次請求（合計約 530 KB）。
