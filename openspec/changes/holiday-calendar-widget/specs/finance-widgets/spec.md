# Spec Delta

## MODIFIED Requirements

### Requirement: 小工具清單

宿主 SHALL 提供十個可各自開關的小工具：五個財經小工具（時鐘、總經日曆、台股固定事件、台股動態事件、行情條）、休市行事曆（`custom1`）與四個擴充插槽（`custom2`–`custom5`）。

#### Scenario: 關閉單一小工具

- **WHEN** 使用者在設定中關閉「行情條」
- **THEN** 行情條消失，其餘小工具不受影響

#### Scenario: 設定中的休市行事曆

- **WHEN** 使用者開啟設定視窗的小工具清單
- **THEN** `custom1` 顯示為「休市行事曆」，`custom2`–`custom5` 顯示為「擴充插槽 2」至「擴充插槽 5」

### Requirement: 擴充插槽小工具

每個擴充插槽小工具（`custom2`–`custom5`）SHALL 訂閱同名的資料通道。插槽尚未實作專屬顯示模組時，SHALL 在無資料時顯示「尚未設定」，有資料時顯示資料的更新時間與內容摘要；替換為專屬顯示模組後，SHALL 不需修改宿主核心、視窗管理或設定結構。

#### Scenario: 空白插槽顯示資料

- **WHEN** 使用者開啟 `custom2` 小工具並在資料目錄放入 `custom2.json`
- **THEN** `custom2` 小工具在 60 秒內顯示該檔的內容摘要

#### Scenario: 插槽無資料

- **WHEN** 使用者開啟 `custom3` 小工具但資料目錄沒有 `custom3.json`
- **THEN** `custom3` 小工具顯示「尚未設定」
