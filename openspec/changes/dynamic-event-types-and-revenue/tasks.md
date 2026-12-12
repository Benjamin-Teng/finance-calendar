# Tasks

> 執行路徑：SDD｜觸發條件：①②③

## 1. 月營收抓取（Rust）

- [x] 1.1 `host/src/desktop/` 新增 cp950 解碼，測試涵蓋中文、ASCII、壞位元組與空輸入，`cargo test` 通過（需求：抓取前百大月營收）（測試：host/src/desktop/codepage.rs::decodes_cp950_and_replaces_bad_bytes）
- [x] 1.2 以 2026-12-12 的真實頁面裁出樣本（含台積電、年增率空白、營收 0、查無資料頁）放進 `host/tests/fixtures/revenue/`，README 註明來源與裁切方式，測試可讀取（infra）
- [x] 1.3 新增 `host/src/fetch/revenue.rs`：目標月份、網址、頁面驗證、逐列解析（design D2）；空值、負數、欄位不足、跨年都有測試（需求：抓取前百大月營收）（測試：host/src/fetch/revenue.rs::parses_recorded_page、keeps_only_ranked_or_already_listed_companies、merges_domestic_and_foreign_pages、january_targets_previous_december、blank_yoy_is_null、no_data_page_is_success_with_empty_items）
- [x] 1.4 首次抓到日與合併規則（design D3），每個 Scenario 各一個測試，另測同一天重跑結果不變（需求：首次抓到日）（測試：host/src/fetch/revenue.rs::new_company_after_yesterday_is_dated_today、first_install_is_undated、gap_of_days_is_undated、newly_ranked_company_is_undated、ranked_during_a_failed_round_is_undated、company_leaving_top100_keeps_seen）
- [x] 1.5 失敗沿用：連線失敗、標題不符、前百大為空、舊鍵形狀不符（design D4）（需求：月營收來源失敗時沿用）（測試：host/src/fetch/revenue.rs::connection_failure_keeps_previous、wrong_page_is_a_failure、foreign_page_failure_keeps_previous、empty_top100_keeps_previous、malformed_previous_is_ignored）
- [x] 1.6 接入 `output.rs` 與 `round.rs`：`revenue` 鍵、錯誤順序、`fetched`；`compare_scenario` 只排除此鍵與其錯誤前綴，兩個等價測試全綠且 `expected.json` 不變；更新寫死來源數的 `should_stop_is_asked_after_each_source_but_not_after_the_last` 與 `output.rs` 的 `sample()`、鍵序、省略鍵測試（需求：輸出檔契約、與 Python 版行為等價、來源失敗時沿用舊資料、fetched 只在抓到新資料時刷新）（測試：host/src/fetch/round.rs::only_revenue_success_refreshes_fetched、revenue_key_is_omitted_when_never_fetched、equivalence_every_python_scenario_matches_expected_json、revenue_failure_does_not_affect_other_sources）
- [x] 1.7 `AGENTS.md`「資料來源細節」補月營收來源、`seen` 規則與 Python 差異；`markdownlint-cli2` 0 error（infra）

## 2. 事件類型設定

- [x] 2.1 `settings.rs` 以 `dynamic_types` 取代 `show_dividend`，含預設值、錯型防護與舊值遷移（design D6）（需求：設定持久化）（測試：host/src/settings.rs::dynamic_types_defaults、legacy_show_dividend_migrates、wrong_typed_dynamic_type_falls_back_without_backup、patching_one_dynamic_type_keeps_others）
- [x] 2.2 設定視窗「內容」改為六個核取方塊，切換只送該項的 patch，失敗時還原；同步 `bridge.js` 與 `fixtures/settings.json`（需求：財經小工具顯示規則）（測試：host/tests/settings-dynamic-types.test.mjs::切換單一類型只送該欄位）
- [x] 2.3 `verify-5.2.ps1`、`verify-5.4.ps1` 改用新欄位與元素 id，PowerShell 語法檢查通過，`host/tools/*.ps1` 不再有 `show_dividend`（infra）

## 3. 台股動態事件顯示

- [x] 3.1 `dynamic.js` 依 `dynamic_types` 決定各節；全部取消時顯示提示；此步驟（月營收節加入前）既有基準檔輸出不變；`scenarios.mjs`、`dynamic-footer-age.test.mjs` 改用新欄位，repo 內除遷移程式、封存的 change 與歷史證據外不再有 `show_dividend`（需求：財經小工具顯示規則）（測試：host/tests/dynamic-types.test.mjs::取消勾選的類型不顯示、全部取消顯示提示；host/tests/compare 的 dynamic-dividend、dynamic-holiday-multi-skip）
- [x] 3.2 月營收節：過濾、排序、金額與增減率格式、紫色標籤、「新」標記與兩行版面（design D7），含第 7／8 天、17／18 日、空值、負值、0 與金額分界（需求：台股動態事件顯示月營收）（測試：host/tests/dynamic-revenue.test.mjs::今天抓到、滿七天、不標日期的公司、沒有可顯示的月營收）
- [x] 3.3 新增 compare 情境 `dynamic-revenue` 與基準檔，`node host/tests/compare/compare.mjs` 全過；五份既有 dynamic 基準檔以 `--update` 重產並確認差異只有月營收節的標題與提示兩行；333、467、470、500px（含「新」標記）量測不重疊、不裁切，`measure-list-collapse.mjs` 補月營收資料並重跑（需求：財經小工具顯示規則、台股動態事件顯示月營收）（測試：host/tests/compare/golden/dynamic-revenue.txt、host/tests/list-collapse.test.mjs）
- [x] 3.4 `README.md` 說明月營收範圍、首次抓到日與事件類型勾選；`markdownlint-cli2` 0 error（infra）

## 4. 整合驗證

- [x] 4.1 fmt、三組 clippy、三組 test、全部前端測試與 compare 通過，輸出附在回報；本 change 沿用未改的 Scenario 由既有測試涵蓋：`output.rs::write_atomic_replaces_target_even_while_a_reader_has_it_open`、`clock.rs::tpe_date_ignores_the_local_clock`、`quotes.rs::k_2_chart_previous_close_is_only_a_fallback_never_preferred`、`punish.rs::b_pun_7_failed_market_reuses_only_its_own_old_rows_and_logs_the_count`、`round.rs::only_yahoo_quotes_succeeding_does_not_refresh_fetched`、`settings.rs` 的字級與備份測試（infra）
- [x] 4.2 正式建置後以 `--fetch-once` 對實網連抓兩輪：第一輪的公司都不標日期、第二輪結果不變、台積電數值與來源相同（需求：抓取前百大月營收、首次抓到日）（測試：host/src/fetch/revenue.rs::parses_recorded_page）
