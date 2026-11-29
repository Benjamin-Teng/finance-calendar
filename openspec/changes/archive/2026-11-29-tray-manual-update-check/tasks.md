# Tasks

> 執行路徑：SDD｜觸發條件：②③

## 1. 更新器核心：手動要求、喚醒與結果回報

- [x] 1.1 `host/src/updater/cancel.rs`：可取消睡眠支援第二種喚醒（手動要求），同一把鎖內設旗標並 `notify_all`；睡眠回傳要分得出「被停止」與「被手動喚醒」，停止優先；旗標冪等；`host/src/updater/engine.rs` 的 `UpdateBackend::wait_network` 與 `host/src/updater/plugin_backend.rs` 的 `PluginBackend::wait_network` 改成能被同一個手動喚醒打斷（design D1）（需求：手動檢查更新）
- [x] 1.2 `host/src/updater/engine.rs`：`UpdaterCore` 提供 `request_manual_check()`（只在 `Phase::UiReady` 且沒有安裝進行中時接受，否則記 info 並回拒絕）與 `manual_check_state()`（`Unavailable`／`Idle`／`Checking`）；`run` 的啟動延遲、等網路與 `wait_for_next_check` 遇到手動要求都提早結束並立刻跑一輪；等網路被手動喚醒時不記「等網路逾時」那則 warn；phase 轉到 `UiReady` 時呼叫一次 `Effects::refresh_menu`（design D1、D4、D5）（需求：手動檢查更新）
- [x] 1.3 `engine.rs`：一輪結束時取走手動旗標，依結果產生 `ManualCheckReport`（`UpToDate { current }`、`Downloaded { version }`、`AlreadyDownloaded { version }`、`Failed`），經 `Effects` 新增的回報方法送出；手動那一輪使用者恰好收到一則通知（`Downloaded` 且 `keep_and_notify` 已通知時不再補發）；panic 被接住時回 `Failed`；`cycle()` 改為回傳該輪結果；`keep_and_notify` 改為回傳是否真的發出通知，`Downloaded` 時只有它沒發出通知才補發；有手動要求的一輪一定呼叫回報方法（取走旗標→視情況送通知→一律重建選單），旗標鎖內不呼叫任何 `Effects`（design D2）（需求：手動檢查的結果通知）
- [x] 1.4 `engine.rs`：手動旗標為真的那一輪，`on_update_downloaded` 一般規則略過 `try_auto_install`、直接 `keep_and_notify`（design D3）（需求：手動檢查不自動安裝）
- [x] 1.5 測試（假 backend／假計時器，不碰網路、不真的睡；假計時器要能模擬「被手動喚醒」，不只是立即返回）：轉到 `UiReady` 時有重建選單；既有依事件序列比對的測試依新增的 `refresh_menu` 事件調整；`Downloaded` 那一輪回報後選單回到 `Idle`；已是最新版回 `UpToDate` 並帶目前版本；找到新版只發一則新版通知、未自動安裝（含 `--autostart` 10 分鐘內）；新版已下載回 `AlreadyDownloaded` 且沒有再次下載；檢查失敗、下載失敗、驗簽失敗、panic 都回 `Failed`；首次延遲期間手動要求立即檢查；等網路期間手動要求立即檢查；一輪進行中設的要求由該輪吸收、只回報一次、不多跑一輪；手動後下一次自動檢查從手動那一輪起算 6 小時；非 `UiReady` 時拒絕；停止優先於手動；已通知過的版本被丟掉後重新下載時補一則通知；每次手動檢查結束後狀態回到 `Idle`；既有的自動檢查失敗不通知測試保持通過（測試：host/src/updater/engine.rs::manual_check_reports_up_to_date_with_current_version、::manual_check_finding_update_notifies_once_and_does_not_install、::manual_check_within_autostart_window_does_not_install、::manual_check_with_ready_update_reports_already_downloaded、::manual_check_repeated_on_notified_version_notifies_each_time、::manual_check_redownload_of_notified_version_still_notifies、::manual_check_failures_report_failed、::manual_check_panic_reports_failed、::manual_check_during_first_delay_checks_immediately、::manual_check_during_network_wait_checks_immediately、::manual_check_while_cycle_running_is_absorbed、::manual_check_returns_to_idle_after_report、::manual_check_restarts_check_interval、::manual_check_refused_outside_ui_ready、::stop_takes_priority_over_manual_check、::entering_ui_ready_refreshes_menu、::offline_check_only_logs_and_changes_nothing_visible、::download_failure_only_logs；host/src/updater/cancel.rs::manual_wake_is_distinct_from_stop）（需求：手動檢查更新、手動檢查的結果通知、手動檢查不自動安裝）

## 2. 系統匣與通知

- [x] 2.1 `host/src/updater/install.rs`（或同類放通知文字的位置）：手動檢查三種通知文字——已是最新版（含目前版本）、新版已下載可從選單安裝（含版本）、檢查失敗請稍後再試（design D2）（需求：手動檢查的結果通知）
- [x] 2.2 `host/src/updater.rs`：給 `tray.rs` 的薄接點——`manual_check_menu_state(app)`（`Hidden`／`Unavailable`／`Idle`／`Checking`；更新器停用或更新任務執行緒沒啟動成功時 `Hidden`；`UpdaterCore` 加「更新任務已啟動」旗標，由 `start` 在 spawn 成功後設定）與 `request_manual_check(app)`（立即返回）；`AppEffects` 實作回報方法：送通知後 `tray::refresh`（design D4）（需求：手動檢查更新）
- [x] 2.3 `host/src/tray.rs`：`build_menu_entries` 在「版本 X.Y.Z」之後插入「檢查更新」（`Idle` 可點）、停用的「檢查更新」（`Unavailable`）或「檢查更新中…」（`Checking` 停用），`Hidden` 不插入；點選事件呼叫 `updater::request_manual_check` 後 `refresh`（design D4）（需求：手動檢查更新）
- [x] 2.4 測試：選單四種狀態的項目順序、文字與可點狀態；`Hidden` 時選單與現行相同；通知文字含版本號（測試：host/src/tray.rs::manual_check_entry_follows_version、::manual_check_entry_hidden_when_updater_disabled、::manual_check_entry_disabled_while_checking、::manual_check_entry_disabled_when_unavailable；host/src/updater.rs::manual_check_menu_state_hidden_without_runtime；host/src/updater/engine.rs::manual_check_state_hidden_until_task_started；host/src/updater/install.rs::manual_check_notifications_name_versions）（需求：手動檢查更新、手動檢查的結果通知）

## 3. 文件與品質 gate

- [x] 3.1 `AGENTS.md`「自動更新」節與根目錄 `README.md`（更新說明處）補手動檢查；`npx markdownlint-cli2` 0 issue（infra）
- [x] 3.2 自動檢查失敗維持只寫記錄：確認既有測試 `host/src/updater/engine.rs::offline_check_only_logs_and_changes_nothing_visible`、`::download_failure_only_logs`，以及隔離環境停用的 `host/src/updater/gate.rs::isolated_environment_disables_the_updater_in_a_normal_build`、`::update_e2e_build_ignores_isolation` 在改動後仍通過（需求：自動檢查更新）
- [x] 3.3 品質 gate：`host/` 內 `cargo fmt --check`；`cargo clippy --all-targets`、`cargo test` 各跑預設、`--features self-test-ipc`、`--features update-e2e` 三組，全過（infra）
