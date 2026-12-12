# Proposal

## Why

宿主首次啟動會把整份內建設定寫成使用者的 `wallpaper-config.json`，升級後這份舊休市表仍整份優先於新版內建資料。結果新版已有的
日期不生效，設定視窗還要求使用者更新已經內建的年度（2026-12-12 使用者回報：香港 2027 只到 10-08）。

## What Changes

- 合併休市表時，內建資料已涵蓋的期間以內建為準，使用者自己加的日期保留。
- 舊設定檔不需要修改或刪除，升級後直接生效；不改寫使用者的檔案。

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

- `wallpaper-themes`: 新增休市表新舊資料的合併規則。

## Impact

- `host/ui/wallpapers/lib/config-holidays.mjs`（`mergeThemeConfig`）、`host/ui/wallpapers/config/README.md` 與 `host/tests/` 對應測試。
- 動態桌布各主題與設定視窗的年底提醒。時鐘與休市行事曆只讀內建資料，不受影響。
