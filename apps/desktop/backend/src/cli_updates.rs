//! CLI freshness and installer-specific updates. Display strings never become shell input.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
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

struct Plan {
    method: &'static str,
    package: String,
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
            package,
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
            package,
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
        // Never fall through to another Node installation on PATH.
        let npm = binary.with_file_name(if cfg!(windows) { "npm.cmd" } else { "npm" });
        return Plan {
            method: "npm",
            package,
            display: format!("npm i -g {spec}"),
            program: npm.is_file().then_some(npm),
            args: vec!["install".into(), "-g".into(), spec],
        };
    }
    Plan {
        method: "manual",
        display: if claude {
            "claude update".into()
        } else {
            format!("npm i -g {package}@latest")
        },
        package,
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
    let mut cmd = Command::new(program);
    cmd.current_dir(directory.path())
        .args(plan.args)
        .kill_on_drop(true);
    if let Some(parent) = binary.parent() {
        let path = env::var_os("PATH").unwrap_or_default();
        let paths = std::iter::once(parent.to_owned()).chain(env::split_paths(&path));
        cmd.env("PATH", env::join_paths(paths).map_err(|e| e.to_string())?);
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
struct Cache(HashMap<String, (Instant, String)>);

impl Cache {
    fn insert(&mut self, package: &str, version: &str) {
        self.0.insert(
            package.to_owned(),
            (Instant::now() + TTL, version.to_owned()),
        );
    }

    fn get(&self, package: &str, force: bool) -> Option<String> {
        self.0
            .get(package)
            .filter(|(expires, _)| !force && Instant::now() < *expires)
            .map(|(_, v)| v.clone())
    }
}

#[derive(Clone, Default)]
pub struct CliUpdateState {
    cache: Arc<Mutex<Cache>>,
    running: Arc<Mutex<HashSet<Provider>>>,
    // Pi supports a user-selected launcher. Only accept the one verified by check_pi_status.
    pi_binary: Arc<Mutex<Option<PathBuf>>>,
}

impl CliUpdateState {
    pub(crate) async fn set_pi_binary(&self, binary: Option<&str>) {
        *self.pi_binary.lock().await = binary.map(PathBuf::from);
    }

    async fn latest(&self, package: &str, force: bool) -> Option<String> {
        if let Some(hit) = self.cache.lock().await.get(package, force) {
            return Some(hit);
        }
        let bytes = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .ok()?
            .get(format!("https://registry.npmjs.org/{package}/latest"))
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .bytes()
            .await
            .ok()?;
        let body: Value = serde_json::from_slice(&bytes).ok()?;
        let version = body["version"].as_str()?;
        stable_version(version)?;
        self.cache.lock().await.insert(package, version);
        Some(version.to_owned())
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
        let latest = self.latest(&plan.package, force).await;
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

    pub(crate) async fn update(
        &self,
        provider: Provider,
        requested: Option<PathBuf>,
    ) -> Result<Value, String> {
        if !self.running.lock().await.insert(provider) {
            return Err("An update is already running for this CLI.".into());
        }
        let result = self.update_verified(provider, requested).await;
        self.running.lock().await.remove(&provider);
        result
    }

    async fn update_verified(
        &self,
        provider: Provider,
        requested: Option<PathBuf>,
    ) -> Result<Value, String> {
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
        run(detect(provider, &binary), &binary).await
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
            assert_eq!(cask.display, "brew upgrade --cask codex");
            assert_eq!(cask.args, ["upgrade", "--cask", "codex"]);
            let formula = detect(provider, Path::new("/usr/local/Cellar/tool@2/2/bin/tool"));
            assert_eq!(formula.method, "homebrew-formula");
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
    fn cache_respects_package_force_and_ttl() {
        let mut cache = Cache::default();
        cache.insert("a", "1.2.3");
        assert_eq!(cache.get("a", false).as_deref(), Some("1.2.3"));
        assert_eq!(cache.get("a", true), None);
        assert_eq!(cache.get("b", false), None);
        cache.0.insert("a".into(), (Instant::now(), "1.2.3".into()));
        assert_eq!(cache.get("a", false), None);
    }

    #[tokio::test]
    async fn skips_unsupported_and_empty_and_returns_cached_results() {
        let state = CliUpdateState::default();
        state
            .cache
            .lock()
            .await
            .insert(Provider::Codex.package(), "0.180.0");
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
        fs::write(&npm, "#!/bin/sh\n[ \"${PATH%%:*}/npm\" = \"$0\" ] || exit 1\nprintf '%s\\n' \"$@\" > \"$0.args\"\n").unwrap();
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
            assert_eq!(plan.package, name);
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
                format!("install\n-g\n{name}@latest\n")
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
        state.running.lock().await.insert(Provider::Pi);
        assert!(state
            .update(Provider::Pi, None)
            .await
            .unwrap_err()
            .contains("already running"));
    }
}
