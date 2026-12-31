use serde::Deserialize;
use std::{
    collections::HashSet,
    sync::mpsc::{channel, RecvTimeoutError, Sender},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State};

#[derive(Deserialize)]
pub struct Alarm {
    at: i64,
    #[serde(flatten)]
    timing: Timing,
    title: String,
    key: String,
}

#[derive(Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
enum Timing {
    Planned { category: Category, when: String },
    Calendar { days_before: u16, due_day: String },
    Offset { minutes: i32 },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Category {
    Reminder,
    Event,
    Repayment,
}

impl Timing {
    // Allow scheduler jitter but don't replay an appointment on resume.
    // Older task alarms retain their original one-minute tolerance.
    fn due(&self, lateness_ms: i64) -> bool {
        let tolerance = match self {
            Self::Planned { .. } => 2_000,
            _ => 60_000,
        };
        (0..=tolerance).contains(&lateness_ms)
    }

    fn text(&self, en: bool) -> String {
        match self {
            Self::Planned { category, when } => {
                let label = match (category, en) {
                    (Category::Event, true) => "Event",
                    (Category::Event, false) => "日程",
                    (Category::Reminder, true) => "Reminder",
                    (Category::Reminder, false) => "提醒",
                    (Category::Repayment, true) => "Repayment due",
                    (Category::Repayment, false) => "还款日",
                };
                format!("{label} · {when}")
            }
            Self::Offset { minutes } => body(*minutes, en),
            Self::Calendar {
                days_before,
                due_day,
            } => match (days_before, en) {
                (0, false) => "今天到期".into(),
                (0, true) => "Due today".into(),
                (1, false) => "明天到期".into(),
                (1, true) => "Due tomorrow".into(),
                (_, false) => format!("{due_day} 到期"),
                (_, true) => format!("Due {due_day}"),
            },
        }
    }
}

pub struct Clock(Sender<Vec<Alarm>>);

#[tauri::command]
pub fn schedule(clock: State<'_, Clock>, alarms: Vec<Alarm>) -> Result<(), String> {
    clock.0.send(alarms).map_err(|_| "提醒服务不可用".into())
}

fn body(minutes: i32, en: bool) -> String {
    let plural = |n: i32, unit: &str| format!("{n} {unit}{}", if n == 1 { "" } else { "s" });
    match (minutes, en) {
        (m, false) if m < 0 => "任务已逾期".into(),
        (m, true) if m < 0 => "Task overdue".into(),
        (0, false) => "任务已到期".into(),
        (m, false) => format!("还有 {m} 分钟到期"),
        (0, true) => "Due now".into(),
        (m, true) if m % 1440 == 0 => format!("Due in {}", plural(m / 1440, "day")),
        (m, true) if m % 60 == 0 => format!("Due in {}", plural(m / 60, "hour")),
        (m, true) => format!("Due in {}", plural(m, "minute")),
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

// One sleeping thread for the process. The webview can be suspended in the tray.
pub fn install(app: AppHandle) {
    let (tx, rx) = channel::<Vec<Alarm>>();
    app.manage(Clock(tx));
    std::thread::spawn(move || {
        let mut queue: Vec<Alarm> = vec![];
        let mut fired = HashSet::new();
        let started = now();
        loop {
            let wait = if let Some(next) = queue.last() {
                Duration::from_millis((next.at - now()).clamp(0, 60000) as u64)
            } else {
                Duration::from_secs(86400)
            };
            match rx.recv_timeout(wait) {
                Ok(mut alarms) => {
                    alarms.retain(|a| {
                        let earliest = match a.timing {
                            Timing::Planned { .. } => started,
                            _ => started - 60000,
                        };
                        a.at >= earliest && !fired.contains(&a.key)
                    });
                    alarms.sort_by_key(|a| std::cmp::Reverse(a.at));
                    queue = alarms;
                }
                Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => {
                    let at = now();
                    while queue.last().is_some_and(|a| a.at <= at) {
                        let a = queue.pop().unwrap();
                        if !a.timing.due(at - a.at) || !fired.insert(a.key) {
                            continue;
                        }
                        let body = a.timing.text(crate::desktop::english(&app));
                        let _ = crate::notifications::send(&app, &a.title, &body);
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::body;
    #[test]
    fn planning_alarms_show_scheduled_time_not_task_deadlines() {
        for (category, zh, en) in [
            ("event", "日程", "Event"),
            ("repayment", "还款日", "Repayment due"),
            ("reminder", "提醒", "Reminder"),
        ] {
            let alarm: super::Alarm = serde_json::from_value(serde_json::json!({
                "at": 1, "key": "a", "title": "Review",
                "category": category, "when": "2030-03-04 15:00"
            }))
            .unwrap();
            assert_eq!(alarm.timing.text(false), format!("{zh} · 2030-03-04 15:00"));
            assert_eq!(alarm.timing.text(true), format!("{en} · 2030-03-04 15:00"));
            assert!(alarm.timing.due(50));
            assert!(!alarm.timing.due(10_000));
        }
    }
    #[test]
    fn calendar_alarms_use_the_due_day_in_both_languages() {
        for (days, zh, en) in [
            (0, "今天到期", "Due today"),
            (1, "明天到期", "Due tomorrow"),
            (5, "2027-03-14 到期", "Due 2027-03-14"),
        ] {
            let alarm: super::Alarm = serde_json::from_value(serde_json::json!({
                "at": 1, "key": "a", "title": "Review", "daysBefore": days, "dueDay": "2027-03-14"
            }))
            .unwrap();
            assert_eq!(alarm.timing.text(false), zh);
            assert_eq!(alarm.timing.text(true), en);
        }
        let timed: super::Alarm =
            serde_json::from_str(r#"{"at":1,"key":"a","title":"Review","minutes":10}"#).unwrap();
        assert_eq!(timed.timing.text(true), "Due in 10 minutes");
    }
    #[test]
    fn reminder_text_follows_language() {
        assert_eq!(body(-30, true), "Task overdue");
        assert_eq!(body(-30, false), "任务已逾期");
        assert_eq!(body(0, false), "任务已到期");
        assert_eq!(body(60, false), "还有 60 分钟到期");
        assert_eq!(body(0, true), "Due now");
        assert_eq!(body(1, true), "Due in 1 minute");
        assert_eq!(body(10, true), "Due in 10 minutes");
        assert_eq!(body(60, true), "Due in 1 hour");
        assert_eq!(body(120, true), "Due in 2 hours");
        assert_eq!(body(1440, true), "Due in 1 day");
    }
}
