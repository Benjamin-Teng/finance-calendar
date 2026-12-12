# Design

## Context

`mergeConfig` 對陣列整份取代，所以使用者檔裡某年度的 `days` 與 `through` 會整份蓋掉內建資料。桌布頁面與設定視窗都經
`mergeThemeConfig` 合併，宿主 Rust 只做頂層鍵合併。

## Goals / Non-Goals

**Goals:** 已安裝的使用者升級就拿到新版休市表；使用者自己加的日期不會消失。

**Non-Goals:** 改寫使用者檔案；休市表以外的設定（時段表、詞庫、門檻）的合併方式；線上同步休市表（kata `3edn`）。

## Decisions

### D1 以出處分辨「寫出時的舊副本」與「使用者自己加的」

內建的每一筆日期都有 `src`，且指到內建的 `holidaySources`；使用者自己加的可以省略 `src`。內建已有該市場該年度時，在
`mergeThemeConfig` 內對 `mergeConfig` 的結果重組該年度：

- 內建的日期全部採用。
- 使用者的日期符合任一條就保留：沒有 `src`、`src` 不在內建的 `holidaySources`、日期晚於內建的 `through`。
- 同一天兩邊都有時，保留的使用者日期優先。
- `through` 取兩者較晚的；`verified` 以內建為準，使用者的 `through` 較晚時沿用使用者的值。
- `days` 依日期排序。

內建沒有的年度照用使用者的整份內容。使用者年度的 `days` 不是陣列時沿用 `mergeConfig` 的處理（改用內建並記警告）；`days` 裡不是物件、
或日期不是字串的元素原樣保留，交給 `validateThemeConfig` 記警告。

替代方案「比較 `through`，較晚的整份採用」擋不住涵蓋範圍相同、但內建補了特殊交易時段的更新（kata `dsqn` 即將發生）。

### D2 使用者要更動內建日期時

在設定檔該筆拿掉 `src` 就會以使用者的內容為準。移除內建的休市日不支援：舊副本缺少的日期與使用者刻意刪除的無法分辨。
歷來各版內建資料只有新增、沒有移除或更正。

## Risks / Trade-offs

- [使用者曾直接修改內建日期但保留 `src`] → 改回內建內容；README 寫明拿掉 `src` 的做法。
