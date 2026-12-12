//! 休市表同步：發布檔的驗證與採用規則、本機檔案、背景同步執行緒與頁面指令。
//!
//! 維護者把核對過的休市表發布在網站上（`docs/holidays.json`，由 `host/tools/publish-holidays.mjs` 產生），
//! 同一份檔以 `include_str!` 編進執行檔當內建表。下載的內容要通過完整驗證、版次較新、且沒有少掉今年以後的
//! 年度才採用（[`check_download`]）；任何一項不符就整份拒絕，目前的表不變。
//!
//! 目前採用的表＝通過驗證的同步檔與內建表中版次較大者，相同時用內建（[`load_active`]）。所以程式升級後內建
//! 較新時，舊的同步檔自然失效。
//!
//! 檔案在 `%LOCALAPPDATA%\tw.fintools.fc-host\`：`holidays.json`（同步檔，格式同發布檔）與
//! `holiday-sync-state.json`（檢查紀錄）。都以 `settings::write_atomic` 原子寫入，讀不到或損壞時當成沒有。
//!
//! 日期、半日市與特殊時段的規則與前端 `host/ui/wallpapers/lib/config-holidays.mjs` 的 `validateThemeConfig`
//! 一致；改其中一邊要核對另一邊。
//!
//! # 同步執行緒
//!
//! `fc-holiday-sync` 約每 60 秒醒來一次（[`Syncer::tick`]）：這個台北月份還沒成功檢查過就自動檢查（[`is_due`]），
//! 設定視窗的手動要求則立即檢查。它與資料抓取的排程執行緒分開，因為一輪抓取可能等網路數分鐘，按鈕會跟著卡住；
//! 喚醒、停止與連網閘門沿用 `fetch::scheduler` 的 [`StopSignal`] 與 [`decide_gate`]。
//!
//! 狀態在 [`SyncStore`]，每次改變都廣播 `holiday-sync`（內容不含個人資料），採用新表後再喚醒桌布重畫。
//! 程式結束時以 [`request_stop_app`] 要求停止，不等進行中的下載；寫檔與停止要求互斥，停止之後不寫檔、不發事件。

use std::fmt;
use std::io;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration as StdDuration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager, Webview};
use time::{Duration, OffsetDateTime};

use crate::desktop::{self, LocalAppDataMismatch};
use crate::fetch::clock::TPE_OFFSET;
use crate::fetch::errors::FetchError;
use crate::fetch::http::{Fetch, Request, ReqwestFetch};
use crate::fetch::manual::{self, FetchNowOutcome, FetchNowReply};
use crate::fetch::outcome::panic_message;
use crate::fetch::sched::{pick_secs, Rng, SystemRng};
use crate::fetch::scheduler::{decide_gate, Gate, StopSignal};
use crate::fetch::status::require_settings_window;
use crate::settings::DataFetch;
use crate::wallpaper::CivilDate;
use crate::wallpaper_coordinator;
use crate::widgets::AppState;

/// 支援的發布檔格式版本，與 `host/tools/lib/holiday-publish.mjs` 的 `SCHEMA` 一致。
const SCHEMA: u64 = 1;

/// 發布檔大小上限。
pub const MAX_TABLE_BYTES: usize = 1024 * 1024;

/// 休市表必須包含的市場（`wallpaper-config.default.json` 的 `markets[].id`）。
const MARKETS: [&str; 6] = ["TYO", "SEL", "TPE", "HKG", "LON", "NYC"];

const BUILTIN_JSON: &str = include_str!("../../docs/holidays.json");

/// 一張通過驗證的休市表。
#[derive(Debug, Clone, PartialEq)]
pub struct HolidayTable {
    pub revision: u64,
    /// 市場 id → 年度 → `{ through, days }`，形狀同預設設定檔的 `holidays`。只含 [`MARKETS`] 列出的市場：
    /// 其他市場沒有驗證過，不交給頁面。
    pub holidays: Map<String, Value>,
    /// 同預設設定檔的 `holidaySources`。
    pub sources: Map<String, Value>,
}

/// 不採用一份休市表的原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TableError {
    /// 資料有誤；字串說明是哪一處，供記錄檔使用。
    Invalid(String),
    /// 格式版本比這個程式支援的新，需要先更新程式。
    NeedsUpdate,
}

impl fmt::Display for TableError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TableError::Invalid(why) => write!(f, "休市表有誤：{why}"),
            TableError::NeedsUpdate => write!(f, "休市表格式比這個程式新"),
        }
    }
}

fn invalid(why: impl Into<String>) -> TableError {
    TableError::Invalid(why.into())
}

/// 解析並驗證一份休市表；不認得的欄位忽略。
pub fn parse_table(bytes: &[u8]) -> Result<HolidayTable, TableError> {
    if bytes.len() > MAX_TABLE_BYTES {
        return Err(invalid("超過大小上限"));
    }
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let root: Value =
        serde_json::from_slice(bytes).map_err(|e| invalid(format!("不是合法的 JSON（{e}）")))?;
    // 格式版本最先判斷：較新的格式可能連其他欄位的意義都不同。
    match root["schema"].as_u64() {
        Some(SCHEMA) => {}
        Some(n) if n > SCHEMA => return Err(TableError::NeedsUpdate),
        _ => return Err(invalid("schema 不是支援的版本")),
    }
    let revision = root["revision"]
        .as_u64()
        .filter(|r| *r > 0)
        .ok_or_else(|| invalid("revision 應為正整數"))?;
    let sources = root["holidaySources"]
        .as_object()
        .ok_or_else(|| invalid("holidaySources 應為物件"))?;
    let mut holidays = Map::new();
    for market in MARKETS {
        let years = root["holidays"][market]
            .as_object()
            .ok_or_else(|| invalid(format!("缺少市場 {market}")))?;
        for (year, table) in years {
            validate_year(year, table, sources)
                .map_err(|why| invalid(format!("{market} 的年度 {year}：{why}")))?;
        }
        holidays.insert(market.to_owned(), Value::Object(years.clone()));
    }
    Ok(HolidayTable {
        revision,
        holidays,
        sources: sources.clone(),
    })
}

fn validate_year(year: &str, table: &Value, sources: &Map<String, Value>) -> Result<(), String> {
    if year.len() != 4 || !year.bytes().all(|b| b.is_ascii_digit()) {
        return Err("年度鍵應為四位數".into());
    }
    date_in_year(&table["through"], year).map_err(|why| format!("through {why}"))?;
    // 選填；前端以 `verified === false` 判斷待複核，其他型別會被誤當成已複核。
    if table.get("verified").is_some_and(|v| !v.is_boolean()) {
        return Err("verified 應為布林值".into());
    }
    let days = table["days"].as_array().ok_or("days 應為陣列")?;
    let mut seen = std::collections::HashSet::new();
    for (i, day) in days.iter().enumerate() {
        validate_day(day, year, sources)
            .and_then(|date| {
                if seen.insert(date) {
                    Ok(())
                } else {
                    Err("日期重複".into())
                }
            })
            .map_err(|why| format!("days[{i}] {why}"))?;
    }
    Ok(())
}

/// 驗證一筆休市日，回傳它的日期。
fn validate_day<'a>(
    day: &'a Value,
    year: &str,
    sources: &Map<String, Value>,
) -> Result<&'a str, String> {
    let day = day.as_object().ok_or("應為物件")?;
    let date = date_in_year(day.get("date").unwrap_or(&Value::Null), year)?;
    if !matches!(day.get("name"), Some(Value::String(name)) if !name.is_empty()) {
        return Err("name 應為非空字串".into());
    }
    match (day.get("half"), day.get("close")) {
        (Some(Value::Bool(true)), Some(close)) if is_time(close) => {}
        (Some(Value::Bool(true)), _) => return Err("半日市需要 HH:MM 的 close".into()),
        (None | Some(Value::Bool(false)), None) => {}
        (None | Some(Value::Bool(false)), Some(_)) => return Err("非半日市不應有 close".into()),
        (Some(_), _) => return Err("half 應為布林值".into()),
    }
    if let Some(session) = day.get("session") {
        if day.contains_key("half") {
            return Err("session 與 half 不可並用".into());
        }
        validate_session(session)?;
    }
    // 出處選填；有填就要解得開。
    if let Some(src) = day.get("src") {
        if !src.as_str().is_some_and(|id| sources.contains_key(id)) {
            return Err("src 不在 holidaySources 內".into());
        }
    }
    Ok(date)
}

/// 特殊交易時段：`open`（HH:MM）與 `shift`（1–180 的整數分鐘）至少一個，沒有其他鍵。
fn validate_session(session: &Value) -> Result<(), String> {
    let session = session
        .as_object()
        .filter(|s| !s.is_empty())
        .ok_or("session 應為含 open 或 shift 的物件")?;
    for (key, value) in session {
        let ok = match key.as_str() {
            "open" => is_time(value),
            // JSON 的 5 與 5.0 都算整數，同前端的 Number.isInteger。
            "shift" => value
                .as_f64()
                .is_some_and(|v| v.fract() == 0.0 && (1.0..=180.0).contains(&v)),
            _ => return Err("session 只能有 open 與 shift".into()),
        };
        if !ok {
            return Err(format!("session.{key} 格式不合法"));
        }
    }
    Ok(())
}

/// 真實存在、且屬於 `year` 年的 `YYYY-MM-DD`。
fn date_in_year<'a>(value: &'a Value, year: &str) -> Result<&'a str, String> {
    let date = value
        .as_str()
        .filter(|s| CivilDate::parse_iso(s).is_some())
        .ok_or("日期不是真實存在的 YYYY-MM-DD")?;
    if date.starts_with(year) {
        Ok(date)
    } else {
        Err("日期不屬於該年度".into())
    }
}

/// 24 小時制的 `HH:MM`。
fn is_time(value: &Value) -> bool {
    let Some(&[h1, h2, b':', m1, m2]) = value.as_str().map(str::as_bytes) else {
        return false;
    };
    [h1, h2, m1, m2].iter().all(u8::is_ascii_digit) && (h1, h2) <= (b'2', b'3') && m1 <= b'5'
}

/// 下載內容與目前採用的表比較的結果。
#[derive(Debug, Clone, PartialEq)]
pub enum Download {
    /// 有效且較新，應該採用。
    Newer(HolidayTable),
    /// 有效，但版次沒有比目前的大。
    UpToDate,
}

/// 判斷下載內容能不能取代 `current`。`this_year` 是今年的西元年，由呼叫端傳入。
pub fn check_download(
    bytes: &[u8],
    current: &HolidayTable,
    this_year: i32,
) -> Result<Download, TableError> {
    let table = parse_table(bytes)?;
    if table.revision <= current.revision {
        return Ok(Download::UpToDate);
    }
    match missing_year(&table, current, this_year) {
        Some(what) => Err(invalid(format!("少了目前已有的 {what}"))),
        None => Ok(Download::Newer(table)),
    }
}

/// `current` 有、`table` 沒有的第一個今年（含）以後的年度；過去的年度可以移除。
fn missing_year(table: &HolidayTable, current: &HolidayTable, this_year: i32) -> Option<String> {
    for market in MARKETS {
        let years = current.holidays[market].as_object();
        for year in years.into_iter().flat_map(Map::keys) {
            if year.parse::<i32>().is_ok_and(|y| y >= this_year)
                && table.holidays[market].get(year).is_none()
            {
                return Some(format!("{market} {year} 年"));
            }
        }
    }
    None
}

/// 兩張表中休市日內容不同的市場 id，依 [`MARKETS`] 的順序。只有出處說明不同時為空。
pub fn changed_markets(old: &HolidayTable, new: &HolidayTable) -> Vec<String> {
    MARKETS
        .into_iter()
        .filter(|m| old.holidays.get(*m) != new.holidays.get(*m))
        .map(str::to_owned)
        .collect()
}

/// 內建的休市表。
pub fn builtin_table() -> HolidayTable {
    parse_table(BUILTIN_JSON.as_bytes()).expect("內建休市表由單元測試保證有效")
}

/// 目前採用的休市表。
#[derive(Debug, Clone, PartialEq)]
pub struct ActiveTable {
    pub table: HolidayTable,
    /// 來自同步檔；`false`＝內建。
    pub synced: bool,
}

/// 同步檔的版次大於內建才用同步檔。
fn choose_active(builtin: HolidayTable, synced: Option<HolidayTable>) -> ActiveTable {
    match synced {
        Some(table) if table.revision > builtin.revision => ActiveTable {
            table,
            synced: true,
        },
        _ => ActiveTable {
            table: builtin,
            synced: false,
        },
    }
}

/// 由同步檔與內建表決定目前採用的表。同步檔每次都重新驗證，讀不到或不合格就用內建。
pub fn load_active(path: &Path) -> ActiveTable {
    choose_active(builtin_table(), load_synced(path))
}

fn load_synced(path: &Path) -> Option<HolidayTable> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return None,
        Err(e) => {
            log::warn!("讀不到同步的休市表，改用內建：{e}");
            return None;
        }
    };
    parse_table(&bytes)
        .inspect_err(|e| log::warn!("同步的休市表不能用，改用內建：{e}"))
        .ok()
}

/// 把採用的表存成同步檔。
pub fn save_synced(path: &Path, table: &HolidayTable) -> io::Result<()> {
    let file = json!({
        "schema": SCHEMA,
        "revision": table.revision,
        "holidays": table.holidays,
        "holidaySources": table.sources,
    });
    crate::settings::write_atomic(path, file.to_string().as_bytes())
}

/// 檢查失敗的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailReason {
    /// 連不上或下載不完整。
    Network,
    /// 下載的資料有誤。
    Invalid,
    /// 發布檔的格式比程式新。
    NeedsUpdate,
    /// 下載的資料有效，但存不進同步檔。
    Save,
}

impl From<&TableError> for FailReason {
    fn from(e: &TableError) -> Self {
        match e {
            TableError::Invalid(_) => FailReason::Invalid,
            TableError::NeedsUpdate => FailReason::NeedsUpdate,
        }
    }
}

/// 一次檢查的結果；序列化形狀同 `holiday-sync` 事件的 `outcome`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Outcome {
    Updated { markets: Vec<String> },
    UpToDate,
    Failed { reason: FailReason },
}

/// 檢查紀錄。預設值＝從沒檢查過。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncState {
    /// 上次成功檢查的時間（有更新或已是最新）。
    #[serde(default, with = "rfc3339_option")]
    pub last_success: Option<OffsetDateTime>,
    /// 上次嘗試的時間，不論成敗。
    #[serde(default, with = "rfc3339_option")]
    pub last_attempt: Option<OffsetDateTime>,
    /// 上次嘗試的結果。
    #[serde(default)]
    pub outcome: Option<Outcome>,
}

/// 時間在檔案裡寫成 UTC 的 RFC 3339 字串，讀取時任何偏移都接受。
mod rfc3339_option {
    use serde::{de, ser, Deserialize, Deserializer, Serialize, Serializer};
    use time::format_description::well_known::Rfc3339;
    use time::{OffsetDateTime, UtcOffset};

    pub fn serialize<S: Serializer>(t: &Option<OffsetDateTime>, s: S) -> Result<S::Ok, S::Error> {
        t.map(|t| t.to_offset(UtcOffset::UTC).format(&Rfc3339))
            .transpose()
            .map_err(ser::Error::custom)?
            .serialize(s)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(
        d: D,
    ) -> Result<Option<OffsetDateTime>, D::Error> {
        Option::<String>::deserialize(d)?
            .map(|s| OffsetDateTime::parse(&s, &Rfc3339))
            .transpose()
            .map_err(de::Error::custom)
    }
}

/// 讀檢查紀錄；讀不到或損壞時當成從沒檢查過。
pub fn load_state(path: &Path) -> SyncState {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// 存檢查紀錄。
pub fn save_state(path: &Path, state: &SyncState) -> io::Result<()> {
    crate::settings::write_atomic(path, &serde_json::to_vec(state)?)
}

/// 宿主的本機資料夾；環境變數不存在時退回目前工作目錄（同 `fetch::state::default_state_path`）。
fn local_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("tw.fintools.fc-host")
}

/// 同步檔的正式路徑。
pub fn default_table_path() -> PathBuf {
    local_dir().join("holidays.json")
}

/// 檢查紀錄的正式路徑。
pub fn default_state_path() -> PathBuf {
    local_dir().join("holiday-sync-state.json")
}

// ───────────── 記憶體狀態 ─────────────

/// `holiday-sync` 事件與 [`get_holiday_sync`] 共用的內容。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SyncStatus {
    /// 檢查進行中。
    pub running: bool,
    /// 抓取啟用；`false` 時自動與手動都不連網。
    pub enabled: bool,
    /// 目前採用的休市表版次。
    pub revision: u64,
    /// 上次成功檢查的時間（UTC 的 RFC 3339 字串）。
    #[serde(serialize_with = "rfc3339_option::serialize")]
    pub last_success: Option<OffsetDateTime>,
    pub outcome: Option<Outcome>,
}

#[derive(Debug)]
struct Shared {
    active: ActiveTable,
    state: SyncState,
    running: bool,
    enabled: bool,
}

/// Tauri managed state：目前採用的表與同步狀態。[`register`] 之後只有同步執行緒寫入。
#[derive(Debug)]
pub struct SyncStore(Mutex<Shared>);

impl SyncStore {
    fn load(paths: &Paths, enabled: bool) -> Self {
        SyncStore(Mutex::new(Shared {
            active: load_active(&paths.table),
            state: load_state(&paths.state),
            running: false,
            enabled,
        }))
    }

    fn lock(&self) -> MutexGuard<'_, Shared> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn status(&self) -> SyncStatus {
        let shared = self.lock();
        SyncStatus {
            running: shared.running,
            enabled: shared.enabled,
            revision: shared.active.table.revision,
            last_success: shared.state.last_success,
            outcome: shared.state.outcome.clone(),
        }
    }

    fn table_reply(&self) -> TableReply {
        let active = self.lock().active.clone();
        TableReply {
            revision: active.table.revision,
            table: active.synced.then_some(TableContent {
                holidays: active.table.holidays,
                sources: active.table.sources,
            }),
        }
    }
}

// ───────────── 同步執行緒 ─────────────

/// 發布檔的網址。已安裝的程式只認得它，發布檔不能搬移。
const TABLE_URL: &str = "https://benjamin-teng.github.io/finance-calendar/holidays.json";
/// 醒來的間隔。
const WAKE_INTERVAL: StdDuration = StdDuration::from_secs(60);
/// 自動檢查到期後隨機延遲的秒數（含兩端），讓各台電腦錯開。
const START_DELAY_SECS: (i64, i64) = (30, 120);
/// 檢查失敗後，自動檢查至少隔這麼久再試。
const RETRY_GAP: Duration = Duration::hours(6);

/// 兩個本機檔案的位置。
#[derive(Debug, Clone)]
struct Paths {
    table: PathBuf,
    state: PathBuf,
}

impl Paths {
    fn production() -> Self {
        Paths {
            table: default_table_path(),
            state: default_state_path(),
        }
    }
}

/// 自動檢查是否到期：最近一次失敗時，等待期過了就到期（當月先前成功過也一樣，例如手動同步時斷線）；否則看這個
/// 台北月份是否成功檢查過。上次嘗試的時間晚於現在表示系統時鐘倒退過，這時不等待，否則要等時鐘追上才會再檢查。
fn is_due(state: &SyncState, now: OffsetDateTime) -> bool {
    // 紀錄檔裡的極端年份換算時區會超出範圍，當成別的月份。
    let month = |t: OffsetDateTime| {
        t.checked_to_offset(TPE_OFFSET)
            .map(|t| (t.year(), t.month()))
    };
    if matches!(state.outcome, Some(Outcome::Failed { .. })) {
        return !state
            .last_attempt
            .is_some_and(|t| t <= now && now - t < RETRY_GAP);
    }
    !state.last_success.is_some_and(|t| month(t) == month(now))
}

/// 下載發布檔。狀態碼不是 200 都算失敗。
async fn download<F: Fetch>(fetch: &F, url: &str) -> Result<Vec<u8>, FetchError> {
    let response = fetch.fetch(&Request::get(url)).await?;
    if response.status == 200 {
        Ok(response.body)
    } else {
        Err(FetchError::Status(response.status))
    }
}

/// 同步迴圈需要的外部世界（測試給假的時鐘、閘門與網路）。
trait SyncEnv {
    fn now(&self) -> OffsetDateTime;
    /// 現在能不能連網（與資料抓取同一個判定）。
    fn gate(&self) -> Gate;
    fn download(&self) -> Result<Vec<u8>, FetchError>;
    /// 廣播 `holiday-sync`。
    fn publish(&self, status: &SyncStatus);
    /// 請桌布以新的休市表重畫。
    fn wake_wallpaper(&self);
}

/// 同步迴圈。
struct Syncer<'a, E> {
    env: &'a E,
    stop: &'a StopSignal,
    store: &'a SyncStore,
    paths: &'a Paths,
    /// 已到期的自動檢查預定開始的時刻。
    start_at: Option<OffsetDateTime>,
}

impl<E: SyncEnv> Syncer<'_, E> {
    /// 每次醒來處理一次，直到要求停止。
    fn run(&mut self, rng: &mut dyn Rng) {
        while !self.stop.is_stopped() {
            let nap = self.tick(rng);
            self.stop.wait(nap);
        }
    }

    /// 一次醒來：需要時檢查一次，回傳要睡多久。
    fn tick(&mut self, rng: &mut dyn Rng) -> StdDuration {
        let now = self.env.now();
        // 每條路都要取走手動要求：旗標還在時 `StopSignal::wait` 不睡。先取走再看閘門，讀完閘門之後才到的要求
        // 會留給下一次醒來，不會被舊的閘門結果丟掉。
        let manual = self.stop.take_manual();
        let enabled = self.env.gate() == Gate::Enabled;
        let was_enabled = std::mem::replace(&mut self.store.lock().enabled, enabled);
        if enabled != was_enabled {
            self.notify();
        }
        if !enabled {
            self.start_at = None;
            return WAKE_INTERVAL;
        }
        if !manual {
            if !is_due(&self.store.lock().state, now) {
                self.start_at = None;
                return WAKE_INTERVAL;
            }
            // 預定時刻比最長延遲還遠，表示系統時鐘倒退過，重新抽。
            let latest = now + Duration::seconds(START_DELAY_SECS.1);
            let at = self
                .start_at
                .filter(|at| *at <= latest)
                .unwrap_or_else(|| now + pick_secs(rng, START_DELAY_SECS));
            self.start_at = Some(at);
            if at > now {
                return WAKE_INTERVAL.min((at - now).unsigned_abs());
            }
        }
        self.start_at = None;
        log::info!(
            "休市表同步：開始檢查（{}）",
            if manual { "手動" } else { "每月自動" }
        );
        self.check(now);
        WAKE_INTERVAL
    }

    /// 檢查一次。採用新表的順序：寫同步檔 → 更新記憶體 → 發事件 → 喚醒桌布。
    fn check(&self, now: OffsetDateTime) {
        let (current, previous) = {
            let mut shared = self.store.lock();
            shared.running = true;
            (shared.active.table.clone(), shared.state.clone())
        };
        self.notify();
        // panic 也要走到下面的收尾，否則設定視窗會一直停在「同步中」。
        let result = catch_unwind(AssertUnwindSafe(|| self.fetch_newer(&current, now)))
            .unwrap_or_else(|payload| {
                log::error!(
                    "休市表同步：檢查時 panic（{}）",
                    panic_message(payload.as_ref())
                );
                Err(FailReason::Invalid)
            });
        // 停止要求與這一段互斥：要求停止之後不會再寫檔。
        let adopted = self.stop.run_unless_stopped(|| {
            let (table, outcome) = match result {
                Ok(Some(table)) => self.save_table(table, &current),
                Ok(None) => (None, Outcome::UpToDate),
                Err(reason) => (None, Outcome::Failed { reason }),
            };
            log::info!("休市表同步：{outcome:?}");
            let state = SyncState {
                last_success: match outcome {
                    Outcome::Failed { .. } => previous.last_success,
                    _ => Some(now),
                },
                last_attempt: Some(now),
                outcome: Some(outcome),
            };
            if let Err(e) = save_state(&self.paths.state, &state) {
                log::warn!("休市表同步：檢查紀錄寫不進去，重新啟動後會再檢查一次：{e}");
            }
            // 檢查途中送來的手動要求由這一次滿足。要在 `running` 變回 `false` 之前取走：先變回再取走的話，其間
            // 收到「已開始」回覆的新要求會被一起丟掉。
            self.stop.take_manual();
            let mut shared = self.store.lock();
            let adopted = table.is_some();
            if let Some(table) = table {
                shared.active = ActiveTable {
                    table,
                    synced: true,
                };
            }
            shared.state = state;
            shared.running = false;
            adopted
        });
        let Some(adopted) = adopted else {
            log::info!("休市表同步：程式正在結束，放棄這次檢查的結果");
            return;
        };
        self.notify();
        if adopted {
            self.env.wake_wallpaper();
        }
    }

    /// 下載並驗證；`Ok(None)`＝已是最新。
    fn fetch_newer(
        &self,
        current: &HolidayTable,
        now: OffsetDateTime,
    ) -> Result<Option<HolidayTable>, FailReason> {
        let bytes = self.env.download().map_err(|e| {
            log::warn!("休市表同步：下載失敗：{e}");
            FailReason::Network
        })?;
        match check_download(&bytes, current, now.to_offset(TPE_OFFSET).year()) {
            Ok(Download::Newer(table)) => Ok(Some(table)),
            Ok(Download::UpToDate) => Ok(None),
            Err(e) => {
                log::warn!("休市表同步：不採用下載的資料：{e}");
                Err(FailReason::from(&e))
            }
        }
    }

    /// 存同步檔。存不進去就不採用，否則重新啟動後會無聲退回舊表。
    fn save_table(
        &self,
        table: HolidayTable,
        current: &HolidayTable,
    ) -> (Option<HolidayTable>, Outcome) {
        if let Err(e) = save_synced(&self.paths.table, &table) {
            log::warn!("休市表同步：同步檔寫不進去，不採用新表：{e}");
            let reason = FailReason::Save;
            return (None, Outcome::Failed { reason });
        }
        let markets = changed_markets(current, &table);
        // 只改了出處說明：沒有市場可以列，對使用者就是已是最新。
        let outcome = if markets.is_empty() {
            Outcome::UpToDate
        } else {
            Outcome::Updated { markets }
        };
        (Some(table), outcome)
    }

    /// 廣播目前狀態；要求停止之後不發。
    fn notify(&self) {
        if !self.stop.is_stopped() {
            self.env.publish(&self.store.status());
        }
    }
}

// ───────────── 宿主接線 ─────────────

/// 正式環境。
struct HostEnv {
    app: AppHandle,
    isolation: Option<LocalAppDataMismatch>,
}

impl SyncEnv for HostEnv {
    fn now(&self) -> OffsetDateTime {
        OffsetDateTime::now_utc()
    }

    fn gate(&self) -> Gate {
        decide_gate(data_fetch(&self.app), self.isolation.as_ref())
    }

    fn download(&self) -> Result<Vec<u8>, FetchError> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| FetchError::Network(format!("建立 tokio runtime 失敗：{e}")))?;
        let fetch = ReqwestFetch::new()?;
        runtime.block_on(download(&fetch, TABLE_URL))
    }

    fn publish(&self, status: &SyncStatus) {
        let _ = self.app.emit("holiday-sync", status);
    }

    fn wake_wallpaper(&self) {
        wallpaper_coordinator::notify_app(&self.app, wallpaper_coordinator::Wake::HolidaysChanged);
    }
}

fn data_fetch(app: &AppHandle) -> DataFetch {
    app.state::<AppState>()
        .settings
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .data_fetch
}

/// 目前設定下能不能連網。
fn current_gate(app: &AppHandle) -> Gate {
    decide_gate(
        data_fetch(app),
        desktop::detect_isolated_local_app_data().as_ref(),
    )
}

/// 同步執行緒的控制把手（Tauri managed state）。
pub struct SyncHandle(Arc<StopSignal>);

/// 讀兩個本機檔案並登記 [`SyncStore`]。`build_ui` 在建立小工具之前呼叫，頁面一載入就查得到；已登記就不動。
pub fn register(app: &AppHandle) {
    let Some(_start_permit) = crate::updater::try_begin_start("休市表狀態") else {
        return;
    };
    if app.try_state::<SyncStore>().is_none() {
        let enabled = current_gate(app) == Gate::Enabled;
        app.manage(SyncStore::load(&Paths::production(), enabled));
    }
}

/// 啟動同步執行緒並登記把手；許可持有到登記完成。失敗只記錄，不影響宿主。
pub fn spawn_for_app(app: &AppHandle) {
    let Some(_start_permit) = crate::updater::try_begin_start("休市表同步") else {
        return;
    };
    let stop = Arc::new(StopSignal::new());
    let thread_stop = Arc::clone(&stop);
    let env = HostEnv {
        app: app.clone(),
        isolation: desktop::detect_isolated_local_app_data(),
    };
    let spawned = thread::Builder::new()
        .name("fc-holiday-sync".to_owned())
        .spawn(move || {
            let Some(store) = env.app.try_state::<SyncStore>() else {
                log::error!("休市表同步：狀態沒有登記，不啟動");
                return;
            };
            Syncer {
                env: &env,
                stop: &thread_stop,
                store: &store,
                paths: &Paths::production(),
                start_at: None,
            }
            .run(&mut SystemRng);
        });
    match spawned {
        Ok(_) => {
            app.manage(SyncHandle(stop));
        }
        Err(e) => log::error!("休市表同步執行緒無法啟動：{e}"),
    }
}

/// 要求同步執行緒停止。不等進行中的下載；返回之後不再寫檔或發事件。
pub fn request_stop_app(app: &AppHandle) {
    if let Some(handle) = app.try_state::<SyncHandle>() {
        handle.0.request();
    }
}

// ───────────── 指令 ─────────────

/// [`get_holiday_table`] 的回覆。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TableReply {
    pub revision: u64,
    /// 採用內建表時為 `None`，頁面用自己的內建設定檔。
    pub table: Option<TableContent>,
}

/// 取代頁面內建設定檔的兩個鍵。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TableContent {
    pub holidays: Map<String, Value>,
    #[serde(rename = "holidaySources")]
    pub sources: Map<String, Value>,
}

const NOT_READY: &str = "休市表狀態尚未就緒";
const NOT_RUNNING: &str = "休市表同步沒有啟動，無法檢查";

/// 目前採用的休市表。內容是公開的日期，不限制呼叫端。
#[tauri::command]
pub async fn get_holiday_table(app: AppHandle) -> Result<TableReply, String> {
    let store = app.try_state::<SyncStore>().ok_or(NOT_READY)?;
    Ok(store.table_reply())
}

/// 同步狀態；只給設定視窗。
#[tauri::command]
pub async fn get_holiday_sync(webview: Webview, app: AppHandle) -> Result<SyncStatus, String> {
    status_for(webview.label(), app.try_state::<SyncStore>().as_deref())
}

fn status_for(label: &str, store: Option<&SyncStore>) -> Result<SyncStatus, String> {
    require_settings_window(label)?;
    Ok(store.ok_or(NOT_READY)?.status())
}

/// 設定視窗的「同步休市表」。只設旗標並喚醒同步執行緒，不等結果；之後的變化看 `holiday-sync` 事件。
#[tauri::command]
pub async fn request_holiday_sync(
    webview: Webview,
    app: AppHandle,
) -> Result<FetchNowReply, String> {
    let handle = app
        .try_state::<SyncHandle>()
        .filter(|_| !crate::updater::is_exiting_for_update());
    let running = app
        .try_state::<SyncStore>()
        .is_some_and(|store| store.lock().running);
    let outcome = request_sync(
        webview.label(),
        handle.as_ref().map(|h| &*h.0),
        &current_gate(&app),
        running,
    )?;
    log::info!("設定視窗要求同步休市表：{outcome:?}");
    Ok(FetchNowReply { outcome })
}

/// 判斷順序同「立即更新資料」（`fetch::manual::decide`）；可以開始時喚醒同步執行緒。
fn request_sync(
    label: &str,
    stop: Option<&StopSignal>,
    gate: &Gate,
    running: bool,
) -> Result<FetchNowOutcome, String> {
    require_settings_window(label)?;
    let stop = stop.ok_or(NOT_RUNNING)?;
    let outcome = manual::decide(label, true, gate, running)?;
    if outcome == FetchNowOutcome::Started {
        stop.request_manual();
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fetch::sched::tests::{Fixed, HI, LO};
    use crate::fetch::test_util::{block_on, MapFetch, TempDir};
    use std::io::{Read, Write};
    use time::macros::datetime;

    const THIS_YEAR: i32 = 2026;

    /// 六個市場各有 2025–2027 年的發布檔；香港 2026 年含一般休市日、半日市與特殊時段。
    fn sample(revision: u64) -> Value {
        let mut holidays = Map::new();
        for market in MARKETS {
            let mut years = Map::new();
            for year in 2025..=2027 {
                years.insert(
                    year.to_string(),
                    json!({
                        "through": format!("{year}-12-31"),
                        "days": [{ "date": format!("{year}-01-01"), "name": "元旦", "src": "a" }],
                    }),
                );
            }
            holidays.insert(market.into(), Value::Object(years));
        }
        let mut root = json!({
            "schema": 1,
            "revision": revision,
            "holidays": holidays,
            "holidaySources": { "a": { "title": "交易所甲" } },
        });
        root["holidays"]["HKG"]["2026"]["days"] = json!([
            { "date": "2026-01-01", "name": "元旦", "src": "a" },
            { "date": "2026-12-24", "name": "平安夜", "half": true, "close": "12:00", "src": "a" },
            { "date": "2026-11-19", "name": "考試日", "session": { "open": "10:00", "shift": 60 } },
        ]);
        root
    }

    fn bytes(root: &Value) -> Vec<u8> {
        root.to_string().into_bytes()
    }

    fn table(root: &Value) -> HolidayTable {
        parse_table(&bytes(root)).expect("測試用的表應有效")
    }

    fn with(pointer: &str, value: Value) -> Value {
        let mut root = sample(2);
        *root.pointer_mut(pointer).expect("測試路徑應存在") = value;
        root
    }

    fn without(pointer: &str, key: &str) -> Value {
        let mut root = sample(2);
        root.pointer_mut(pointer)
            .and_then(Value::as_object_mut)
            .and_then(|o| o.remove(key))
            .expect("測試鍵應存在");
        root
    }

    #[test]
    fn builtin_table_is_valid() {
        let t = builtin_table();
        assert!(t.revision >= 1);
        assert_eq!(t.holidays.len(), 6);
    }

    #[test]
    fn valid_newer_table_is_adopted() {
        let current = table(&sample(1));
        let mut root = sample(2);
        root["holidays"]["HKG"]["2028"] = json!({ "through": "2028-12-31", "days": [] });
        root["note"] = json!("不認得的欄位");
        root["holidays"]["HKG"]["2026"]["days"][0]["memo"] = json!(1);
        let Ok(Download::Newer(new)) = check_download(&bytes(&root), &current, THIS_YEAR) else {
            panic!("應採用較新的表");
        };
        assert_eq!(new.revision, 2);
        assert_eq!(
            new.holidays["HKG"]["2028"],
            json!({ "through": "2028-12-31", "days": [] })
        );
        assert_eq!(new.sources["a"]["title"], "交易所甲");

        // 存檔後重新載入（等同斷網重啟）仍是同一份。
        let dir = TempDir::new("holiday-adopt");
        let path = dir.path().join("sub").join("holidays.json");
        let saved = HolidayTable {
            revision: builtin_table().revision + 1,
            ..new
        };
        save_synced(&path, &saved).unwrap();
        assert_eq!(
            load_active(&path),
            ActiveTable {
                table: saved,
                synced: true
            }
        );
    }

    #[test]
    fn same_or_older_revision_is_up_to_date() {
        let current = table(&sample(2));
        for revision in [1, 2] {
            assert_eq!(
                check_download(&bytes(&sample(revision)), &current, THIS_YEAR),
                Ok(Download::UpToDate)
            );
        }
    }

    #[test]
    fn invalid_table_is_rejected_whole() {
        const HKG: &str = "/holidays/HKG/2026";
        const PLAIN: &str = "/holidays/HKG/2026/days/0";
        const HALF: &str = "/holidays/HKG/2026/days/1";
        const SPECIAL: &str = "/holidays/HKG/2026/days/2";
        let at = |base: &str, key: &str| format!("{base}/{key}");
        let put = |base: &str, key: &str, value: Value| {
            let mut root = sample(2);
            root.pointer_mut(base).unwrap()[key] = value;
            root
        };
        let real = "真實存在";
        let in_year = "不屬於該年度";
        let half = "半日市需要";
        let session = |v: Value| with(&at(SPECIAL, "session"), v);
        // （說明, 內容, 原因要包含的字）：核對原因，確定擋下它的是該條規則。
        let cases = [
            ("沒有 schema", without("", "schema"), "schema"),
            ("schema 0", with("/schema", json!(0)), "schema"),
            ("schema 字串", with("/schema", json!("1")), "schema"),
            ("revision 0", with("/revision", json!(0)), "revision"),
            ("revision 負數", with("/revision", json!(-1)), "revision"),
            ("revision 小數", with("/revision", json!(2.5)), "revision"),
            (
                "沒有出處表",
                without("", "holidaySources"),
                "holidaySources 應為物件",
            ),
            ("少一個市場", without("/holidays", "NYC"), "缺少市場 NYC"),
            (
                "市場不是物件",
                with("/holidays/TYO", json!([])),
                "缺少市場 TYO",
            ),
            (
                "年度鍵三位數",
                put("/holidays/HKG", "202", json!({})),
                "四位數",
            ),
            (
                "年度鍵非數字",
                put("/holidays/HKG", "202x", json!({})),
                "四位數",
            ),
            (
                "through 不存在的日期",
                with(&at(HKG, "through"), json!("2026-02-30")),
                real,
            ),
            ("沒有 through", without(HKG, "through"), real),
            (
                "through 別的年度",
                with(&at(HKG, "through"), json!("2027-12-31")),
                in_year,
            ),
            (
                "verified 是字串",
                put(HKG, "verified", json!("false")),
                "verified 應為布林值",
            ),
            (
                "verified 是 null",
                put(HKG, "verified", Value::Null),
                "verified 應為布林值",
            ),
            (
                "days 不是陣列",
                with(&at(HKG, "days"), json!({})),
                "days 應為陣列",
            ),
            ("元素不是物件", with(PLAIN, json!("2026-01-01")), "應為物件"),
            (
                "不存在的日期",
                with(&at(PLAIN, "date"), json!("2026-02-29")),
                real,
            ),
            ("沒有日期", without(PLAIN, "date"), real),
            (
                "別的年度的日期",
                with(&at(PLAIN, "date"), json!("2025-01-01")),
                in_year,
            ),
            (
                "日期重複",
                with(&at(PLAIN, "date"), json!("2026-12-24")),
                "日期重複",
            ),
            ("名稱空白", with(&at(PLAIN, "name"), json!("")), "name"),
            ("沒有名稱", without(PLAIN, "name"), "name"),
            ("半日市沒有 close", without(HALF, "close"), half),
            (
                "close 24 點",
                with(&at(HALF, "close"), json!("24:00")),
                half,
            ),
            (
                "close 60 分",
                with(&at(HALF, "close"), json!("12:60")),
                half,
            ),
            (
                "close 少一位",
                with(&at(HALF, "close"), json!("9:00")),
                half,
            ),
            (
                "close 非數字",
                with(&at(HALF, "close"), json!("1a:00")),
                half,
            ),
            (
                "half 不是布林",
                with(&at(HALF, "half"), json!(1)),
                "half 應為布林值",
            ),
            (
                "非半日市有 close",
                put(PLAIN, "close", json!("12:00")),
                "非半日市",
            ),
            ("session 空物件", session(json!({})), "session 應為"),
            ("session 不是物件", session(json!("10:00")), "session 應為"),
            (
                "session 多餘的鍵",
                session(json!({ "shift": 60, "end": "16:00" })),
                "只能有",
            ),
            (
                "session.open 格式",
                session(json!({ "open": "10" })),
                "session.open",
            ),
            (
                "session.shift 0",
                session(json!({ "shift": 0 })),
                "session.shift",
            ),
            (
                "session.shift 181",
                session(json!({ "shift": 181 })),
                "session.shift",
            ),
            (
                "session.shift 小數",
                session(json!({ "shift": 1.5 })),
                "session.shift",
            ),
            (
                "session 與 half 並用",
                put(SPECIAL, "half", json!(false)),
                "不可並用",
            ),
            (
                "src 查不到",
                with(&at(PLAIN, "src"), json!("b")),
                "holidaySources 內",
            ),
            (
                "src 不是字串",
                with(&at(PLAIN, "src"), Value::Null),
                "holidaySources 內",
            ),
        ];
        let current = table(&sample(1));
        for (name, root, expected) in cases {
            match check_download(&bytes(&root), &current, THIS_YEAR) {
                Err(TableError::Invalid(why)) => {
                    assert!(why.contains(expected), "{name}：{why}")
                }
                other => panic!("{name} 應被拒絕，卻得到 {other:?}"),
            }
        }
        assert!(matches!(
            check_download(b"<html>", &current, THIS_YEAR),
            Err(TableError::Invalid(_))
        ));
    }

    #[test]
    fn boundary_values_are_accepted() {
        for session in [
            json!({ "open": "00:00" }),
            json!({ "open": "23:59" }),
            json!({ "shift": 1 }),
            json!({ "shift": 180 }),
            json!({ "shift": 60.0 }),
        ] {
            table(&with("/holidays/HKG/2026/days/2/session", session));
        }
        let mut root = sample(2);
        root["holidays"]["HKG"]["2026"]["days"][0]["half"] = json!(false);
        root["holidays"]["HKG"]["2026"]["verified"] = json!(false);
        assert_eq!(
            table(&root).holidays["HKG"]["2026"]["verified"],
            json!(false)
        );
    }

    #[test]
    fn size_limit_is_one_mebibyte() {
        let mut padded = bytes(&sample(2));
        padded.resize(1_048_576, b' ');
        assert!(parse_table(&padded).is_ok());
        padded.push(b' ');
        assert_eq!(parse_table(&padded), Err(invalid("超過大小上限")));
    }

    #[test]
    fn newer_schema_needs_an_update_even_when_the_rest_is_unreadable() {
        let current = table(&sample(1));
        assert_eq!(
            check_download(br#"{"schema":2,"tables":[]}"#, &current, THIS_YEAR),
            Err(TableError::NeedsUpdate)
        );
    }

    #[test]
    fn markets_outside_the_six_are_not_kept() {
        let mut root = sample(2);
        root["holidays"]["XXX"] = json!("沒有驗證過");
        assert!(!table(&root).holidays.contains_key("XXX"));
    }

    #[test]
    fn missing_current_year_is_rejected() {
        let current = table(&sample(1));
        let check = |root: &Value| check_download(&bytes(root), &current, THIS_YEAR);
        for (year, what) in [("2026", "LON 2026"), ("2027", "LON 2027")] {
            match check(&without("/holidays/LON", year)) {
                Err(TableError::Invalid(why)) => assert!(why.contains(what), "{why}"),
                other => panic!("少了 {year} 年應被拒絕，卻得到 {other:?}"),
            }
        }
        assert!(
            matches!(
                check(&without("/holidays/LON", "2025")),
                Ok(Download::Newer(_))
            ),
            "過去的年度可以移除"
        );
    }

    #[test]
    fn newer_builtin_wins_after_upgrade() {
        let synced = table(&sample(5));
        let chosen = |builtin| choose_active(table(&sample(builtin)), Some(synced.clone()));
        assert_eq!((chosen(4).table.revision, chosen(4).synced), (5, true));
        assert_eq!((chosen(5).table.revision, chosen(5).synced), (5, false));
        assert_eq!((chosen(6).table.revision, chosen(6).synced), (6, false));
    }

    #[test]
    fn corrupt_files_fall_back_to_builtin() {
        let dir = TempDir::new("holiday-corrupt");
        let path = dir.path().join("holidays.json");
        let builtin = ActiveTable {
            table: builtin_table(),
            synced: false,
        };
        assert_eq!(load_active(&path), builtin, "沒有檔案");
        let good = sample(builtin.table.revision + 1);
        let mut bad_date = good.clone();
        bad_date["holidays"]["TPE"]["2026"]["days"][0]["date"] = json!("2026-02-30");
        let text = bytes(&good);
        for bad in [
            &b""[..],
            &text[..text.len() / 2],
            &[0xFF, 0xFE],
            &bytes(&bad_date),
        ] {
            std::fs::write(&path, bad).unwrap();
            assert_eq!(load_active(&path), builtin);
        }
        std::fs::write(&path, &text).unwrap();
        assert!(load_active(&path).synced, "完好的檔案要能用");

        let state = dir.path().join("holiday-sync-state.json");
        assert_eq!(load_state(&state), SyncState::default());
        for bad in [
            "",
            "[",
            r#"{"last_success":"昨天"}"#,
            r#"{"outcome":{"kind":"?"}}"#,
        ] {
            std::fs::write(&state, bad).unwrap();
            assert_eq!(load_state(&state), SyncState::default(), "{bad}");
        }
    }

    #[test]
    fn changed_markets_lists_only_different_tables() {
        let old = table(&sample(1));
        let mut root = sample(2);
        root["holidaySources"]["b"] = json!({ "title": "交易所乙" });
        assert!(changed_markets(&old, &table(&root)).is_empty());
        root["holidays"]["HKG"]["2028"] = json!({ "through": "2028-12-31", "days": [] });
        root["holidays"]["TYO"]["2027"]["days"][0]["name"] = json!("元日");
        assert_eq!(changed_markets(&old, &table(&root)), ["TYO", "HKG"]);
    }

    #[test]
    fn state_round_trips_and_keeps_its_file_shape() {
        let dir = TempDir::new("holiday-state");
        let path = dir.path().join("holiday-sync-state.json");
        let mut state = SyncState {
            last_success: Some(datetime!(2026-12-01 08:00 +8)),
            last_attempt: Some(datetime!(2026-12-12 09:30 +8)),
            outcome: Some(Outcome::Failed {
                reason: FailReason::from(&TableError::NeedsUpdate),
            }),
        };
        save_state(&path, &state).unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            r#"{"last_success":"2026-12-01T00:00:00Z","last_attempt":"2026-12-12T01:30:00Z","outcome":{"kind":"failed","reason":"needs_update"}}"#
        );
        assert_eq!(load_state(&path), state);
        for (outcome, shape) in [
            (
                Outcome::Updated {
                    markets: vec!["HKG".into()],
                },
                json!({ "kind": "updated", "markets": ["HKG"] }),
            ),
            (Outcome::UpToDate, json!({ "kind": "up_to_date" })),
            (
                Outcome::Failed {
                    reason: FailReason::from(&invalid("")),
                },
                json!({ "kind": "failed", "reason": "invalid" }),
            ),
            (
                Outcome::Failed {
                    reason: FailReason::Network,
                },
                json!({ "kind": "failed", "reason": "network" }),
            ),
        ] {
            assert_eq!(serde_json::to_value(&outcome).unwrap(), shape);
            state.outcome = Some(outcome);
            save_state(&path, &state).unwrap();
            assert_eq!(load_state(&path), state);
        }
    }

    // ───────────── 同步執行緒 ─────────────

    /// 發生過的事：事件或喚醒桌布，連同當下同步檔與記憶體的版次。
    #[derive(Debug, Clone, PartialEq)]
    struct Seen {
        what: &'static str,
        file_revision: u64,
        memory_revision: u64,
    }

    type Hook = Box<dyn Fn() + Send>;

    /// 假環境：時鐘、閘門與伺服器回應由測試設定，檔案寫在暫存資料夾。
    struct Rig {
        _dir: TempDir,
        paths: Paths,
        store: SyncStore,
        stop: Arc<StopSignal>,
        now: Mutex<OffsetDateTime>,
        gate: Mutex<Gate>,
        server: Mutex<MapFetch>,
        /// 有值時改以正式的 HTTP 用戶端連這個網址。
        url: Mutex<Option<String>>,
        /// 每次連網的時刻。
        downloads: Mutex<Vec<OffsetDateTime>>,
        /// 下載途中執行一次。
        during_download: Mutex<Option<Hook>>,
        /// 讀閘門時執行一次。
        during_gate: Mutex<Option<Hook>>,
        statuses: Mutex<Vec<SyncStatus>>,
        seen: Mutex<Vec<Seen>>,
    }

    impl Rig {
        /// 從 `state` 這份檢查紀錄啟動，伺服器提供與內建相同的表。
        fn new(now: OffsetDateTime, state: SyncState) -> Self {
            let dir = TempDir::new("holiday-sync");
            let paths = Paths {
                table: dir.path().join("holidays.json"),
                state: dir.path().join("holiday-sync-state.json"),
            };
            save_state(&paths.state, &state).unwrap();
            Rig {
                store: SyncStore::load(&paths, true),
                paths,
                _dir: dir,
                stop: Arc::new(StopSignal::new()),
                now: Mutex::new(now),
                gate: Mutex::new(Gate::Enabled),
                server: Mutex::new(MapFetch::new().ok(TABLE_URL, BUILTIN_JSON)),
                url: Mutex::default(),
                downloads: Mutex::default(),
                during_download: Mutex::default(),
                during_gate: Mutex::default(),
                statuses: Mutex::default(),
                seen: Mutex::default(),
            }
        }

        fn syncer(&self) -> Syncer<'_, Rig> {
            Syncer {
                env: self,
                stop: &self.stop,
                store: &self.store,
                paths: &self.paths,
                start_at: None,
            }
        }

        fn serve(&self, root: &Value) {
            *self.server.lock().unwrap() = MapFetch::new().ok_bytes(TABLE_URL, &bytes(root));
        }

        /// 送一次手動要求並處理它，回傳檢查結果。
        fn sync_now(&self) -> Option<Outcome> {
            self.stop.request_manual();
            self.syncer().tick(&mut Fixed(LO));
            self.store.status().outcome
        }

        /// 讓迴圈照自己要求的睡眠時間跑到 `end`。
        fn run_until(&self, syncer: &mut Syncer<'_, Rig>, rng: f64, end: OffsetDateTime) {
            while self.now() < end {
                let nap = syncer.tick(&mut Fixed(rng));
                *self.now.lock().unwrap() += nap;
            }
        }

        fn downloads(&self) -> Vec<OffsetDateTime> {
            self.downloads.lock().unwrap().clone()
        }

        fn note(&self, what: &'static str) {
            let seen = Seen {
                what,
                file_revision: load_active(&self.paths.table).table.revision,
                memory_revision: self.store.status().revision,
            };
            self.seen.lock().unwrap().push(seen);
        }
    }

    impl SyncEnv for Rig {
        fn now(&self) -> OffsetDateTime {
            *self.now.lock().unwrap()
        }
        fn gate(&self) -> Gate {
            if let Some(hook) = self.during_gate.lock().unwrap().take() {
                hook();
            }
            self.gate.lock().unwrap().clone()
        }
        fn download(&self) -> Result<Vec<u8>, FetchError> {
            self.downloads.lock().unwrap().push(self.now());
            assert!(self.store.status().running, "下載途中應顯示進行中");
            if let Some(hook) = self.during_download.lock().unwrap().take() {
                hook();
            }
            if let Some(url) = self.url.lock().unwrap().as_deref() {
                return block_on(download(&ReqwestFetch::loopback(), url));
            }
            block_on(download(&*self.server.lock().unwrap(), TABLE_URL))
        }
        fn publish(&self, status: &SyncStatus) {
            self.statuses.lock().unwrap().push(status.clone());
            self.note("事件");
        }
        fn wake_wallpaper(&self) {
            self.note("喚醒桌布");
        }
    }

    /// 比內建新一版、香港與東京各多一個年度的發布檔。
    fn newer_than_builtin() -> Value {
        let mut root: Value = serde_json::from_str(BUILTIN_JSON).unwrap();
        root["revision"] = json!(builtin_table().revision + 1);
        for market in ["HKG", "TYO"] {
            root["holidays"][market]["2099"] = json!({ "through": "2099-12-31", "days": [] });
        }
        root
    }

    fn succeeded(at: OffsetDateTime) -> SyncState {
        SyncState {
            last_success: Some(at),
            last_attempt: Some(at),
            outcome: Some(Outcome::UpToDate),
        }
    }

    fn failed(reason: FailReason) -> Option<Outcome> {
        Some(Outcome::Failed { reason })
    }

    /// 正式的 HTTP 用戶端連本機伺服器，走完下載、驗證、存檔與重新載入。
    #[test]
    fn end_to_end_over_loopback() {
        let newer = newer_than_builtin();
        let revision = newer["revision"].as_u64().unwrap();
        let mut broken = newer.clone();
        broken["revision"] = json!(revision + 1);
        broken["holidays"]["HKG"]["2099"]["through"] = json!("2099-02-30");
        let mut next_format = broken.clone();
        next_format["schema"] = json!(SCHEMA + 1);

        let updated = Some(Outcome::Updated {
            markets: vec!["TYO".into(), "HKG".into()],
        });
        let steps = [
            ("200 OK", bytes(&newer), updated),
            ("200 OK", bytes(&newer), Some(Outcome::UpToDate)),
            ("200 OK", bytes(&broken), failed(FailReason::Invalid)),
            (
                "200 OK",
                bytes(&next_format),
                failed(FailReason::NeedsUpdate),
            ),
            ("404 Not Found", Vec::new(), failed(FailReason::Network)),
        ];

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://{}/finance-calendar/holidays.json",
            listener.local_addr().unwrap()
        );
        let rig = Rig::new(datetime!(2026-12-12 09:00 +8), SyncState::default());
        *rig.url.lock().unwrap() = Some(url);
        let replies: Vec<_> = steps.iter().map(|(s, b, _)| (*s, b.clone())).collect();
        let server = thread::spawn(move || {
            for (status, body) in replies {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                let mut chunk = [0u8; 1024];
                while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = socket.read(&mut chunk).unwrap();
                    assert!(n > 0, "請求不完整");
                    request.extend_from_slice(&chunk[..n]);
                }
                assert!(request.starts_with(b"GET /finance-calendar/holidays.json "));
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                socket.write_all(head.as_bytes()).unwrap();
                socket.write_all(&body).unwrap();
            }
        });
        for (i, (_, _, expected)) in steps.iter().enumerate() {
            assert_eq!(&rig.sync_now(), expected, "第 {} 步", i + 1);
            let reloaded = load_active(&rig.paths.table);
            assert!(reloaded.synced, "失敗不動已採用的表");
            assert_eq!(reloaded.table.revision, revision);
            assert_eq!(rig.store.status().revision, revision);
        }
        // 伺服器結束後連線被拒絕。
        server.join().unwrap();
        assert_eq!(rig.sync_now(), failed(FailReason::Network));
        assert_eq!(load_active(&rig.paths.table).table.revision, revision);
    }

    /// 台北 1 月 1 日 0 點（UTC 還在 12 月）換月，當月只檢查一次。
    #[test]
    fn due_once_per_taipei_month() {
        let rig = Rig::new(
            datetime!(2026-12-31 22:00 +8),
            succeeded(datetime!(2026-12-01 00:00 +8)),
        );
        let mut syncer = rig.syncer();
        rig.run_until(&mut syncer, LO, datetime!(2026-12-31 23:59:59 +8));
        assert!(rig.downloads().is_empty(), "12 月已檢查過");
        rig.run_until(&mut syncer, LO, datetime!(2027-01-31 23:59 +8));
        let downloads = rig.downloads();
        assert_eq!(downloads.len(), 1, "{downloads:?}");
        let new_year = datetime!(2027-01-01 00:00 +8);
        assert!(downloads[0] >= new_year && downloads[0] <= new_year + Duration::minutes(4));
        let saved = load_state(&rig.paths.state);
        assert_eq!(saved, succeeded(downloads[0]));

        // 年份不同、月份相同也算換月。
        let last_year = succeeded(datetime!(2025-12-12 00:00 +8));
        assert!(is_due(&last_year, datetime!(2026-12-12 00:00 +8)));
    }

    #[test]
    fn missed_month_is_checked_after_start() {
        let start = datetime!(2027-01-05 09:00 +8);
        for (rng, delay) in [(LO, 30), (HI, 120)] {
            for state in [
                succeeded(datetime!(2026-12-03 09:00 +8)),
                SyncState::default(),
            ] {
                let rig = Rig::new(start, state);
                rig.run_until(&mut rig.syncer(), rng, start + Duration::hours(1));
                assert_eq!(rig.downloads(), [start + Duration::seconds(delay)]);
            }
        }
    }

    #[test]
    fn failure_retries_after_six_hours() {
        let start = datetime!(2026-12-12 09:00 +8);
        let rig = Rig::new(start, succeeded(datetime!(2026-11-03 09:00 +8)));
        *rig.server.lock().unwrap() = MapFetch::new().network_error(TABLE_URL, "斷線");
        let mut syncer = rig.syncer();
        rig.run_until(&mut syncer, LO, start + Duration::hours(13));
        let downloads = rig.downloads();
        assert_eq!(downloads.len(), 3, "{downloads:?}");
        for pair in downloads.windows(2) {
            let gap = pair[1] - pair[0];
            assert!(gap >= Duration::hours(6) && gap < Duration::minutes(363));
        }
        let status = rig.store.status();
        assert_eq!(status.outcome, failed(FailReason::Network));
        assert_eq!(status.last_success, Some(datetime!(2026-11-03 09:00 +8)));

        // 重新啟動也照紀錄檔等待。
        let restarted = Rig::new(rig.now(), load_state(&rig.paths.state));
        let end = rig.now() + Duration::hours(4);
        restarted.run_until(&mut restarted.syncer(), LO, end);
        assert!(restarted.downloads().is_empty());
    }

    /// 當月已成功檢查過，之後手動同步失敗：等待期過後自動再試，成功後當月不再檢查。
    #[test]
    fn manual_failure_is_retried_in_a_checked_month() {
        let now = datetime!(2026-12-12 09:00 +8);
        let rig = Rig::new(now, succeeded(now - Duration::days(2)));
        *rig.server.lock().unwrap() = MapFetch::new().network_error(TABLE_URL, "斷線");
        assert_eq!(rig.sync_now(), failed(FailReason::Network));
        *rig.server.lock().unwrap() = MapFetch::new().ok(TABLE_URL, BUILTIN_JSON);
        rig.run_until(&mut rig.syncer(), LO, now + Duration::days(2));
        let downloads = rig.downloads();
        assert_eq!(downloads.len(), 2, "{downloads:?}");
        assert!(downloads[1] - downloads[0] >= RETRY_GAP);
        assert_eq!(rig.store.status().outcome, Some(Outcome::UpToDate));
    }

    /// 系統時鐘倒退使紀錄或預定時刻落在未來時，仍會檢查。
    #[test]
    fn clock_moved_back_does_not_block_checks() {
        let now = datetime!(2026-12-12 09:00 +8);
        let future = datetime!(2027-03-01 09:00 +8);
        let failed_later = SyncState {
            last_success: None,
            last_attempt: Some(future),
            outcome: failed(FailReason::Network),
        };
        for state in [succeeded(future), failed_later] {
            let rig = Rig::new(now, state);
            rig.run_until(&mut rig.syncer(), LO, now + Duration::minutes(5));
            let downloads = rig.downloads();
            assert_eq!(downloads.len(), 1);
            assert_eq!(
                load_state(&rig.paths.state).last_attempt,
                Some(downloads[0])
            );
        }

        let rig = Rig::new(now, SyncState::default());
        let mut syncer = rig.syncer();
        syncer.tick(&mut Fixed(LO));
        let earlier = now - Duration::hours(3);
        *rig.now.lock().unwrap() = earlier;
        rig.run_until(&mut syncer, LO, earlier + Duration::minutes(5));
        assert_eq!(rig.downloads().len(), 1);
    }

    #[test]
    fn disabled_gate_makes_no_request() {
        let start = datetime!(2026-12-12 09:00 +8);
        let isolated = Gate::Isolated(LocalAppDataMismatch {
            env_value: "a".into(),
            registered: "b".into(),
        });
        for gate in [Gate::Off, isolated] {
            let rig = Rig::new(start, SyncState::default());
            *rig.gate.lock().unwrap() = gate.clone();
            let mut syncer = rig.syncer();
            rig.stop.request_manual();
            rig.run_until(&mut syncer, LO, start + Duration::hours(1));
            assert!(rig.downloads().is_empty(), "{gate:?}");
            assert!(!rig.stop.take_manual(), "旗標留著會讓迴圈空轉");
            {
                let statuses = rig.statuses.lock().unwrap();
                assert_eq!(statuses.len(), 1, "停用時只通知一次");
                assert!(!statuses[0].enabled);
            }
            assert_eq!(
                request_sync("settings", Some(&rig.stop), &gate, false),
                Ok(FetchNowOutcome::Disabled)
            );
            assert!(!rig.stop.take_manual());

            *rig.gate.lock().unwrap() = Gate::Enabled;
            rig.run_until(&mut syncer, LO, rig.now() + Duration::minutes(5));
            assert_eq!(rig.downloads().len(), 1, "重新啟用後補查");
        }
    }

    /// 迴圈讀到停用之後，使用者才啟用抓取並按下按鈕：已回覆開始的要求留到下一次醒來。
    #[test]
    fn request_after_gate_read_is_kept() {
        let now = datetime!(2026-12-12 09:00 +8);
        let rig = Rig::new(now, succeeded(now - Duration::hours(1)));
        *rig.gate.lock().unwrap() = Gate::Off;
        let stop = rig.stop.clone();
        *rig.during_gate.lock().unwrap() = Some(Box::new(move || stop.request_manual()));
        let mut syncer = rig.syncer();
        syncer.tick(&mut Fixed(LO));
        assert!(rig.downloads().is_empty());
        *rig.gate.lock().unwrap() = Gate::Enabled;
        syncer.tick(&mut Fixed(LO));
        assert_eq!(rig.downloads().len(), 1);
    }

    /// 本月已檢查過、迴圈正在睡的時候，按下按鈕就開始。
    #[test]
    fn manual_request_starts_immediately() {
        let now = datetime!(2026-12-12 09:00 +8);
        let rig = Rig::new(now, succeeded(now - Duration::hours(1)));
        let (tx, rx) = std::sync::mpsc::channel();
        *rig.during_download.lock().unwrap() = Some(Box::new(move || tx.send(()).unwrap()));
        thread::scope(|scope| {
            scope.spawn(|| rig.syncer().run(&mut Fixed(LO)));
            let idle = rx.recv_timeout(StdDuration::from_millis(200));
            let reply = request_sync("settings", Some(&rig.stop), &Gate::Enabled, false);
            let started = rx.recv_timeout(StdDuration::from_secs(20));
            rig.stop.request();
            assert!(idle.is_err(), "還沒要求就不檢查");
            assert_eq!(reply, Ok(FetchNowOutcome::Started));
            assert!(started.is_ok(), "應立即開始，不等下一次醒來");
        });

        // 失敗後的等待期也不擋手動。
        let rig = Rig::new(
            now,
            SyncState {
                last_success: None,
                last_attempt: Some(now - Duration::hours(1)),
                outcome: failed(FailReason::Network),
            },
        );
        assert_eq!(rig.sync_now(), Some(Outcome::UpToDate));
        assert_eq!(rig.store.status().last_success, Some(now));
    }

    #[test]
    fn running_request_is_absorbed() {
        let now = datetime!(2026-12-12 09:00 +8);
        let rig = Rig::new(now, succeeded(now));
        assert_eq!(
            request_sync("settings", Some(&rig.stop), &Gate::Enabled, true),
            Ok(FetchNowOutcome::AlreadyRunning)
        );
        assert!(!rig.stop.take_manual(), "進行中時不設旗標");

        // 指令看到「沒有進行中」之後檢查剛好開始：旗標在途中才設下。
        let stop = Arc::clone(&rig.stop);
        *rig.during_download.lock().unwrap() = Some(Box::new(move || stop.request_manual()));
        rig.stop.request_manual();
        rig.run_until(&mut rig.syncer(), LO, now + Duration::minutes(10));
        assert_eq!(rig.downloads(), [now]);
    }

    #[test]
    fn only_settings_window_can_request() {
        let rig = Rig::new(datetime!(2026-12-12 09:00 +8), SyncState::default());
        for label in [
            "",
            "settings2",
            "w-clock",
            "w-custom1",
            "wallpaper-renderer-3",
        ] {
            assert!(request_sync(label, Some(&rig.stop), &Gate::Enabled, false).is_err());
            assert!(!rig.stop.take_manual(), "{label}");
            assert!(status_for(label, Some(&rig.store)).is_err(), "{label}");
        }
        assert_eq!(
            status_for("settings", Some(&rig.store)),
            Ok(rig.store.status())
        );
        assert_eq!(status_for("settings", None), Err(NOT_READY.into()));
        assert_eq!(
            request_sync("settings", None, &Gate::Enabled, false),
            Err(NOT_RUNNING.into())
        );
    }

    #[test]
    fn adoption_order_is_file_memory_event_wake() {
        let now = datetime!(2026-12-12 09:00 +8);
        let rig = Rig::new(now, SyncState::default());
        let old = builtin_table().revision;
        assert_eq!(
            serde_json::to_value(rig.store.table_reply()).unwrap(),
            json!({ "revision": old, "table": null })
        );
        let root = newer_than_builtin();
        rig.serve(&root);
        let markets = vec!["TYO".to_owned(), "HKG".to_owned()];
        assert_eq!(rig.sync_now(), Some(Outcome::Updated { markets }));
        let seen = |what, file_revision, memory_revision| Seen {
            what,
            file_revision,
            memory_revision,
        };
        assert_eq!(
            *rig.seen.lock().unwrap(),
            [
                seen("事件", old, old),
                seen("事件", old + 1, old + 1),
                seen("喚醒桌布", old + 1, old + 1),
            ]
        );
        assert_eq!(
            serde_json::to_value(&*rig.statuses.lock().unwrap()).unwrap(),
            json!([
                { "running": true, "enabled": true, "revision": old,
                  "last_success": null, "outcome": null },
                { "running": false, "enabled": true, "revision": old + 1,
                  "last_success": "2026-12-12T01:00:00Z",
                  "outcome": { "kind": "updated", "markets": ["TYO", "HKG"] } },
            ])
        );
        assert_eq!(
            serde_json::to_value(rig.store.table_reply()).unwrap(),
            json!({
                "revision": old + 1,
                "table": {
                    "holidays": root["holidays"],
                    "holidaySources": root["holidaySources"],
                },
            })
        );

        // 再檢查一次沒有新版：不喚醒桌布。
        rig.seen.lock().unwrap().clear();
        assert_eq!(rig.sync_now(), Some(Outcome::UpToDate));
        let events: Vec<_> = rig.seen.lock().unwrap().iter().map(|s| s.what).collect();
        assert_eq!(events, ["事件", "事件"]);
    }

    /// 只改出處說明：照樣採用並重畫，結果是已是最新。
    #[test]
    fn source_only_change_is_adopted_as_up_to_date() {
        let rig = Rig::new(datetime!(2026-12-12 09:00 +8), SyncState::default());
        let mut root: Value = serde_json::from_str(BUILTIN_JSON).unwrap();
        root["revision"] = json!(builtin_table().revision + 1);
        root["holidaySources"]["new"] = json!({ "title": "新出處" });
        rig.serve(&root);
        assert_eq!(rig.sync_now(), Some(Outcome::UpToDate));
        assert!(load_active(&rig.paths.table).synced);
        assert!(rig.store.table_reply().table.is_some());
        assert_eq!(rig.seen.lock().unwrap().last().unwrap().what, "喚醒桌布");
    }

    #[test]
    fn failures_keep_the_current_table_and_report_the_reason() {
        let now = datetime!(2026-12-12 09:00 +8);
        let last = datetime!(2026-12-01 09:00 +8);
        let mut oversized = bytes(&newer_than_builtin());
        oversized.resize(MAX_TABLE_BYTES + 1, b' ');
        let ok = |body: &[u8]| MapFetch::new().ok_bytes(TABLE_URL, body);
        let status = |code| MapFetch::new().status(TABLE_URL, code);
        for (server, reason) in [
            (
                MapFetch::new().network_error(TABLE_URL, "斷線"),
                FailReason::Network,
            ),
            (status(404), FailReason::Network),
            (status(204), FailReason::Network),
            (ok(b"<html>"), FailReason::Invalid),
            (ok(&oversized), FailReason::Invalid),
            (ok(br#"{"schema":2}"#), FailReason::NeedsUpdate),
        ] {
            let rig = Rig::new(now, succeeded(last));
            *rig.server.lock().unwrap() = server;
            assert_eq!(rig.sync_now(), failed(reason));
            let status = rig.store.status();
            assert!(!status.running);
            assert_eq!(status.last_success, Some(last));
            let saved = load_state(&rig.paths.state);
            assert_eq!(saved.last_attempt, Some(now), "手動失敗也算一次嘗試");
            assert_eq!(saved.outcome, failed(reason));
            assert!(!rig.paths.table.exists());
            assert!(rig.store.table_reply().table.is_none());
        }

        // 檢查途中 panic 也要收尾。
        let rig = Rig::new(now, succeeded(last));
        *rig.during_download.lock().unwrap() = Some(Box::new(|| panic!("注入的 panic")));
        assert_eq!(rig.sync_now(), failed(FailReason::Invalid));
        assert!(!rig.store.status().running);
    }

    /// 同步檔存不進去時記憶體也不換，重新啟動前後才會一致。
    #[test]
    fn unsaved_table_is_not_adopted() {
        let rig = Rig::new(datetime!(2026-12-12 09:00 +8), SyncState::default());
        rig.serve(&newer_than_builtin());
        std::fs::create_dir(&rig.paths.table).unwrap();
        assert_eq!(rig.sync_now(), failed(FailReason::Save));
        assert_eq!(
            serde_json::to_value(FailReason::Save).unwrap(),
            json!("save")
        );
        assert!(rig.store.table_reply().table.is_none());
        assert_eq!(rig.store.status().last_success, None);
        assert_eq!(rig.seen.lock().unwrap().last().unwrap().what, "事件");
    }

    /// 「今年」以台北時間算：台北已是 2027 年時，發布檔可以不含 2026 年。
    #[test]
    fn this_year_follows_taipei_time() {
        let mut root = newer_than_builtin();
        let years = root["holidays"]["HKG"].as_object_mut().unwrap();
        years.remove("2026").expect("內建表應含 2026 年");
        for (now, adopted) in [
            (datetime!(2026-12-31 23:59 +8), false),
            (datetime!(2026-12-31 16:00 UTC), true),
        ] {
            let rig = Rig::new(now, SyncState::default());
            rig.serve(&root);
            rig.sync_now();
            assert_eq!(load_active(&rig.paths.table).synced, adopted, "{now}");
        }
    }

    #[test]
    fn stop_prevents_writes_and_events() {
        let now = datetime!(2026-12-12 09:00 +8);
        let before = succeeded(datetime!(2026-11-12 09:00 +8));
        let newer = bytes(&newer_than_builtin());
        for server in [
            MapFetch::new().ok_bytes(TABLE_URL, &newer),
            MapFetch::new().network_error(TABLE_URL, "斷線"),
        ] {
            let rig = Rig::new(now, before.clone());
            *rig.server.lock().unwrap() = server;
            let stop = Arc::clone(&rig.stop);
            *rig.during_download.lock().unwrap() = Some(Box::new(move || stop.request()));
            rig.stop.request_manual();
            rig.syncer().tick(&mut Fixed(LO));
            assert_eq!(rig.downloads().len(), 1);
            assert!(!rig.paths.table.exists(), "停止後不寫同步檔");
            assert_eq!(load_state(&rig.paths.state), before, "停止後不寫檢查紀錄");
            assert!(rig.store.table_reply().table.is_none());
            let seen = rig.seen.lock().unwrap();
            assert_eq!(seen.len(), 1, "只有停止前的開始事件：{seen:?}");
        }

        // 醒來途中要求停止：閘門變化也不通知。
        let rig = Rig::new(now, before);
        let stop = Arc::clone(&rig.stop);
        *rig.during_gate.lock().unwrap() = Some(Box::new(move || stop.request()));
        *rig.gate.lock().unwrap() = Gate::Off;
        rig.syncer().run(&mut Fixed(LO));
        assert!(rig.seen.lock().unwrap().is_empty());
    }

    /// 三條結束路徑都要求停止，狀態在建立小工具之前登記（需要 `AppHandle`，以原始碼核對）。
    #[test]
    fn exit_paths_and_registration_are_wired() {
        let section = |src: &str, from: &str, to: &str| {
            let src = src.replace("\r\n", "\n");
            let start = src.find(from).unwrap_or_else(|| panic!("找不到 {from}"));
            let end = src[start..]
                .find(to)
                .unwrap_or_else(|| panic!("找不到 {to}"));
            src[start..start + end].to_owned()
        };
        let main = include_str!("main.rs");
        let tray_quit = section(
            include_str!("tray.rs"),
            "crate::updater::claim_tray_quit()",
            "try_state::<crate::wallpaper_coordinator::CoordinatorHandle>",
        );
        let update_exit = section(
            include_str!("updater/exit.rs"),
            "pub fn prepare_exit_for_update(",
            "run_exit_for_update(&steps",
        );
        let loop_exit = section(main, "tauri::RunEvent::Exit => {", "_ => {}");
        for (name, body) in [
            ("系統匣結束", tray_quit),
            ("因更新結束", update_exit),
            ("事件迴圈結束", loop_exit),
        ] {
            assert!(
                body.contains("holiday_sync::request_stop_app(app);"),
                "{name}"
            );
        }
        let before_widgets = section(
            main,
            "fn build_ui(handle: &tauri::AppHandle",
            "widgets::sync_widget_windows(handle);",
        );
        assert!(before_widgets.contains("holiday_sync::register(handle);"));
    }
}
