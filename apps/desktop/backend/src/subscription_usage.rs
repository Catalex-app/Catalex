//! In-memory subscription quotas shared across windows and project contexts.
use crate::{
    antigravity, claude, codex,
    host::{write_message, WindowContext},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const STALE_AFTER: Duration = Duration::from_secs(300);
const REFRESH_COOLDOWN: Duration = Duration::from_secs(30);
pub const ANTIGRAVITY_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    provider: String,
    binary_path: String,
    usage: Option<Value>,
    read_at: Option<u64>,
    refreshing: bool,
    stale: bool,
    error: bool,
    // Replies and completion events can cross in transit.
    revision: u64,
    #[serde(skip)]
    last_manual: Option<u64>,
    // A failed read also waits before the next automatic attempt.
    #[serde(skip)]
    checked_at: Option<u64>,
}

type Cache = Arc<Mutex<HashMap<(String, String), Snapshot>>>;
static CACHE: LazyLock<Cache> = LazyLock::new(Cache::default);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn request(
    window: WindowContext,
    provider: String,
    max_age: Option<u64>,
    path: Option<String>,
) -> Option<Snapshot> {
    let path = if provider == "antigravity" {
        path.unwrap_or_default()
    } else {
        String::new()
    };
    // The match is the reader registry. Unsupported providers have no cache entry.
    let read: std::pin::Pin<Box<dyn Future<Output = Option<Value>> + Send>> = match provider
        .as_str()
    {
        "claude" => {
            Box::pin(async move { claude::read_claude_subscription_usage(window).await.ok() })
        }
        "codex" => Box::pin(async move { codex::read_codex_subscription_usage(window).await.ok() }),
        "antigravity" => {
            let binary = path.clone();
            Box::pin(async move {
                let usage = antigravity::read_antigravity_subscription_usage(binary)
                    .await
                    .ok()?;
                serde_json::to_value(usage).ok()
            })
        }
        _ => return None,
    };
    Some(check(
        &CACHE,
        (provider, path),
        max_age.map(Duration::from_secs).unwrap_or(STALE_AFTER),
        now,
        read,
        |snapshot| {
            // No storageContext: quotas also apply to windows in other projects.
            let _ =
                write_message(&json!({"event":"subscription-usage-updated","payload":snapshot}));
        },
    ))
}

fn check(
    cache: &Cache,
    key: (String, String),
    max_age: Duration,
    clock: impl Fn() -> u64 + Send + 'static,
    read: impl Future<Output = Option<Value>> + Send + 'static,
    emit: impl FnOnce(Snapshot) + Send + 'static,
) -> Snapshot {
    let mut entries = cache.lock().unwrap();
    let entry = entries.entry(key.clone()).or_insert_with(|| Snapshot {
        provider: key.0.clone(),
        binary_path: key.1.clone(),
        ..Default::default()
    });
    let time = clock();
    let age = entry
        .read_at
        .map(|at| Duration::from_millis(time.saturating_sub(at)));
    entry.stale = age.is_some_and(|age| age > STALE_AFTER);
    if entry.refreshing {
        return entry.clone();
    }
    if max_age.is_zero() {
        if entry
            .last_manual
            .is_some_and(|at| Duration::from_millis(time.saturating_sub(at)) < REFRESH_COOLDOWN)
        {
            return entry.clone();
        }
        entry.last_manual = Some(time);
    } else if entry
        .checked_at
        .is_some_and(|at| Duration::from_millis(time.saturating_sub(at)) <= max_age)
    {
        return entry.clone();
    }
    entry.refreshing = true;
    entry.revision += 1;
    let cache = cache.clone();
    tokio::spawn(async move {
        let result = read.await;
        let mut entries = cache.lock().unwrap();
        let entry = entries.get_mut(&key).unwrap();
        entry.refreshing = false;
        entry.revision += 1;
        entry.error = result.is_none();
        entry.checked_at = Some(clock());
        if let Some(usage) = result {
            entry.usage = Some(usage);
            entry.read_at = Some(clock());
            entry.stale = false;
        }
        let snapshot = entry.clone();
        drop(entries);
        emit(snapshot);
    });
    entry.clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc;

    #[tokio::test]
    async fn shared_reads_freshness_failure_and_manual_cooldown() {
        let cache = Cache::default();
        let (tx, mut events) = mpsc::unbounded_channel();
        let ask = |provider: &str, time, max_age, result| {
            let tx = tx.clone();
            check(
                &cache,
                (provider.into(), String::new()),
                max_age,
                move || time,
                async move { result },
                move |s| tx.send(s).unwrap(),
            )
        };
        let first = ask("a", 0, STALE_AFTER, Some(json!(10)));
        assert!(first.refreshing && first.usage.is_none());
        // No yield yet: these requests overlap.
        assert_eq!(ask("a", 0, STALE_AFTER, None).revision, first.revision);
        assert!(ask("b", 0, STALE_AFTER, Some(json!(20))).refreshing);
        let mut values = HashMap::new();
        for _ in 0..2 {
            let event = events.recv().await.unwrap();
            values.insert(event.provider, event.usage.unwrap());
        }
        assert_eq!(values["a"], 10);
        assert_eq!(values["b"], 20);
        let fresh = ask("a", 300_000, STALE_AFTER, None);
        assert!(!fresh.refreshing);
        assert_eq!(fresh.usage, Some(json!(10)));
        let stale = ask("a", 300_001, STALE_AFTER, None);
        assert!(stale.refreshing && stale.stale);
        assert_eq!(stale.usage, fresh.usage);
        assert_eq!(
            ask("a", 300_002, STALE_AFTER, None).revision,
            stale.revision
        );
        let failed = events.recv().await.unwrap();
        assert!(failed.error && !failed.refreshing);
        assert_eq!(failed.read_at, Some(0));
        assert_eq!(failed.usage, fresh.usage);
        assert!(ask("a", 301_000, Duration::ZERO, Some(json!(30))).refreshing);
        assert_eq!(events.recv().await.unwrap().usage, Some(json!(30)));
        let blocked = ask("a", 330_999, Duration::ZERO, None);
        assert!(!blocked.refreshing);
        assert_eq!(blocked.usage, Some(json!(30)));
        assert!(ask("a", 331_000, Duration::ZERO, None).refreshing);
        assert!(events.recv().await.unwrap().error);
        // The failure is not retried on the next automatic trigger.
        assert!(!ask("a", 631_000, STALE_AFTER, Some(json!(40))).refreshing);
        assert!(ask("a", 631_001, STALE_AFTER, Some(json!(40))).refreshing);
        assert_eq!(events.recv().await.unwrap().usage, Some(json!(40)));
        assert!(events.try_recv().is_err());
    }
}
