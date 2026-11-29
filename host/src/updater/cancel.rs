//! 可取消的睡眠：更新器各執行緒的計時共用（`Condvar` 逾時等待，取消時立即醒來）。
//!
//! [`Timer`] 是注入點：正式用 [`RealTimer`]（真的睡），單元測試用假計時器（記錄要睡多久、立即返回），
//! 讓「60–180 秒延遲」「6 小時週期」「5 分鐘到期」「60 秒過渡期逾時」都能不真的等待就驗證。
//!
//! 睡眠是相對逾時、以**清醒時間**計（Windows 8 以後不計入系統睡眠時間，見 `schedule` 模組文件「兩種時間」）；
//! 要以牆上時鐘計的（6 小時檢查週期）改用短週期醒來＋[`Timer::wall_now`] 比對。

use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime};

/// 一次可取消睡眠的醒來原因。停止優先：停止與手動要求同時成立時回 [`Wake::Stopped`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wake {
    /// 睡滿。
    Elapsed,
    /// 被停止（[`CancelToken::cancel`]）。
    Stopped,
    /// 被手動要求（[`CancelToken::request_manual`]）喚醒；旗標留著，由呼叫端在一輪結束時取走。
    Manual,
}

#[derive(Default)]
struct TokenState {
    cancelled: bool,
    /// 手動要求（系統匣「檢查更新」，tray-manual-update-check D1）：成立期間等待不會睡。
    manual: bool,
}

/// 取消旗標＋手動要求＋喚醒：複製出去的把手共用同一個狀態。兩個旗標同一把鎖，設旗標與等待條件互斥、
/// 不會漏掉喚醒。只有更新任務的 `stop` 會收到手動要求，其餘用途（過渡期、標記到期）只用取消。
#[derive(Clone, Default)]
pub struct CancelToken {
    inner: Arc<(Mutex<TokenState>, Condvar)>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, TokenState> {
        self.inner.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 設為已取消並喚醒所有等待者。冪等。
    pub fn cancel(&self) {
        self.lock().cancelled = true;
        self.inner.1.notify_all();
    }

    pub fn is_cancelled(&self) -> bool {
        self.lock().cancelled
    }

    /// 設下手動要求並喚醒所有等待者。冪等：連送多次只算一次。
    pub fn request_manual(&self) {
        self.lock().manual = true;
        self.inner.1.notify_all();
    }

    /// 手動要求是否成立（不取走）。
    pub fn manual_pending(&self) -> bool {
        self.lock().manual
    }

    /// 取走手動要求：回傳取走前是否成立，之後旗標為假。
    pub fn take_manual(&self) -> bool {
        std::mem::take(&mut self.lock().manual)
    }

    /// 最多等 `timeout`，被取消或手動要求喚醒就提早返回；回傳醒來原因（停止優先）。
    pub fn wait_wake(&self, timeout: Duration) -> Wake {
        let (lock, cvar) = &*self.inner;
        let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let (guard, _) = cvar
            .wait_timeout_while(guard, timeout, |s| !s.cancelled && !s.manual)
            .unwrap_or_else(|e| e.into_inner());
        if guard.cancelled {
            Wake::Stopped
        } else if guard.manual {
            Wake::Manual
        } else {
            Wake::Elapsed
        }
    }

    /// 同 [`Self::wait_wake`]，只回報是否已被取消（`true`＝取消；`false`＝時間到或被手動要求喚醒）。
    pub fn wait(&self, timeout: Duration) -> bool {
        self.wait_wake(timeout) == Wake::Stopped
    }
}

/// 睡眠與牆上時鐘的注入點。
pub trait Timer: Send + Sync {
    /// 睡 `duration`（清醒時間）；`cancel` 被取消或收到手動要求就提早醒來。回傳 `true`＝被取消、
    /// `false`＝睡滿或被手動要求喚醒（要分辨就用 [`Timer::sleep_wake`]）。
    fn sleep(&self, duration: Duration, cancel: &CancelToken) -> bool;

    /// 同 [`Timer::sleep`]，回傳醒來原因（停止優先）。
    fn sleep_wake(&self, duration: Duration, cancel: &CancelToken) -> Wake {
        if self.sleep(duration, cancel) {
            Wake::Stopped
        } else if cancel.manual_pending() {
            Wake::Manual
        } else {
            Wake::Elapsed
        }
    }

    /// 牆上時鐘（含睡眠；使用者調時間時可能倒退或前跳）。測試以假時鐘覆寫。
    fn wall_now(&self) -> SystemTime {
        SystemTime::now()
    }
}

/// 正式計時器：真的睡（可被 [`CancelToken::cancel`] 喚醒）。
pub struct RealTimer;

impl Timer for RealTimer {
    fn sleep(&self, duration: Duration, cancel: &CancelToken) -> bool {
        cancel.wait(duration)
    }

    fn sleep_wake(&self, duration: Duration, cancel: &CancelToken) -> Wake {
        cancel.wait_wake(duration)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn wait_returns_false_after_timeout_and_true_when_cancelled() {
        let token = CancelToken::new();
        assert!(
            !token.wait(Duration::from_millis(10)),
            "沒取消，時間到回 false"
        );
        token.cancel();
        let start = Instant::now();
        assert!(token.wait(Duration::from_secs(30)), "已取消，立即回 true");
        assert!(start.elapsed() < Duration::from_secs(5));
        assert!(token.is_cancelled());
    }

    #[test]
    fn manual_wake_is_distinct_from_stop() {
        // 手動要求：提早醒來、回 Manual；不算停止。
        let token = CancelToken::new();
        assert_eq!(token.wait_wake(Duration::from_millis(5)), Wake::Elapsed);
        token.request_manual();
        token.request_manual(); // 冪等
        let start = Instant::now();
        assert_eq!(token.wait_wake(Duration::from_secs(30)), Wake::Manual);
        assert!(start.elapsed() < Duration::from_secs(5));
        assert!(!token.is_cancelled());
        assert!(
            !token.wait(Duration::from_secs(30)),
            "wait 只回報停止：手動喚醒回 false"
        );
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "手動要求也喚醒 wait"
        );
        assert!(token.manual_pending());
        assert!(token.take_manual(), "取走一次");
        assert!(!token.take_manual(), "連點兩次只算一次");
        assert!(!token.manual_pending());

        // 停止優先：兩者都成立時回 Stopped；手動旗標保留給呼叫端判斷。
        let token = CancelToken::new();
        token.request_manual();
        token.cancel();
        assert_eq!(token.wait_wake(Duration::from_secs(30)), Wake::Stopped);
        assert_eq!(
            RealTimer.sleep_wake(Duration::from_secs(30), &token),
            Wake::Stopped
        );

        // 睡眠中的執行緒被手動要求喚醒。
        let token = CancelToken::new();
        let t2 = token.clone();
        let handle = std::thread::spawn(move || RealTimer.sleep_wake(Duration::from_secs(60), &t2));
        std::thread::sleep(Duration::from_millis(50));
        token.request_manual();
        assert_eq!(handle.join().expect("睡眠執行緒"), Wake::Manual);
    }

    #[test]
    fn cancel_wakes_a_sleeping_thread() {
        let token = CancelToken::new();
        let t2 = token.clone();
        let handle = std::thread::spawn(move || RealTimer.sleep(Duration::from_secs(60), &t2));
        std::thread::sleep(Duration::from_millis(50));
        token.cancel();
        assert!(handle.join().expect("睡眠執行緒"), "被取消喚醒應回 true");
    }
}
