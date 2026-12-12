# Proposal

## Why

使用者驗收事件類型勾選後提出：除了決定看哪些類型，還要能自己決定先後。目前小工具的節序寫死，重視月營收的人每次都得捲到最下面。

## What Changes

- 設定視窗「內容」的六個事件類型改為直向清單，可用拖曳把手或鍵盤上下移動，放開後立即套用並記住。
- 台股動態事件依這個順序顯示：相鄰的日期類事件（財報、法說會、股東會、除權息）合併成一節並依日期混排；被處置股或月營收隔開時拆成多節。
- 預設順序為財報、法說會、股東會、除權息、處置股、月營收，節序與現行相同。

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

- `finance-widgets`: 財經小工具顯示規則——台股動態事件的節序由使用者決定；新增設定視窗的排序操作。
- `widget-host-lifecycle`: 設定持久化——保存事件類型的順序。
- `monthly-revenue`: 台股動態事件顯示月營收——月營收節的位置改由使用者的順序決定。

## Impact

- `host/src/settings.rs`、`host/ui/settings.html`、`host/ui/widgets/dynamic.js`、`host/ui/bridge.js`、`host/ui/fixtures/settings.json` 與對應測試。
- `README.md`、`AGENTS.md`。不新增相依套件，抓取與 `tw_events.json` 不變。
