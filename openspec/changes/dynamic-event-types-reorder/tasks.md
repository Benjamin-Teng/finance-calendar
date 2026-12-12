# Tasks

> 執行路徑：SDD｜觸發條件：②③

## 1. 順序設定與小工具分節

- [x] 1.1 `settings.rs` 新增 `dynamic_order`：預設、正規化、讀檔防護，`update_settings` 整組取代後也正規化（design D1）；同步 `host/ui/fixtures/settings.json` 與 `host/ui/bridge.js` 的預設設定（需求：設定持久化）（測試：host/src/settings.rs::dynamic_order_defaults_when_missing、incomplete_dynamic_order_is_normalized、wrong_typed_dynamic_order_falls_back_without_backup、patching_dynamic_order_replaces_it_and_keeps_types）
- [x] 1.2 `dynamic.js` 依順序分節（design D2）；除 `dynamic-dividend` 外既有基準檔不變，該檔重產後差異只有除權息的先後（需求：財經小工具顯示規則、台股動態事件顯示月營收）（測試：host/tests/dynamic-order.test.mjs::預設順序、相鄰的日期類合併、未勾選的類型不隔開兩側、同一天依排序）
- [x] 1.3 compare 新增自訂順序情境 `dynamic-order` 與基準檔，`compare.mjs` 全過（需求：財經小工具顯示規則）（測試：host/tests/compare/golden/dynamic-order.txt）

## 2. 設定視窗排序

- [x] 2.1 直向清單與拖曳把手，滑鼠與觸控拖曳、Esc 取消、放開才送出（design D3）（需求：排列事件類型）（測試：host/tests/settings-dynamic-order.test.mjs::拖曳後送出整組順序、取消拖曳還原、拖曳中收到設定更新不跳動）
- [x] 2.2 鍵盤移動、焦點保留與播報；未回覆計數與失敗還原；勾選狀態不受影響（需求：排列事件類型）（測試：host/tests/settings-dynamic-order.test.mjs::方向鍵移動一列、存檔失敗回到已保存的順序、連續移動時較早的回覆不覆蓋較新的順序）
- [x] 2.3 以 chrome-headless-shell 開真實設定頁，送出真實滑鼠事件完成一次拖曳與一次鍵盤移動，並在設定視窗寬度截圖確認排版（需求：排列事件類型）（測試：host/tests/compare/verify-settings-dynamic-order.mjs）
- [x] 2.4 `README.md`、`AGENTS.md`、`host/tests/compare/README.md` 補排序說明，`markdownlint-cli2` 0 error（infra）

## 3. 整合驗證

- [x] 3.1 fmt、三組 clippy、三組 test、全部前端測試與 compare 通過，輸出附在回報（infra）
