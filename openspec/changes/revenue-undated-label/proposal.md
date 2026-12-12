# Proposal

## Why

月營收來源沒有各公司的公布日，程式只能記錄首次抓到的日期。剛安裝或剛升級時整排日期都是「—」，看起來像資料抓取失敗。

## What Changes

- 沒有首次抓到日的公司不再顯示「—」。
- 月營收標題說明日期狀況：顯示中的公司都沒有日期時寫「公布日不明」，只有一部分沒有時寫「部分公布日不明」。

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

- `monthly-revenue`: 沒有首次抓到日時的顯示方式。

## Impact

`host/ui/widgets/dynamic.js`、`host/ui/widget.css`、相關測試與基準檔、`README.md`。資料格式與抓取不變。
