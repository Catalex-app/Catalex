//! CLI freshness and installer-specific updates. Display strings never become shell input.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{process::Command, sync::Mutex, time::timeout};

const TTL: Duration = Duration::from_secs(6 * 3600);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Provider {
    Claude,
    Codex,
    Pi,
}

impl Provider {
    fn package(self) -> &'static str {
        match self {
            Self::Claude => "@anthropic-ai/claude-code",
            Self::Codex => "@openai/codex",
            Self::Pi => "@mariozechner/pi-coding-agent",
        }
    }
}

#[derive(Default, Deserialize)]
pub(crate) struct Providers {
    claude: Option<Installed>,
    codex: Option<Installed>,
    pi: Option<Installed>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Installed {
    version: Option<String>,
    binary_path: Option<PathBuf>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateInfo {
    installed_version: String,
    latest_version: Option<String>,
    update_available: bool,
    can_update_in_app: bool,
    update_command: String,
    install_method: &'static str,
}

// CLIs may prefix the version with their name or append a product label.
// Leave prerelease builds alone even when the stable channel has moved on.
fn stable_version(output: &str) -> Option<(u64, u64, u64)> {
    output.split_whitespace().find_map(|word| {
        let word = word.strip_prefix('v').unwrap_or(word);
        let mut parts = word.split('+').next()?.split('.');
        let version = (
            parts.next()?.parse().ok()?,
            parts.next()?.parse().ok()?,
            parts.next()?.parse().ok()?,
        );
        parts.next().is_none().then_some(version)
    })
}

fn newer(installed: &str, latest: &str) -> bool {
    stable_version(installed)
        .zip(stable_version(latest))
        .is_some_and(|(a, b)| b > a)
}

#[derive(Debug, PartialEq, Eq, Hash)]
enum VersionSource {
    Npm(String),
    Homebrew { kind: &'static str, token: String },
}

impl VersionSource {
    fn url(&self) -> String {
        match self {
            Self::Npm(package) => format!("https://registry.npmjs.org/{package}/latest"),
            Self::Homebrew { kind, token } => {
                format!("https://formulae.brew.sh/api/{kind}/{token}.json")
            }
        }
    }
}

fn parse_homebrew_version(kind: &str, bytes: &[u8]) -> Option<String> {
    let body: Value = serde_json::from_slice(bytes).ok()?;
    let version = match kind {
        "cask" => body["version"].as_str()?,
        "formula" => body["versions"]["stable"].as_str()?,
        _ => return None,
    };
    stable_version(version)?;
    Some(version.to_owned())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum LockKey {
    ClaudeNative,
    Homebrew,
    Npm,
    Manual,
}

struct Plan {
    method: &'static str,
    source: VersionSource,
    lock_key: LockKey,
    display: String,
    program: Option<PathBuf>,
    args: Vec<String>,
}

fn valid_token(token: &str) -> bool {
    token.starts_with(|c: char| c.is_ascii_alphanumeric())
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._+-@".contains(&c))
}

fn package_name(path: &Path) -> Option<String> {
    for dir in path.ancestors().skip(1) {
        if dir.ends_with("node_modules") {
            break;
        }
        let Ok(bytes) = fs::read(dir.join("package.json")) else {
            continue;
        };
        let manifest: Value = serde_json::from_slice(&bytes).ok()?;
        let Some(name) = manifest["name"].as_str() else {
            continue;
        };
        let valid = match name.strip_prefix('@').and_then(|n| n.split_once('/')) {
            Some((scope, pkg)) => valid_token(scope) && valid_token(pkg),
            None => valid_token(name),
        };
        return (valid && name.len() <= 214 && !name.trim_start_matches('@').contains('@'))
            .then(|| name.to_owned());
    }
    None
}

fn brew() -> Option<PathBuf> {
    ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"]
        .into_iter()
        .map(PathBuf::from)
        .find(|path| path.is_file())
        .or_else(|| which::which("brew").ok())
}

fn npm_global_prefix(resolved: &Path) -> Option<PathBuf> {
    for dir in resolved.ancestors().skip(1) {
        if dir.ends_with("lib/node_modules") {
            return Some(dir.parent()?.parent()?.to_owned());
        }
        if dir.ends_with("npm/node_modules") {
            return Some(dir.parent()?.to_owned());
        }
    }
    None
}

fn detect(provider: Provider, binary: &Path) -> Plan {
    let resolved = fs::canonicalize(binary).unwrap_or_else(|_| binary.to_owned());
    let package = provider.package().to_owned();
    let claude = provider == Provider::Claude;
    if claude
        && resolved
            .ancestors()
            .any(|dir| dir.ends_with(".local/share/claude") || dir.ends_with(".claude"))
    {
        return Plan {
            method: "claude-native",
            source: VersionSource::Npm(package),
            lock_key: LockKey::ClaudeNative,
            display: "claude update".into(),
            program: Some(binary.to_owned()),
            args: vec!["update".into()],
        };
    }
    for dir in resolved.ancestors().skip(1) {
        let Some(parent) = dir.parent() else { continue };
        let cask = parent.ends_with("Caskroom");
        if !cask && !parent.ends_with("Cellar") {
            continue;
        }
        let Some(token) = dir
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|s| valid_token(s))
        else {
            break;
        };
        let mut args = vec!["upgrade".to_owned()];
        if cask {
            args.push("--cask".to_owned());
        }
        args.push(token.to_owned());
        return Plan {
            method: if cask {
                "homebrew-cask"
            } else {
                "homebrew-formula"
            },
            source: VersionSource::Homebrew {
                kind: if cask { "cask" } else { "formula" },
                token: token.to_owned(),
            },
            lock_key: LockKey::Homebrew,
            display: format!("brew {}", args.join(" ")),
            program: brew(),
            args,
        };
    }
    if resolved
        .ancestors()
        .any(|dir| dir.ends_with("node_modules"))
    {
        let package = package_name(&resolved).unwrap_or(package);
        let spec = format!("{package}@latest");
        let mut args = vec![
            "install".into(),
            "-g".into(),
            "--no-audit".into(),
            "--no-fund".into(),
        ];
        if let Some(prefix) = npm_global_prefix(&resolved) {
            args.push("--prefix".into());
            args.push(prefix.to_string_lossy().into_owned());
        }
        args.push(spec.clone());
        // Never fall through to another Node installation on PATH.
        let npm = binary.with_file_name(if cfg!(windows) { "npm.cmd" } else { "npm" });
        return Plan {
            method: "npm",
            source: VersionSource::Npm(package),
            lock_key: LockKey::Npm,
            display: format!("npm i -g {spec}"),
            program: npm.is_file().then_some(npm),
            args,
        };
    }
    Plan {
        method: "manual",
        display: if claude {
            "claude update".into()
        } else {
            format!("npm i -g {package}@latest")
        },
        source: VersionSource::Npm(package),
        lock_key: LockKey::Manual,
        program: None,
        args: vec![],
    }
}

async fn run(plan: Plan, binary: &Path) -> Result<Value, String> {
    let Some(program) = plan.program else {
        return Err(format!("Update manually with {}", plan.display));
    };
    // A project's local configuration must not affect a global install.
    let directory = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&program);
    cmd.current_dir(directory.path())
        .args(plan.args)
        // The service owns stdin. Node can change its blocking mode even without reading.
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let path = env::var_os("PATH").unwrap_or_default();
    let mut seen = HashSet::new();
    let paths = [binary.parent(), program.parent()]
        .into_iter()
        .flatten()
        .map(Path::to_owned)
        .chain(env::split_paths(&path))
        .filter(|dir| seen.insert(dir.clone()));
    cmd.env("PATH", env::join_paths(paths).map_err(|e| e.to_string())?);
    match plan.lock_key {
        LockKey::Homebrew => {
            cmd.env("NONINTERACTIVE", "1");
        }
        LockKey::Npm => {
            cmd.env("NPM_CONFIG_PROGRESS", "false")
                .env("NPM_CONFIG_FUND", "false")
                .env("NPM_CONFIG_AUDIT", "false")
                .env("CI", "1");
        }
        LockKey::ClaudeNative | LockKey::Manual => {}
    }
    let output = timeout(Duration::from_secs(180), cmd.output())
        .await
        .map_err(|_| "CLI update timed out after 180 seconds.".to_owned())?
        .map_err(|e| format!("Could not run {}: {e}", plan.display))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let summary = stderr
            .lines()
            .rev()
            .chain(stdout.lines().rev())
            .map(str::trim)
            .find(|s| !s.is_empty())
            .unwrap_or("CLI update failed.");
        return Err(summary.chars().take(240).collect());
    }
    Ok(json!({"updated": true, "command": plan.display}))
}

#[derive(Default)]
struct Cache(HashMap<VersionSource, (Instant, String)>);

impl Cache {
    fn insert(&mut self, source: VersionSource, version: &str) {
        self.0
            .insert(source, (Instant::now() + TTL, version.to_owned()));
    }

    fn get(&self, source: &VersionSource, force: bool) -> Option<String> {
        self.0
            .get(source)
            .filter(|(expires, _)| !force && Instant::now() < *expires)
            .map(|(_, v)| v.clone())
    }
}

#[derive(Default)]
struct UpdateLocks {
    running: HashMap<Provider, Arc<Mutex<()>>>,
    installers: HashMap<LockKey, Arc<Mutex<()>>>,
}

#[derive(Clone, Default)]
pub struct CliUpdateState {
    cache: Arc<Mutex<Cache>>,
    locks: Arc<Mutex<UpdateLocks>>,
    // Pi supports a user-selected launcher. Only accept the one verified by check_pi_status.
    pi_binary: Arc<Mutex<Option<PathBuf>>>,
}

impl CliUpdateState {
    pub(crate) async fn set_pi_binary(&self, binary: Option<&str>) {
        *self.pi_binary.lock().await = binary.map(PathBuf::from);
    }

    async fn latest(&self, source: VersionSource, force: bool) -> Option<String> {
        if let Some(hit) = self.cache.lock().await.get(&source, force) {
            return Some(hit);
        }
        let bytes = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .ok()?
            .get(source.url())
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .bytes()
            .await
            .ok()?;
        let version = match &source {
            VersionSource::Npm(_) => {
                let body: Value = serde_json::from_slice(&bytes).ok()?;
                let version = body["version"].as_str()?;
                stable_version(version)?;
                version.to_owned()
            }
            VersionSource::Homebrew { kind, .. } => parse_homebrew_version(kind, &bytes)?,
        };
        self.cache.lock().await.insert(source, &version);
        Some(version)
    }

    async fn check_one(
        &self,
        provider: Provider,
        installed: Option<Installed>,
        force: bool,
    ) -> Option<UpdateInfo> {
        let installed = installed?;
        let version = installed.version?.trim().to_owned();
        if version.is_empty() {
            return None;
        }
        let plan = detect(provider, &installed.binary_path.unwrap_or_default());
        let latest = self.latest(plan.source, force).await;
        Some(UpdateInfo {
            update_available: latest.as_deref().is_some_and(|v| newer(&version, v)),
            installed_version: version,
            latest_version: latest,
            can_update_in_app: plan.program.is_some(),
            update_command: plan.display,
            install_method: plan.method,
        })
    }

    pub(crate) async fn check(
        &self,
        providers: Providers,
        force: bool,
    ) -> HashMap<&'static str, UpdateInfo> {
        let (claude, codex, pi) = tokio::join!(
            self.check_one(Provider::Claude, providers.claude, force),
            self.check_one(Provider::Codex, providers.codex, force),
            self.check_one(Provider::Pi, providers.pi, force),
        );
        [("claude", claude), ("codex", codex), ("pi", pi)]
            .into_iter()
            .filter_map(|(k, v)| v.map(|info| (k, info)))
            .collect()
    }

    async fn lock_installer(&self, key: LockKey) -> tokio::sync::OwnedMutexGuard<()> {
        let installer = self
            .locks
            .lock()
            .await
            .installers
            .entry(key)
            .or_default()
            .clone();
        installer.lock_owned().await
    }

    pub(crate) async fn update(
        &self,
        provider: Provider,
        requested: Option<PathBuf>,
    ) -> Result<Value, String> {
        // Reject duplicate clicks even while queued. Cancellation drops both guards.
        let _running = self
            .locks
            .lock()
            .await
            .running
            .entry(provider)
            .or_default()
            .clone()
            .try_lock_owned()
            .map_err(|_| "An update is already running for this CLI.")?;
        let binary = match provider {
            Provider::Claude => PathBuf::from(crate::claude::find_claude_binary()?),
            Provider::Codex => PathBuf::from(crate::codex::find_codex_binary()?),
            Provider::Pi => self
                .pi_binary
                .lock()
                .await
                .clone()
                .ok_or("Verify Pi before updating.")?,
        };
        if requested.as_ref().is_some_and(|p| p != &binary) || !binary.is_file() {
            return Err("The CLI installation changed. Check for updates again.".into());
        }
        let plan = detect(provider, &binary);
        let _installer = self.lock_installer(plan.lock_key).await;
        run(plan, &binary).await
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    #[test]
    fn compares_only_stable_numeric_triples() {
        assert_eq!(stable_version("2.1.355 (Claude Code)"), Some((2, 1, 355)));
        assert!(newer("codex-cli 0.179.0", "0.180.0"));
        assert!(newer("1.6.0", "v1.11.0"));
        assert!(!newer("v1.11.0", "1.11.0"));
        assert!(!newer("2.0.0+build", "1.99.0"));
        assert!(!newer("1.6.0-beta.1", "1.11.0"));
        assert!(!newer("1.6.0", "1.11.0-rc.1"));
        assert!(!newer("unknown", "1.0.0"));
    }

    #[test]
    fn detects_native_brew_and_manual_commands() {
        for path in [
            "/home/me/.local/share/claude/versions/2",
            "/home/me/.claude/local/claude",
        ] {
            let plan = detect(Provider::Claude, Path::new(path));
            assert_eq!(plan.method, "claude-native");
            assert_eq!(plan.args, ["update"]);
            assert_eq!(plan.display, "claude update");
        }
        for provider in [Provider::Claude, Provider::Codex, Provider::Pi] {
            let cask = detect(provider, Path::new("/opt/homebrew/Caskroom/codex/1/codex"));
            assert_eq!(cask.method, "homebrew-cask");
            assert_eq!(
                cask.source.url(),
                "https://formulae.brew.sh/api/cask/codex.json"
            );
            assert_eq!(cask.lock_key, LockKey::Homebrew);
            assert_eq!(cask.display, "brew upgrade --cask codex");
            assert_eq!(cask.args, ["upgrade", "--cask", "codex"]);
            let formula = detect(provider, Path::new("/usr/local/Cellar/tool@2/2/bin/tool"));
            assert_eq!(formula.method, "homebrew-formula");
            assert_eq!(
                formula.source.url(),
                "https://formulae.brew.sh/api/formula/tool@2.json"
            );
            assert_eq!(formula.lock_key, cask.lock_key);
            assert_eq!(formula.args, ["upgrade", "tool@2"]);
            for path in ["/custom/bin/tool", "/Cellar/--force/bin/tool"] {
                let manual = detect(provider, Path::new(path));
                assert_eq!(manual.method, "manual");
                assert!(manual.program.is_none());
                assert_eq!(
                    manual.display,
                    if provider == Provider::Claude {
                        "claude update".into()
                    } else {
                        format!("npm i -g {}@latest", provider.package())
                    }
                );
            }
        }
    }

    #[test]
    fn reads_only_stable_homebrew_versions() {
        let body = br#"{"version":"1.2.3","versions":{"stable":"2.3.4"}}"#;
        assert_eq!(
            parse_homebrew_version("cask", body).as_deref(),
            Some("1.2.3")
        );
        assert_eq!(
            parse_homebrew_version("formula", body).as_deref(),
            Some("2.3.4")
        );
        assert_eq!(
            parse_homebrew_version("cask", br#"{"version":"1.2.3-rc.1"}"#),
            None
        );
        assert_eq!(
            parse_homebrew_version("formula", br#"{"versions":{"stable":"1.0.0-beta"}}"#),
            None
        );
        assert_eq!(parse_homebrew_version("formula", b"invalid"), None);
    }

    #[test]
    fn finds_only_global_npm_prefixes() {
        let prefix = Path::new("/Users/me/.nvm/versions/node/v24.21.0");
        assert_eq!(
            npm_global_prefix(&prefix.join("lib/node_modules/@scope/pi/dist/index.js")).as_deref(),
            Some(prefix)
        );
        let windows = Path::new("C:/Users/me/AppData/Roaming/npm");
        assert_eq!(
            npm_global_prefix(&windows.join("node_modules/pi/cli.js")).as_deref(),
            Some(windows)
        );
        assert_eq!(
            npm_global_prefix(Path::new("/project/node_modules/pi/cli.js")),
            None
        );
    }

    #[test]
    fn cache_respects_source_force_and_ttl() {
        let mut cache = Cache::default();
        let npm = || VersionSource::Npm("codex".into());
        let brew = |kind| VersionSource::Homebrew {
            kind,
            token: "codex".into(),
        };
        cache.insert(npm(), "1.2.3");
        cache.insert(brew("cask"), "1.2.2");
        assert_eq!(cache.get(&npm(), false).as_deref(), Some("1.2.3"));
        assert_eq!(cache.get(&npm(), true), None);
        assert_eq!(cache.get(&brew("cask"), false).as_deref(), Some("1.2.2"));
        assert_eq!(cache.get(&brew("formula"), false), None);
        cache.0.insert(npm(), (Instant::now(), "1.2.3".into()));
        assert_eq!(cache.get(&npm(), false), None);
    }

    #[tokio::test]
    async fn skips_unsupported_and_empty_and_returns_cached_results() {
        let state = CliUpdateState::default();
        state.cache.lock().await.insert(
            VersionSource::Npm(Provider::Codex.package().into()),
            "0.180.0",
        );
        let providers = serde_json::from_value(json!({
            "claude":{"version":" "}, "codex":{"version":"codex-cli 0.179.0"},
            "antigravity":{"version":"1.0.0"}
        }))
        .unwrap();
        let results = state.check(providers, false).await;
        assert_eq!(results.len(), 1);
        assert!(results["codex"].update_available);
        assert!(!results["codex"].can_update_in_app);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn uses_verified_launchers_sibling_npm_and_actual_pi_package() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let temp = tempfile::tempdir().unwrap();
        let bin = temp.path().join("node bin");
        let package = temp.path().join("lib/node_modules/@scope/pi");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(package.join("dist")).unwrap();
        let script = package.join("dist/cli.js");
        fs::write(&script, "").unwrap();
        let binary = bin.join("pi");
        symlink(script, &binary).unwrap();
        let npm = bin.join("npm");
        let state = CliUpdateState::default();
        assert!(state
            .update(Provider::Pi, Some(binary.clone()))
            .await
            .is_err());
        state.set_pi_binary(binary.to_str()).await;
        assert!(state.update(Provider::Pi, Some(npm.clone())).await.is_err());
        assert!(state
            .update(Provider::Pi, None)
            .await
            .unwrap_err()
            .contains("npm i -g"));
        fs::write(
            &npm,
            r#"#!/bin/sh
set -e
[ "${PATH%%:*}/npm" = "$0" ]
[ "$NPM_CONFIG_PROGRESS:$NPM_CONFIG_FUND:$NPM_CONFIG_AUDIT:$CI" = false:false:false:1 ]
printf '%s\n' "$@" > "$0.args"
"#,
        )
        .unwrap();
        fs::set_permissions(&npm, fs::Permissions::from_mode(0o755)).unwrap();
        for name in [
            "@earendil-works/pi-coding-agent",
            "@mariozechner/pi-coding-agent",
        ] {
            fs::write(
                package.join("package.json"),
                json!({"name":name}).to_string(),
            )
            .unwrap();
            let plan = detect(Provider::Pi, &binary);
            assert_eq!(plan.method, "npm");
            assert_eq!(plan.source, VersionSource::Npm(name.to_owned()));
            assert_eq!(plan.display, format!("npm i -g {name}@latest"));
            let result = state
                .update(Provider::Pi, Some(binary.clone()))
                .await
                .unwrap();
            assert_eq!(
                result,
                json!({"updated":true, "command":format!("npm i -g {name}@latest")})
            );
            assert_eq!(
                fs::read_to_string(bin.join("npm.args")).unwrap(),
                format!(
                    "install\n-g\n--no-audit\n--no-fund\n--prefix\n{}\n{name}@latest\n",
                    temp.path().canonicalize().unwrap().display()
                )
            );
        }
        fs::write(
            &npm,
            "#!/bin/sh\necho progress\necho 'bad install' >&2\necho >&2\nexit 1\n",
        )
        .unwrap();
        assert_eq!(
            state.update(Provider::Pi, None).await.unwrap_err(),
            "bad install"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_isolates_stdin_and_prepends_launcher_and_installer_paths() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let binary = root.path().join("Caskroom/tool/1/tool");
        let brew = root.path().join("bin/brew");
        fs::create_dir_all(brew.parent().unwrap()).unwrap();
        fs::write(
            &brew,
            r#"#!/bin/sh
set -e
[ /dev/fd/0 -ef /dev/null ]
[ "$(cat)" = "" ]
[ "$NONINTERACTIVE" = 1 ]
[ "${PATH%%:*}" = "$1" ]
rest=${PATH#*:}
[ "${rest%%:*}/brew" = "$0" ]
"#,
        )
        .unwrap();
        fs::set_permissions(&brew, fs::Permissions::from_mode(0o755)).unwrap();
        let mut plan = detect(Provider::Codex, &binary);
        plan.program = Some(brew);
        plan.args = vec![binary.parent().unwrap().display().to_string()];
        timeout(Duration::from_secs(5), run(plan, &binary))
            .await
            .unwrap()
            .unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn npm_queues_other_providers_and_cancellation_allows_retry() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let bin = temp.path().join("lib/node_modules/fixture");
        fs::create_dir_all(&bin).unwrap();
        let pi = bin.join("pi");
        fs::write(&pi, "").unwrap();
        let npm = bin.join("npm");
        // Starting npm before the Codex lock is released would fail immediately.
        fs::write(&npm, "#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(&npm, fs::Permissions::from_mode(0o644)).unwrap();
        let state = CliUpdateState::default();
        state.set_pi_binary(pi.to_str()).await;
        let codex = detect(Provider::Codex, &bin.join("codex"));
        assert_eq!(codex.lock_key, LockKey::Npm);
        let active = state.lock_installer(codex.lock_key).await;
        {
            let queued = state.update(Provider::Pi, None);
            tokio::pin!(queued);
            tokio::select! {
                biased;
                result = &mut queued => panic!("Pi ran while Codex held npm: {result:?}"),
                _ = tokio::task::yield_now() => {}
            }
            assert_eq!(
                state.update(Provider::Pi, None).await.unwrap_err(),
                "An update is already running for this CLI."
            );
        } // Cancel the queued update.
        fs::set_permissions(&npm, fs::Permissions::from_mode(0o755)).unwrap();
        drop(active);
        let retry = timeout(Duration::from_secs(5), state.update(Provider::Pi, None))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(retry["updated"], true);
    }
}
