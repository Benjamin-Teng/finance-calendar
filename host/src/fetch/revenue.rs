//! 上市公司月營收（MOPS 彙總頁 `t21sc03`）。**宿主獨有**，Python 版沒有這個來源
//! （openspec change `dynamic-event-types-and-revenue` 的 design D1–D4）。
//!
//! # 來源
//!
//! `https://mopsov.twse.com.tw/nas/t21/sii/t21sc03_<民國年>_<月>_<0｜1>.html`：`0` 是國內公司、`1` 是 KY 股等外國公司，
//! 兩頁公司不重疊、格式相同。靜態 HTML、Big5、單位千元、月份不補零。
//! 欄序：代號、名稱、當月、上月、去年當月、上月比較%、去年同月%、當月累計、去年累計、前期比較%、備註。
//! 尚無公司公布時回 200，標題仍寫明年月、內文是「查無資料」。上月或去年同月為 0 時增減率是空白；營收可以是 0 或負數。
//!
//! # 目標月份與頁面驗證（D2）
//!
//! 抓台北今天的上一個月，依序抓兩頁再合併；任一頁失敗就是整個來源失敗：`checked` 只有一個，收半套結果會讓下一輪把缺的
//! 那頁誤標成今天才公布。每一頁都必須有該月份的標題，且至少解析出一家公司或寫明「查無資料」，否則當成來源失敗
//! （改版、被導向錯誤頁）。增減率照抄來源欄位，不自行重算。
//!
//! # 首次抓到日（D3）
//!
//! 頁面沒有各公司的公布日，只能以「這一輪才出現」推定。能確定昨天以前還沒公布時才標今天，條件見 [`merge`]；
//! 不確定就是 `None`，由前端不標日期。標過的日期之後不再改變。
//!
//! # 失敗（D4）
//!
//! 失敗時整鍵沿用上一份輸出、`checked` 不動（隔太久才恢復的那一輪因此不會誤標日期），`errors` 多一筆 [`ERR_PREFIX`]。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::clock::Clock;
use super::conference::{month_params, mops_rows};
use super::dates::iso_date;
use super::http::{get_ok, Fetch};
use super::outcome::{guarded, SourceOutcome};
use super::output::PreviousOutput;
use crate::desktop::codepage::decode_cp950;

/// 失敗訊息的前綴。
pub const ERR_PREFIX: &str = "月營收來源失敗：";

/// 輸出的 `revenue` 鍵。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Revenue {
    /// 營收月份 `YYYY-MM`。
    pub ym: String,
    /// 上次成功抓取的台北日期。
    pub checked: String,
    /// 上次成功那一輪的市值前百大代號；判斷公司是否「剛進榜」用。不能改看輸出的 `top100`：名單更新而這個來源
    /// 失敗的那一輪，`top100` 已含新進榜公司，下一輪會把它誤標成今天公布。
    pub ranked: Vec<String>,
    /// 依市值名單順序；不在名單內的依代號接在後面。
    pub items: Vec<RevenueItem>,
}

/// 一家公司的當月營收。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RevenueItem {
    pub code: String,
    pub name: String,
    /// 當月營收（千元）。
    pub revenue: i64,
    /// 月增率（%）；來源空白＝`null`。
    pub mom: Option<f64>,
    /// 年增率（%）；來源空白＝`null`。
    pub yoy: Option<f64>,
    /// 首次抓到的台北日期；公布日不明＝`null`。
    pub seen: Option<String>,
}

/// 要抓的兩頁（網址結尾的代碼）：國內公司、外國公司。
const PAGE_KINDS: [u8; 2] = [0, 1];

/// 頁面上的一列，還沒有首次抓到日。
#[derive(Debug, PartialEq)]
struct PageRow {
    name: String,
    revenue: i64,
    mom: Option<f64>,
    yoy: Option<f64>,
}

/// 上一份輸出的月營收；形狀不符視為沒有。
fn previous(prev: &PreviousOutput) -> Option<Revenue> {
    prev.get("revenue")
}

/// 由組裝端呼叫：[`run`] 加上 panic 隔離。`top100` 是本輪的市值前百大名單（抓取失敗時為沿用的舊名單）。
pub async fn run_guarded<F: Fetch>(
    fetch: &F,
    clock: &Clock,
    prev: &PreviousOutput,
    top100: &[String],
) -> SourceOutcome<Option<Revenue>> {
    guarded(ERR_PREFIX, previous(prev), run(fetch, clock, prev, top100)).await
}

async fn run<F: Fetch>(
    fetch: &F,
    clock: &Clock,
    prev: &PreviousOutput,
    top100: &[String],
) -> SourceOutcome<Option<Revenue>> {
    let old = previous(prev);
    match fetch_revenue(fetch, clock, old.as_ref(), top100).await {
        Ok(revenue) => SourceOutcome::new(Some(revenue), true),
        Err(e) => {
            let mut out = SourceOutcome::new(old, false);
            out.errors.push(format!("{ERR_PREFIX}{e}"));
            out.logs.push("[月營收] 本輪失敗，沿用上次資料".to_string());
            out
        }
    }
}

async fn fetch_revenue<F: Fetch>(
    fetch: &F,
    clock: &Clock,
    old: Option<&Revenue>,
    top100: &[String],
) -> Result<Revenue, String> {
    if top100.is_empty() {
        return Err("無市值前百大名單可篩".to_string());
    }
    let today = clock.tpe_date();
    let (roc_year, month) = month_params(today.year(), u8::from(today.month()), -1);
    let mut rows = HashMap::new();
    for kind in PAGE_KINDS {
        let body = get_ok(fetch, &page_url(roc_year, month, kind))
            .await
            .map_err(|e| e.to_string())?;
        let html = decode_cp950(&body).map_err(|e| format!("Big5 解碼失敗：{e}"))?;
        rows.extend(parse_page(&html, roc_year, month)?);
    }

    let yesterday = today.previous_day().map(iso_date);
    Ok(merge(
        rows,
        old,
        top100,
        format!("{}-{month:02}", roc_year + 1911),
        iso_date(today),
        yesterday.as_deref(),
    ))
}

fn page_url(roc_year: i32, month: i32, kind: u8) -> String {
    format!("https://mopsov.twse.com.tw/nas/t21/sii/t21sc03_{roc_year}_{month}_{kind}.html")
}

/// 驗證頁面並取出各公司（以代號為鍵）。欄位不足或營收不是整數的列略過。
fn parse_page(html: &str, roc_year: i32, month: i32) -> Result<HashMap<String, PageRow>, String> {
    if !html.contains(&format!("{roc_year}年{month}月份")) {
        return Err(format!("回應不是 {roc_year} 年 {month} 月的營收頁"));
    }
    let rows: HashMap<String, PageRow> = mops_rows(html)?
        .into_iter()
        .filter_map(|cells| {
            let [code, name, revenue, _, _, mom, yoy, ..] = cells.as_slice() else {
                return None;
            };
            let row = PageRow {
                name: name.clone(),
                revenue: without_commas(revenue).parse().ok()?,
                mom: percent(mom),
                yoy: percent(yoy),
            };
            Some((code.clone(), row))
        })
        .collect();
    if rows.is_empty() && !html.contains("查無資料") {
        return Err("頁面沒有任何公司（版面可能改了）".to_string());
    }
    Ok(rows)
}

fn without_commas(cell: &str) -> String {
    cell.replace(',', "")
}

/// 增減率欄位；空白或不是數字＝`None`。
fn percent(cell: &str) -> Option<f64> {
    without_commas(cell)
        .parse()
        .ok()
        .filter(|v: &f64| v.is_finite())
}

/// 合併本輪頁面與上一份輸出，決定收錄哪些公司與各自的首次抓到日（D3）。
///
/// 收錄＝本輪名單內的公司，加上同月份先前已收錄的公司（名單進出不影響它的日期）。先前已收錄的沿用舊日期、數字以本輪
/// 為準，本輪頁面沒有它就保留舊列。新收錄的公司，下列全部成立才標今天：上次成功抓的是同一個月份、那次是今天或昨天、
/// 當時它已在名單內。
fn merge(
    mut rows: HashMap<String, PageRow>,
    old: Option<&Revenue>,
    top100: &[String],
    ym: String,
    today: String,
    yesterday: Option<&str>,
) -> Revenue {
    let old = old.filter(|o| o.ym == ym);
    let old_items: &[RevenueItem] = old.map_or(&[], |o| &o.items);
    let recently_checked =
        old.filter(|o| o.checked == today || Some(o.checked.as_str()) == yesterday);

    let mut unranked: Vec<&String> = old_items
        .iter()
        .map(|i| &i.code)
        .filter(|c| !top100.contains(c))
        .collect();
    unranked.sort();

    let items = top100
        .iter()
        .chain(unranked)
        .filter_map(|code| {
            let old_item = old_items.iter().find(|i| i.code == *code);
            let Some(row) = rows.remove(code) else {
                return old_item.cloned();
            };
            let seen = match old_item {
                Some(item) => item.seen.clone(),
                None => recently_checked
                    .filter(|o| o.ranked.contains(code))
                    .map(|_| today.clone()),
            };
            Some(RevenueItem {
                code: code.clone(),
                name: row.name,
                revenue: row.revenue,
                mom: row.mom,
                yoy: row.yoy,
                seen,
            })
        })
        .collect();
    Revenue {
        ym,
        checked: today,
        ranked: top100.to_vec(),
        items,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::codepage::encode_cp950;
    use crate::fetch::test_util::{block_on, MapFetch, PanicFetch};
    use serde_json::json;
    use time::macros::{datetime, time};
    use time::{Date, PrimitiveDateTime};

    const URL_NOV: &str = "https://mopsov.twse.com.tw/nas/t21/sii/t21sc03_115_11_0.html";
    const URL_DEC: &str = "https://mopsov.twse.com.tw/nas/t21/sii/t21sc03_115_12_0.html";
    const URL_NOV_KY: &str = "https://mopsov.twse.com.tw/nas/t21/sii/t21sc03_115_11_1.html";
    const URL_DEC_KY: &str = "https://mopsov.twse.com.tw/nas/t21/sii/t21sc03_115_12_1.html";
    const NOV_PAGE: &[u8] = include_bytes!("../../tests/fixtures/revenue/t21sc03_115_11_0.html");
    const NOV_KY_PAGE: &[u8] = include_bytes!("../../tests/fixtures/revenue/t21sc03_115_11_1.html");
    const NO_DATA_PAGE: &[u8] =
        include_bytes!("../../tests/fixtures/revenue/t21sc03_115_12_0.html");

    fn clock_at(date: Date) -> Clock {
        let local = PrimitiveDateTime::new(date, time!(18:00));
        Clock::new(local.assume_offset(crate::fetch::clock::TPE_OFFSET), local)
    }

    fn dec(day: u8) -> Clock {
        clock_at(Date::from_calendar_date(2026, time::Month::December, day).unwrap())
    }

    fn codes(v: &[&str]) -> Vec<String> {
        v.iter().map(|c| c.to_string()).collect()
    }

    /// 115 年 11 月的營收頁，列出這些公司；營收一律 1,000 千元、月增 1、年增 2。
    fn nov_page(companies: &[&str]) -> Vec<u8> {
        let rows: String = companies
            .iter()
            .map(|c| tr(c, "1,000", "1.00", "2.00"))
            .collect();
        page_with(&rows)
    }

    fn tr(code: &str, revenue: &str, mom: &str, yoy: &str) -> String {
        format!(
            "<tr align=right><td align=center>{code}</td><td>公司{code}</td><td nowrap>  {revenue}</td>\
             <td>1</td><td>1</td><td nowrap>  {mom}</td><Td nowrap>  {yoy}</td><td>1</td></tr>"
        )
    }

    fn page_with(rows: &str) -> Vec<u8> {
        encode_cp950(&format!(
            "<b>上市公司115年11月份(累計與當月)營業收入統計表</b><table>{rows}</table>"
        ))
    }

    /// 115 年 11 月尚無公司公布的頁。
    fn nov_no_data_page() -> Vec<u8> {
        encode_cp950("上市公司115年11月份營業收入統計表<h3>查無資料</h3>")
    }

    /// 國內頁是 `page`、外國頁查無資料的一輪。
    fn run_page(
        page: &[u8],
        clock: &Clock,
        prev: &PreviousOutput,
        top100: &[&str],
    ) -> SourceOutcome<Option<Revenue>> {
        run_pages(page, &nov_no_data_page(), clock, prev, top100)
    }

    fn run_pages(
        domestic: &[u8],
        foreign: &[u8],
        clock: &Clock,
        prev: &PreviousOutput,
        top100: &[&str],
    ) -> SourceOutcome<Option<Revenue>> {
        let fetch = MapFetch::new()
            .ok_bytes(URL_NOV, domestic)
            .ok_bytes(URL_NOV_KY, foreign);
        block_on(run(&fetch, clock, prev, &codes(top100)))
    }

    /// 12 月兩頁都查無資料的來源。
    fn dec_without_data() -> MapFetch {
        MapFetch::new()
            .ok_bytes(URL_DEC, NO_DATA_PAGE)
            .ok_bytes(URL_DEC_KY, NO_DATA_PAGE)
    }

    /// 成功的一輪：列出 `companies`、名單是 `top100`。
    fn round(day: u8, prev: &PreviousOutput, companies: &[&str], top100: &[&str]) -> Revenue {
        let out = run_page(&nov_page(companies), &dec(day), prev, top100);
        assert!(out.fresh && out.errors.is_empty(), "{:?}", out.errors);
        out.value.expect("成功的一輪有值")
    }

    /// 來源連線失敗的一輪，回傳它寫出的上一份輸出。
    fn failed_round(day: u8, prev: &PreviousOutput, top100: &[&str]) -> PreviousOutput {
        let fetch = MapFetch::new().network_error(URL_NOV, "斷線");
        let out = block_on(run(&fetch, &dec(day), prev, &codes(top100)));
        assert!(!out.fresh);
        as_previous(&out.value.expect("有舊值可沿用"))
    }

    /// 寫成 JSON 再讀回，與正式流程相同。
    fn as_previous(revenue: &Revenue) -> PreviousOutput {
        PreviousOutput::from_value(json!({ "revenue": revenue }))
    }

    fn none() -> PreviousOutput {
        PreviousOutput::default()
    }

    fn seen<'a>(revenue: &'a Revenue, code: &str) -> Option<&'a str> {
        revenue
            .items
            .iter()
            .find(|i| i.code == code)
            .unwrap_or_else(|| panic!("沒有收錄 {code}"))
            .seen
            .as_deref()
    }

    fn item_codes(revenue: &Revenue) -> Vec<&str> {
        revenue.items.iter().map(|i| i.code.as_str()).collect()
    }

    // ───── 頁面解析 ─────

    #[test]
    fn parses_recorded_page() {
        let out = run_page(
            NOV_PAGE,
            &dec(12),
            &none(),
            &["2330", "2317", "6901", "6919"],
        );
        assert!(out.fresh && out.errors.is_empty() && out.logs.is_empty());
        let item = |code: &str, name: &str, revenue, mom, yoy| RevenueItem {
            code: code.into(),
            name: name.into(),
            revenue,
            mom,
            yoy,
            seen: None,
        };
        assert_eq!(
            out.value,
            Some(Revenue {
                ym: "2026-11".into(),
                checked: "2026-12-12".into(),
                ranked: codes(&["2330", "2317", "6901", "6919"]),
                items: vec![
                    item("2330", "台積電", 561_906_541, Some(-4.25), Some(63.52)),
                    item("2317", "鴻海", 1_260_797_140, Some(-3.41), Some(49.33)),
                    item("6901", "鑽石投資", -1_103_655, Some(-60.01), Some(-3296.59)),
                    item("6919", "康霈*", 0, None, Some(-100.0)),
                ],
            })
        );
    }

    #[test]
    fn blank_yoy_is_null() {
        let out = run_page(NOV_PAGE, &dec(12), &none(), &["6838"]);
        let items = out.value.unwrap().items;
        assert_eq!((items[0].revenue, items[0].yoy), (87, None));
        // 輸出的是 null，不是省略或 0。
        let v = serde_json::to_value(&items[0]).unwrap();
        assert!(v["yoy"].is_null() && v["mom"].is_null() && v["seen"].is_null());
        assert_eq!(v.as_object().unwrap().len(), 6);
    }

    #[test]
    fn keeps_only_ranked_or_already_listed_companies() {
        let old = round(10, &none(), &["1101", "2330"], &["1101", "2330"]);
        let got = round(
            11,
            &as_previous(&old),
            &["1101", "2317", "2330", "9999"],
            &["2330", "2317"],
        );
        // 名單順序在前，名單外的舊公司接在後面；從未進榜的 9999 不收。
        assert_eq!(item_codes(&got), ["2330", "2317", "1101"]);
    }

    #[test]
    fn merges_domestic_and_foreign_pages() {
        let out = run_pages(
            NOV_PAGE,
            NOV_KY_PAGE,
            &dec(12),
            &none(),
            &["2330", "3661", "2317", "5871"],
        );
        assert!(out.fresh && out.errors.is_empty());
        let got = out.value.unwrap();
        // 依名單順序排，不是先國內再外國。
        assert_eq!(item_codes(&got), ["2330", "3661", "2317", "5871"]);
        assert_eq!(got.items[1].name, "世芯-KY");
        assert_eq!(
            (got.items[1].revenue, got.items[1].mom, got.items[1].yoy),
            (10_544_618, Some(2.77), Some(520.88))
        );
    }

    #[test]
    fn one_page_without_data_does_not_hide_the_other() {
        let no_data = nov_no_data_page();
        for (domestic, foreign, want) in [
            (NOV_PAGE, no_data.as_slice(), "2330"),
            (no_data.as_slice(), NOV_KY_PAGE, "3661"),
        ] {
            let out = run_pages(domestic, foreign, &dec(2), &none(), &["2330", "3661"]);
            assert!(out.fresh && out.errors.is_empty());
            assert_eq!(item_codes(&out.value.unwrap()), [want]);
        }
    }

    #[test]
    fn rows_with_missing_cells_or_a_non_integer_revenue_are_skipped() {
        let rows = [
            "<tr><td>2317</td><td>鴻海</td><td>5</td></tr>".to_string(),
            tr("2454", "-", "1.00", "2.00"),
            tr("2330", "1,000", "n/a", "2.00"),
        ]
        .concat();
        let out = run_page(
            &page_with(&rows),
            &dec(12),
            &none(),
            &["2317", "2454", "2330"],
        );
        let got = out.value.unwrap();
        assert_eq!(item_codes(&got), ["2330"]);
        assert_eq!((got.items[0].mom, got.items[0].yoy), (None, Some(2.0)));
    }

    #[test]
    fn january_targets_previous_december() {
        let fetch = dec_without_data();
        let clock = clock_at(time::macros::date!(2027 - 01 - 05));
        let out = block_on(run(&fetch, &clock, &none(), &codes(&["2330"])));
        assert_eq!(fetch.requests(), [URL_DEC, URL_DEC_KY]);
        assert_eq!(out.value.unwrap().ym, "2026-12");
    }

    #[test]
    fn the_target_month_follows_the_taipei_date() {
        // 台北 1/1 00:30，本機（UTC）還在 12/31。
        let clock = Clock::new(
            datetime!(2027-01-01 00:30:00 +8),
            datetime!(2026-12-31 16:30:00),
        );
        let fetch = dec_without_data();
        let out = block_on(run(&fetch, &clock, &none(), &codes(&["2330"])));
        assert_eq!(out.value.unwrap().checked, "2027-01-01");
    }

    #[test]
    fn no_data_page_is_success_with_empty_items() {
        let fetch = dec_without_data();
        let clock = clock_at(time::macros::date!(2027 - 01 - 01));
        // 上個月的資料不帶進新月份。
        let old = round(31, &none(), &["2330"], &["2330"]);
        let out = block_on(run(&fetch, &clock, &as_previous(&old), &codes(&["2330"])));
        assert!(out.fresh && out.errors.is_empty());
        assert_eq!(
            out.value,
            Some(Revenue {
                ym: "2026-12".into(),
                checked: "2027-01-01".into(),
                ranked: codes(&["2330"]),
                items: vec![],
            })
        );
    }

    // ───── 首次抓到日 ─────

    #[test]
    fn new_company_after_yesterday_is_dated_today() {
        let top = ["2330", "2317"];
        let day9 = round(9, &none(), &["2317"], &top);
        let day10 = round(10, &as_previous(&day9), &["2317", "2330"], &top);
        assert_eq!(seen(&day10, "2330"), Some("2026-12-10"));
        assert_eq!(seen(&day10, "2317"), None, "昨天就有的公司不補日期");
        // 同一天重跑結果不變，隔天仍是同一個日期。
        let again = round(10, &as_previous(&day10), &["2317", "2330"], &top);
        assert_eq!(again, day10);
        let day11 = round(11, &as_previous(&again), &["2317", "2330"], &top);
        assert_eq!(seen(&day11, "2330"), Some("2026-12-10"));
    }

    #[test]
    fn new_company_later_the_same_day_is_dated_today() {
        let morning = round(10, &none(), &["2317"], &["2330", "2317"]);
        let evening = round(
            10,
            &as_previous(&morning),
            &["2317", "2330"],
            &["2330", "2317"],
        );
        assert_eq!(seen(&evening, "2330"), Some("2026-12-10"));
    }

    #[test]
    fn first_company_after_a_no_data_round_is_dated_today() {
        // 12/1 還沒有公司公布（查無資料），12/2 第一家出現。
        let day1 = run_page(&nov_no_data_page(), &dec(1), &none(), &["2330"]);
        let day2 = round(2, &as_previous(&day1.value.unwrap()), &["2330"], &["2330"]);
        assert_eq!(seen(&day2, "2330"), Some("2026-12-02"));
    }

    #[test]
    fn first_install_is_undated() {
        let got = round(10, &none(), &["2317", "2330"], &["2330", "2317"]);
        assert_eq!(item_codes(&got), ["2330", "2317"]);
        assert!(got.items.iter().all(|i| i.seen.is_none()));
    }

    #[test]
    fn first_round_of_a_new_month_is_undated() {
        // 昨天（11/30）抓的是 10 月營收，今天（12/1）第一次看 11 月就已經有公司：不知道何時公布。
        let old = Revenue {
            ym: "2026-10".into(),
            checked: "2026-11-30".into(),
            ranked: codes(&["2330"]),
            items: vec![],
        };
        let got = round(1, &as_previous(&old), &["2330"], &["2330"]);
        assert_eq!(seen(&got, "2330"), None);
    }

    #[test]
    fn gap_of_days_is_undated() {
        let top = ["2330", "2317", "2454"];
        let day6 = round(6, &none(), &["2317"], &top);
        let day7 = round(7, &as_previous(&day6), &["2317", "2454"], &top);
        // 停用到 12/10 才恢復：上次成功是三天前。
        let day10 = round(10, &as_previous(&day7), &["2317", "2454", "2330"], &top);
        assert_eq!(seen(&day10, "2330"), None);
        assert_eq!(seen(&day10, "2454"), Some("2026-12-07"), "舊日期不變");
        // 前天也算太久：只認今天或昨天。
        let day9 = round(9, &as_previous(&day7), &["2317", "2454", "2330"], &top);
        assert_eq!(seen(&day9, "2330"), None);
    }

    #[test]
    fn failed_rounds_do_not_count_as_checked() {
        let top = ["2330", "2317"];
        let day7 = round(7, &none(), &["2317"], &top);
        let day8 = failed_round(8, &as_previous(&day7), &top);
        let day9 = failed_round(9, &day8, &top);
        let day10 = round(10, &day9, &["2317", "2330"], &top);
        assert_eq!(seen(&day10, "2330"), None);
    }

    #[test]
    fn newly_ranked_company_is_undated() {
        let day9 = round(9, &none(), &["2317", "2330"], &["2317"]);
        let day10 = round(
            10,
            &as_previous(&day9),
            &["2317", "2330"],
            &["2330", "2317"],
        );
        assert_eq!(seen(&day10, "2330"), None);
    }

    #[test]
    fn ranked_during_a_failed_round_is_undated() {
        let day9 = round(9, &none(), &["2317", "2330"], &["2317"]);
        // 12/10 早上 2330 進榜、但營收來源失敗；晚上恢復。
        let morning = failed_round(10, &as_previous(&day9), &["2330", "2317"]);
        let evening = round(10, &morning, &["2317", "2330"], &["2330", "2317"]);
        assert_eq!(seen(&evening, "2330"), None);
    }

    #[test]
    fn company_leaving_top100_keeps_seen() {
        let day9 = round(9, &none(), &["2317"], &["2330", "2317"]);
        let day10 = round(
            10,
            &as_previous(&day9),
            &["2317", "2330"],
            &["2330", "2317"],
        );
        let out_of_list = round(11, &as_previous(&day10), &["2317", "2330"], &["2317"]);
        assert_eq!(seen(&out_of_list, "2330"), Some("2026-12-10"));
        // 再回到名單仍是原日期。
        let back = round(
            12,
            &as_previous(&out_of_list),
            &["2317", "2330"],
            &["2330", "2317"],
        );
        assert_eq!(seen(&back, "2330"), Some("2026-12-10"));
    }

    #[test]
    fn listed_companies_take_the_new_figures_and_survive_a_page_without_them() {
        let top = ["2330", "2317"];
        let old = round(9, &none(), &["2317", "2330"], &top);
        let page = page_with(&tr("2330", "2,000", "3.00", "4.00"));
        let got = run_page(&page, &dec(10), &as_previous(&old), &top)
            .value
            .unwrap();
        assert_eq!(item_codes(&got), ["2330", "2317"]);
        assert_eq!((got.items[0].revenue, got.items[0].mom), (2000, Some(3.0)));
        assert_eq!(got.items[1], old.items[1], "本輪頁面沒有的公司保留舊列");
    }

    // ───── 失敗沿用 ─────

    /// 一份有標日期的舊值。
    fn old_value() -> Revenue {
        let day9 = round(9, &none(), &["2317"], &["2330", "2317"]);
        round(
            10,
            &as_previous(&day9),
            &["2317", "2330"],
            &["2330", "2317"],
        )
    }

    fn assert_kept(out: &SourceOutcome<Option<Revenue>>, old: &Revenue, reason: &str) {
        assert_eq!(out.value.as_ref(), Some(old));
        assert!(!out.fresh);
        assert_eq!(out.errors, [format!("月營收來源失敗：{reason}")]);
        assert_eq!(out.logs, ["[月營收] 本輪失敗，沿用上次資料"]);
    }

    #[test]
    fn connection_failure_keeps_previous() {
        let old = old_value();
        let top = codes(&["2330"]);
        let fetch = MapFetch::new().network_error(URL_NOV, "斷線");
        let out = block_on(run(&fetch, &dec(11), &as_previous(&old), &top));
        assert_kept(&out, &old, "斷線");
        let fetch = MapFetch::new().status(URL_NOV, 404);
        let out = block_on(run(&fetch, &dec(11), &as_previous(&old), &top));
        assert_kept(&out, &old, "HTTP Error 404: Not Found");
        // 沒有舊值：整鍵省略。
        assert_eq!(block_on(run(&fetch, &dec(11), &none(), &top)).value, None);
    }

    #[test]
    fn wrong_page_is_a_failure() {
        let old = old_value();
        let prev = as_previous(&old);
        // 12 月的頁（含「查無資料」）、與營收無關的頁：標題都不是 11 月。
        for page in [NO_DATA_PAGE, b"<html>error</html>".as_slice()] {
            let out = run_page(page, &dec(11), &prev, &["2330"]);
            assert_kept(&out, &old, "回應不是 115 年 11 月的營收頁");
        }
        // 標題對，但一家公司都解析不出來、也沒說查無資料。
        let out = run_page(&page_with(""), &dec(11), &prev, &["2330"]);
        assert_kept(&out, &old, "頁面沒有任何公司（版面可能改了）");
    }

    #[test]
    fn foreign_page_failure_keeps_previous() {
        let old = old_value();
        let prev = as_previous(&old);
        let top = codes(&["2330", "3661"]);
        // 國內頁正常，外國頁斷線或不是營收頁：不收半套結果。
        let fetch = MapFetch::new()
            .ok_bytes(URL_NOV, NOV_PAGE)
            .network_error(URL_NOV_KY, "斷線");
        let out = block_on(run(&fetch, &dec(11), &prev, &top));
        assert_kept(&out, &old, "斷線");
        let out = run_pages(NOV_PAGE, b"error", &dec(11), &prev, &["2330", "3661"]);
        assert_kept(&out, &old, "回應不是 115 年 11 月的營收頁");
        // 反過來國內頁失敗也一樣。
        let fetch = MapFetch::new()
            .network_error(URL_NOV, "斷線")
            .ok_bytes(URL_NOV_KY, NOV_KY_PAGE);
        let out = block_on(run(&fetch, &dec(11), &prev, &top));
        assert_kept(&out, &old, "斷線");
    }

    #[test]
    fn empty_top100_keeps_previous() {
        let old = old_value();
        let fetch = MapFetch::new().ok_bytes(URL_NOV, NOV_PAGE);
        let out = block_on(run(&fetch, &dec(11), &as_previous(&old), &[]));
        assert_kept(&out, &old, "無市值前百大名單可篩");
        assert!(fetch.requests().is_empty());
    }

    #[test]
    fn malformed_previous_is_ignored() {
        for bad in [
            json!("x"),
            json!({"ym": "2026-11"}),
            json!({"ym": "2026-11", "checked": "2026-12-09", "ranked": ["2330"], "items": [{"code": 1}]}),
        ] {
            let prev = PreviousOutput::from_value(json!({ "revenue": bad }));
            let got = round(10, &prev, &["2330"], &["2330"]);
            assert_eq!(seen(&got, "2330"), None, "等同第一次抓取");
            let fetch = MapFetch::new().network_error(URL_NOV, "斷線");
            let out = block_on(run(&fetch, &dec(10), &prev, &codes(&["2330"])));
            assert_eq!(out.value, None);
        }
    }

    #[test]
    fn a_panic_keeps_previous() {
        let old = old_value();
        let out = block_on(run_guarded(
            &PanicFetch,
            &dec(11),
            &as_previous(&old),
            &codes(&["2330"]),
        ));
        assert_eq!(out.value, Some(old));
        assert!(!out.fresh && out.errors[0].starts_with("月營收來源失敗：panic: "));
    }
}
