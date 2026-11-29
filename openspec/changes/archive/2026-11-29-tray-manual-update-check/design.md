# Design

## Context

- 更新檢查由 `UpdaterCore`（`host/src/updater/engine.rs`）的單一背景執行緒 `fc-updater` 負責：`run` 先依 `FirstCheck` 睡啟動延遲
  （`AfterDelay`）或等網路（`AfterNetwork`，`backend.wait_network(max_wait, &self.stop)`），之後 `loop { run_cycle_guarded();
  wait_for_next_check() }`。`wait_for_next_check` 進入時把 `last_check` 設為現在，每 `CHECK_POLL_INTERVAL` 醒來比對牆上時鐘
  是否已滿 `CHECK_INTERVAL`（6 小時）。
- 睡眠一律經 `Timer::sleep(duration, &CancelToken)`（`updater/cancel.rs`），`CancelToken` 只有「停止」一種喚醒。
- `cycle()` 的結果分支：檢查失敗／沒有新版／遠端不高於目前 → `on_no_update`；同版本已持有 → 直接返回；下載失敗或驗簽失敗 →
  `on_no_update`；下載成功 → `on_update_downloaded`，其中一般規則先 `try_auto_install`（`--autostart` 後 10 分鐘內會自動裝），
  不裝才 `keep_and_notify`（同一版本只通知一次）。
- 系統匣選單由 `tray.rs` 的純函式 `build_menu_entries` 產生，`tray::refresh(app)` 重建；通知經 `tray::show_notification`
  （`NotificationText`，文字函式在 `updater/install.rs`，如 `ready_notification`）。更新器停用時 `UpdaterRuntime` 不會
  `manage`，`updater::available_update` 等接點以 `try_state` 判斷。
- 資料抓取的「立即更新資料」是同類先例：`fetch/scheduler.rs` 的 `StopSignal` 帶 `stopped` 與 `manual` 兩個旗標，同一把鎖＋
  `Condvar`，排程迴圈以 `take_manual` 取走要求，進行中送來的要求由這一輪吸收。

## Goals / Non-Goals

**Goals：** 使用者可從系統匣隨時觸發一輪更新檢查並得到明確結果；不新增第二條檢查路徑；不改變自動檢查與安裝規則。

**Non-Goals：**

- 設定視窗不加按鈕（版本號只在系統匣）。
- 不改通知機制（沿用系統匣氣球）、不加進度百分比。
- 過渡期（當機後啟動、UI 建立前）不提供手動檢查。

## Decisions

### D1：喚醒既有執行緒，不另開檢查路徑

`UpdaterCore` 加一個手動要求旗標，與停止共用同一個喚醒：鎖內設旗標、`notify_all`，等待條件含兩者。先例 `StopSignal` 的 `wait`
只回傳是否停止；這裡的睡眠要分得出「被停止」與「被手動喚醒」（停止優先），屬新設計。檢查迴圈的所有等待——啟動延遲、
等網路（`UpdateBackend::wait_network`，正式實作 `plugin_backend.rs` 的 `PluginBackend::wait_network` 以 `cancel.wait(interval)`
輪詢）、`wait_for_next_check` 的每次醒來間隔——遇到手動要求都提早返回並立刻跑一輪；`wait_network` 的簽章與實作要能被同一個
喚醒打斷。等網路期間被手動喚醒就不再等，直接檢查（失敗照手動失敗回報）。

旗標成立期間等待不會睡（條件已滿足），所以從被喚醒到一輪結束取走旗標之間 MUST NOT 有任何會再等待的路徑，否則會空轉；
`wait_for_next_check` 被手動喚醒時直接回「到期」，不再經 `check_due`。

替代方案：手動點擊另開一條執行緒直接呼叫 `backend.check()`。不採用：會與排程那一輪同時跑，重複下載、重複通知，還要另外處理
過渡期與安裝互斥。

### D2：手動要求的吸收與結果回報

- 旗標是「待回報」：點選時設為真；一輪開始時讀到為真，或一輪進行中才設為真，該輪結束時都要回報並清除旗標（「進行中送來的
  要求由這一輪吸收」）。實作上在一輪**結束時**以 swap 取走旗標決定要不要回報即可：一輪開始前設的、進行中設的都會在結束時被取走。
  一輪結束、取走旗標之後才設的要求，會喚醒下一次睡眠、再跑一輪。
- 回報種類（`ManualCheckReport`，純資料，方便測試）：`UpToDate { current }`、`Downloaded { version }`（新版剛下載並驗簽完成）、
  `AlreadyDownloaded { version }`、`Failed`。「遠端版本不高於目前」歸 `UpToDate`。
- `Downloaded`：照一般規則 `keep_and_notify` 已會跳新版通知並重建選單，不再另外跳手動通知（避免同一件事兩則通知）。若
  `keep_and_notify` 因「同一版本已通知過」而沒有通知（例如這一版先前下載後被丟掉、重新下載），手動回報 SHALL 補一則
  `AlreadyDownloaded` 形式的通知——規則是：手動要求的那一輪，使用者一定收到恰好一則通知。這是規格明訂的「同一版本只
  通知一次」例外，只適用於手動回報。
- `keep_and_notify` 改為回傳這次是否真的發出通知，輪末據此決定要不要補發。
- 回報方法每輪有手動要求時**一定呼叫**：先取走旗標，再依情況送通知（`Downloaded` 且 `keep_and_notify` 已通知時不送），最後一律
  `tray::refresh`——`notify_ready` 重建選單當下旗標還沒取走，選單仍是「檢查更新中…」，要靠這次 refresh 回到「檢查更新」。
- 鎖的規則：旗標的讀取、設定、取走都只在鎖內做完就放鎖；所有 `Effects` 呼叫（通知、`tray::refresh`）MUST 在鎖外。
  `tray::refresh` 從更新執行緒呼叫時會同步等主執行緒，而主執行緒的 `tray::refresh` 會讀同一個旗標，持鎖呼叫會死結。
- `cycle()` 改為回傳該輪結果（目前回傳 `()`，「同版本已持有」分支直接 return），供輪末產生 `ManualCheckReport`。
- 失敗：`backend.check` 錯誤、下載錯誤、驗簽錯誤、週期 panic（`run_cycle_guarded` 接到）都回 `Failed`。

### D3：手動那一輪不自動安裝

手動旗標在一輪開始時為真（或進行中被設為真）時，`on_update_downloaded` 的一般規則略過 `try_auto_install`、直接
`keep_and_notify`。判定點取「下載完成、要決定是否自動安裝的當下」旗標是否為真（讀、不取走）。過渡期 `Waiting` 分支不受影響
（過渡期不提供手動檢查，D5）。已在 `BuildingUi` 期間記下的延後自動安裝（`deferred_auto`）不受手動旗標影響：手動檢查只在
`UiReady` 接受，延後項在轉到 `UiReady` 時就已交給背景重新評估。

### D4：選單狀態

- 選單項狀態由 `updater` 提供給 `tray`：`Hidden`（更新器停用，`UpdaterRuntime` 不存在，或更新任務執行緒沒有啟動成功——
  沒有人會取走旗標）、`Unavailable`（停用的「檢查更新」，phase 不是 `UiReady` 或安裝進行中，見 D5）、`Idle`（可點，
  「檢查更新」）、`Checking`（停用，「檢查更新中…」）。`Checking` 的範圍＝使用者點選起到該次回報送出為止；自動檢查進行中但沒有手動要求時是
  `Idle`。
- `build_menu_entries` 多一個參數，在「版本 X.Y.Z」之後、版本號後的分隔線之前插入該項；`Hidden` 時不插入，選單與現在相同。
- 選單建立時（`tray::register` 在 setup 最前面）`UpdaterRuntime` 還沒 `manage`、之後 phase 還在建 UI，所以 phase 轉到 `UiReady`
  時（`finish_build_ui`，含過渡期與一般啟動兩條路）SHALL 呼叫一次 `Effects::refresh_menu`，否則「檢查更新」會停在不出現或停用，
  直到別的事件剛好重建選單。
- `Hidden` 的「更新任務沒啟動」由 `UpdaterCore` 的「更新任務已啟動」旗標表示：`updater::start` 在 `core.spawn` 成功後設定；
  `plan_first_check` 回 `None` 或 spawn 失敗時維持未啟動。
- `finish_build_ui` 只在 phase 確實轉到 `UiReady` 時呼叫 `refresh_menu`。
- 點選時：`Idle` 才設旗標並 `tray::refresh`；回報送出後再 `tray::refresh`。點選的處理只設旗標與喚醒，立即返回（系統匣事件在
  主執行緒，不可等待）。

### D5：何時可以手動檢查

只在 `Phase::UiReady` 接受點選；其他 phase（過渡期 `Waiting`／`BuildingUi`、`Installing`、`Quit`）忽略點選並記 info。
過渡期本來就會先檢查更新，`Installing`／`Quit` 時行程即將結束。安裝進行中（`installing` 為真）同樣忽略。

### D6：週期重新計算

不需額外處理：手動那一輪跑完後迴圈重新進入 `wait_for_next_check`，`last_check` 取當下時間，6 小時從這一輪起算。測試要鎖住
這個行為（手動喚醒後下一次自動檢查不是在原本的時點）。

## Risks / Trade-offs

- [使用者連點] → `Checking` 期間項目停用；即使事件在重建選單前送到，旗標是冪等的，只會跑一輪、回報一次。
- [手動檢查失敗會打擾使用者] → 只有使用者主動按下時才通知，自動檢查維持只寫記錄。
- [`--autostart` 10 分鐘內使用者手動檢查，那一輪不自動裝] → 規格明訂手動優先；使用者剛按下就自己決定何時裝。10 分鐘窗內之後的
  自動檢查照舊規則，但同一版本已持有時不重新下載、也就不會再觸發自動安裝。

## Migration Plan

無資料或設定遷移。
