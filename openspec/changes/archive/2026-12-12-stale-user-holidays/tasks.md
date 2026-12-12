# Tasks

> 執行路徑：SDD｜觸發條件：②

## 1. 休市表合併規則

- [x] 1.1 `mergeThemeConfig` 依 design D1 重組休市表（需求：休市表新舊資料合併）（測試：host/tests/wallpapers/merge-holidays.test.mjs::涵蓋範圍相同但內建有更新、使用者自己加的休市日、內建沒有的年度）
- [x] 1.2 以真正的 v0.3.9 舊設定檔休市表驗證桌布合併結果與設定視窗提醒（需求：休市表新舊資料合併）（測試：host/tests/settings-wallpaper.test.mjs::升級前寫出的舊設定檔）
- [x] 1.3 `host/ui/wallpapers/config/README.md` 更新合併行為、自行加日期與更動內建日期的做法；同步程式註解（infra）
- [x] 1.4 全部前端測試、compare 與 `cargo test` 通過（infra）
