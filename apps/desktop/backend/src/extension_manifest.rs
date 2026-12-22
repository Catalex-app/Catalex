//! The v1 wire format is shared by the offline checker and the desktop host.
use crate::project_storage::ProjectRole;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};

const RESERVED: &[&str] = &[
    "zotero",
    "spelling",
    "manage",
    "core",
    "catalex",
    "extensions",
    "author",
    "reviewer",
];
const FORBIDDEN: &[&str] = &[
    "PATH",
    "HOME",
    "TMPDIR",
    "USER",
    "SHELL",
    "NODE_OPTIONS",
    "PYTHONSTARTUP",
    "PYTHONPATH",
];

pub fn validate_extension_id(id: &str) -> Result<(), String> {
    if !(2..=48).contains(&id.len())
        || !id.as_bytes()[0].is_ascii_lowercase()
        || !id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        || id.ends_with('-')
        || id.contains("--")
        || RESERVED.contains(&id)
    {
        return Err("Use a non-reserved 2–48 character lowercase ID starting with a letter, with digits or single internal hyphens.".into());
    }
    Ok(())
}

// Omission is permitted, explicit JSON null is not.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ExtensionIcon {
    Puzzle,
    BookOpen,
    Globe,
    Search,
    Terminal,
    Sparkles,
    Database,
    FileText,
    Wrench,
    FlaskConical,
    Link,
    Bookmark,
    Shield,
    Cpu,
    Layers,
    Folder,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExtensionRole {
    Welcome,
    Author,
    Reviewer,
}

impl ExtensionRole {
    pub fn matches_project_role(self, role: ProjectRole) -> bool {
        matches!(
            (self, role),
            (Self::Author, ProjectRole::Author) | (Self::Reviewer, ProjectRole::Reviewer)
        )
    }
}

fn author() -> Vec<ExtensionRole> {
    vec![ExtensionRole::Author]
}
fn height() -> u16 {
    140
}
fn timeout() -> u16 {
    30
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionManifest {
    #[serde(
        rename = "$schema",
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub schema: Option<String>,
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub icon: Option<ExtensionIcon>,
    #[serde(default = "author")]
    pub roles: Vec<ExtensionRole>,
    #[serde(default)]
    pub settings: Vec<SettingFieldDef>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub sidebar: Option<SidebarConfig>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub mcp: Option<McpServerConfig>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SettingFieldDef {
    pub id: String,
    pub label: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub description: Option<String>,
    // The tagged enum rejects every remaining property outside the selected variant.
    #[serde(flatten)]
    pub kind: SettingKind,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum SettingKind {
    Boolean {
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        default: Option<bool>,
    },
    String {
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        default: Option<String>,
    },
    Number {
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        default: Option<f64>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        min: Option<f64>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        max: Option<f64>,
    },
    Select {
        options: Vec<String>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        default: Option<String>,
    },
    Secret {},
}

pub(crate) const MAX_SETTING_BYTES: usize = 8192;

impl McpServerConfig {
    // Check each append before allocating expanded text. Substitutions are never re-expanded.
    pub(crate) fn expand(
        &self,
        dir: &str,
        settings: &BTreeMap<String, Value>,
        secrets: &BTreeMap<String, String>,
    ) -> Result<(Vec<String>, BTreeMap<String, String>), String> {
        const LIMIT: usize = 16 * 1024;
        fn append(out: &mut String, part: &str, remaining: &mut usize) -> Result<(), String> {
            *remaining = remaining
                .checked_sub(part.len())
                .ok_or("MCP launch exceeds total byte limit.")?;
            if part.len() > LIMIT - out.len() || part.contains('\0') {
                return Err("Invalid or oversized MCP launch value.".into());
            }
            out.push_str(part);
            Ok(())
        }
        let mut remaining = LIMIT;
        let mut args = vec![];
        for arg in &self.args {
            let mut value = String::new();
            for (i, part) in arg.split("${extensionDir}").enumerate() {
                if i != 0 {
                    append(&mut value, dir, &mut remaining)?;
                }
                append(&mut value, part, &mut remaining)?;
            }
            args.push(value);
        }
        let mut env = BTreeMap::new();
        remaining = 64 * 1024;
        for (key, template) in &self.env {
            remaining = remaining
                .checked_sub(key.len() + 1)
                .ok_or("MCP environment exceeds 64 KiB.")?;
            let mut value = String::new();
            let mut parts = template.split("${");
            append(&mut value, parts.next().unwrap_or_default(), &mut remaining)?;
            for part in parts {
                let (reference, rest) = part.split_once('}').ok_or("Invalid MCP environment.")?;
                if let Some(id) = reference.strip_prefix("secret:") {
                    if let Some(secret) = secrets.get(id) {
                        append(&mut value, secret, &mut remaining)?;
                    }
                } else if let Some(id) = reference.strip_prefix("setting:") {
                    if let Some(v) = settings.get(id) {
                        match v {
                            Value::String(s) => append(&mut value, s, &mut remaining)?,
                            _ => append(&mut value, &v.to_string(), &mut remaining)?,
                        }
                    }
                }
                append(&mut value, rest, &mut remaining)?;
            }
            env.insert(key.clone(), value);
        }
        Ok((args, env))
    }
}

impl SettingKind {
    pub fn secret(&self) -> bool {
        matches!(self, Self::Secret {})
    }
    pub fn default_value(&self) -> Option<Value> {
        match self {
            Self::Boolean { default } => Some(Value::Bool(default.unwrap_or(false))),
            Self::String { default } | Self::Select { default, .. } => {
                default.clone().map(Value::String)
            }
            Self::Number { default, .. } => default.map(Value::from),
            Self::Secret {} => None,
        }
    }
    pub fn accepts(&self, value: &Value) -> bool {
        if value.as_str().is_some_and(|s| s.len() > MAX_SETTING_BYTES) {
            return false;
        }
        match self {
            Self::Boolean { .. } => value.is_boolean(),
            Self::String { .. } => value.is_string(),
            Self::Number { min, max, .. } => value
                .as_f64()
                .is_some_and(|v| min.is_none_or(|n| v >= n) && max.is_none_or(|n| v <= n)),
            Self::Select { options, .. } => value
                .as_str()
                .is_some_and(|v| options.iter().any(|s| s == v)),
            Self::Secret {} => false,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SidebarConfig {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub title: Option<String>,
    #[serde(default = "height")]
    pub default_height: u16,
    pub items: Vec<SidebarItem>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum SidebarItem {
    Status {
        label: String,
        value: String,
    },
    Action {
        label: String,
        action: SidebarAction,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum SidebarAction {
    OpenSettings {},
    CopyText {
        text: String,
    },
    OpenUrl {
        url: String,
    },
    McpTool {
        tool: String,
        #[serde(default)]
        arguments: BTreeMap<String, Value>,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpServerConfig {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub prompt_rule: Option<String>,
    #[serde(default = "timeout")]
    pub timeout_seconds: u16,
}

#[derive(Debug, Serialize)]
pub struct ValidationDiagnostic {
    pub severity: &'static str,
    pub field: String,
    pub message: String,
}

impl ValidationDiagnostic {
    pub fn error(field: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            severity: "error",
            field: field.into(),
            message: message.into(),
        }
    }
}

fn valid_key(key: &str, env: bool) -> bool {
    (env || key.len() <= 48)
        && key
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphabetic() || (env && b == b'_'))
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || (!env && b == b'-'))
}

fn valid_url(url: &str) -> bool {
    url.strip_prefix("https://")
        .is_some_and(|s| !s.is_empty() && !s.starts_with('/'))
        && !url.contains(|c: char| c.is_whitespace() || c.is_control() || c == '\\')
        && reqwest::Url::parse(url).is_ok_and(|url| url.has_host())
}

impl ExtensionManifest {
    pub(crate) fn declares_secret(&self, key: &str) -> bool {
        self.settings.iter().any(|f| f.id == key && f.kind.secret())
    }

    pub fn validate(&self) -> Vec<ValidationDiagnostic> {
        let mut errors = Vec::new();
        let mut check = |ok: bool, field: &str, message: &str| {
            if !ok && errors.len() < 64 {
                errors.push(ValidationDiagnostic::error(field, message));
            }
        };
        check(
            self.schema_version == 1,
            "schemaVersion",
            "Only schema version 1 is supported.",
        );
        if let Err(reason) = validate_extension_id(&self.id) {
            check(false, "id", &reason);
        }
        for (field, s, max) in [
            ("name", &self.name, 64),
            ("description", &self.description, 240),
        ] {
            check(
                !s.is_empty() && s.trim() == s && s.chars().count() <= max,
                field,
                &format!("Use 1–{max} characters without surrounding whitespace."),
            );
        }
        check(
            (1..=32).contains(&self.version.len())
                && self.version.bytes().all(|b| b.is_ascii_graphic()),
            "version",
            "Use 1–32 printable ASCII characters without spaces.",
        );
        check(
            (1..=3).contains(&self.roles.len())
                && self.roles.iter().collect::<HashSet<_>>().len() == self.roles.len(),
            "roles",
            "Choose at least one role without duplicates.",
        );
        check(
            self.settings.len() <= 24,
            "settings",
            "At most 24 settings are allowed.",
        );
        let mut fields = BTreeMap::new();
        for (i, f) in self.settings.iter().take(24).enumerate() {
            let path = format!("settings[{i}]");
            check(
                valid_key(&f.id, false) && fields.insert(f.id.as_str(), f.kind.secret()).is_none(),
                &format!("{path}.id"),
                "Invalid or duplicate setting ID.",
            );
            check(
                !f.label.is_empty() && f.label.trim() == f.label && f.label.chars().count() <= 80,
                &format!("{path}.label"),
                "Use 1–80 characters without surrounding whitespace.",
            );
            match &f.kind {
                SettingKind::Number {
                    min: Some(min),
                    max: Some(max),
                    ..
                } => check(min <= max, &path, "Minimum exceeds maximum."),
                SettingKind::Select { options, .. } => {
                    let mut seen = HashSet::new();
                    check(
                        (1..=50).contains(&options.len())
                            && options.iter().all(|v| {
                                v.len() <= MAX_SETTING_BYTES
                                    && !v.trim().is_empty()
                                    && seen.insert(v)
                            }),
                        &format!("{path}.options"),
                        "Choose 1–50 unique non-empty options.",
                    );
                }
                _ => {}
            }
            check(
                f.kind.default_value().is_none_or(|v| f.kind.accepts(&v)),
                &format!("{path}.default"),
                "Default is outside the allowed values.",
            );
        }
        if let Some(sidebar) = &self.sidebar {
            if let Some(title) = &sidebar.title {
                check(
                    !title.is_empty() && title.trim() == title && title.chars().count() <= 64,
                    "sidebar.title",
                    "Use 1–64 characters without surrounding whitespace.",
                );
            }
            check(
                (80..=360).contains(&sidebar.default_height),
                "sidebar.defaultHeight",
                "Use a height of 80–360.",
            );
            check(
                sidebar.items.len() <= 16,
                "sidebar.items",
                "At most 16 items are allowed.",
            );
            for (i, item) in sidebar.items.iter().take(16).enumerate() {
                let item_path = format!("sidebar.items[{i}]");
                match item {
                    SidebarItem::Status { label, value } => {
                        check(
                            !label.is_empty()
                                && label.trim() == label
                                && label.chars().count() <= 80,
                            &format!("{item_path}.label"),
                            "Use 1–80 characters without surrounding whitespace.",
                        );
                        check(
                            !value.is_empty()
                                && value.trim() == value
                                && value.chars().count() <= 160,
                            &format!("{item_path}.value"),
                            "Use 1–160 characters without surrounding whitespace.",
                        );
                        continue;
                    }
                    SidebarItem::Action { label, .. } => {
                        check(
                            !label.is_empty()
                                && label.trim() == label
                                && label.chars().count() <= 80,
                            &format!("{item_path}.label"),
                            "Use 1–80 characters without surrounding whitespace.",
                        );
                    }
                }
                let SidebarItem::Action { action, .. } = item else {
                    continue;
                };
                let path = format!("sidebar.items[{i}].action");
                match action {
                    SidebarAction::OpenSettings {} => {}
                    SidebarAction::OpenUrl { url } => check(
                        valid_url(url),
                        &path,
                        "Use a valid https:// URL without whitespace or control characters.",
                    ),
                    SidebarAction::CopyText { text } => check(
                        !text.trim().is_empty() && text.chars().count() <= 4096,
                        &path,
                        "Copy text must contain 1–4096 characters.",
                    ),
                    SidebarAction::McpTool { tool, .. } => check(
                        self.mcp.is_some()
                            && (1..=64).contains(&tool.len())
                            && tool
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
                        &path,
                        "Declare MCP and a valid tool name of 1–64 characters.",
                    ),
                }
            }
        }
        if let Some(m) = &self.mcp {
            let defaults = self
                .settings
                .iter()
                .filter_map(|f| Some((f.id.clone(), f.kind.default_value()?)))
                .collect();
            check(
                m.expand("", &defaults, &BTreeMap::new()).is_ok(),
                "mcp",
                "Invalid or oversized MCP arguments or environment.",
            );
            let c = &m.command;
            check(
                !c.trim().is_empty()
                    && !c.contains(['\0', '\r', '\n', '\\', ':'])
                    && !c.starts_with('/')
                    && !c.split('/').any(|s| matches!(s, ".." | ""))
                    && !c.ends_with("/.")
                    && c != ".",
                "mcp.command",
                "Use an executable name or a relative path inside the extension.",
            );
            check(
                m.args.len() <= 32 && !m.args.iter().any(|a| a.contains('\0')),
                "mcp.args",
                "Use at most 32 arguments without NUL.",
            );
            check(
                m.prompt_rule
                    .as_ref()
                    .is_none_or(|v| v.chars().count() <= 600),
                "mcp.promptRule",
                "Use at most 600 characters.",
            );
            check(
                (5..=120).contains(&m.timeout_seconds),
                "mcp.timeoutSeconds",
                "Use a timeout of 5–120 seconds.",
            );
            for (key, value) in &m.env {
                let upper = key.to_ascii_uppercase();
                check(
                    valid_key(key, true)
                        && !FORBIDDEN.contains(&upper.as_str())
                        && !["LD_", "DYLD_", "CATALEX_"]
                            .iter()
                            .any(|p| upper.starts_with(p)),
                    "mcp.env",
                    "Invalid or forbidden environment key.",
                );
                let valid = value.split("${").skip(1).all(|part| {
                    let Some((reference, _)) = part.split_once('}') else {
                        return false;
                    };
                    let Some((kind, id)) = reference.split_once(':') else {
                        return false;
                    };
                    matches!(kind, "setting" | "secret")
                        && fields.get(id) == Some(&(kind == "secret"))
                });
                check(
                    valid && !value.contains('\0'),
                    "mcp.env",
                    "Invalid value or undeclared or mismatched setting/secret reference.",
                );
            }
        }
        errors
    }
}

pub fn mcp_signature(digest: &str, manifest: &ExtensionManifest) -> Option<String> {
    let m = manifest.mcp.as_ref()?;
    let bytes = serde_json::to_vec(&(digest, &manifest.roles, &m.command, &m.args, &m.env)).ok()?;
    Some(format!("{:x}", Sha256::digest(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    type TestResult = Result<(), Box<dyn std::error::Error>>;

    fn minimal() -> Value {
        json!({"schemaVersion":1,"id":"demo-2","name":"Example","description":"Example extension","version":"1.0"})
    }
    fn full() -> Value {
        let mut doc = minimal();
        doc["$schema"] = json!("./extension.schema.json");
        doc["icon"] = json!("book-open");
        doc["roles"] = json!(["author", "reviewer"]);
        doc["settings"] = json!([
            {"id":"active","type":"boolean","label":"Active","default":true},
            {"id":"title","type":"string","label":"Title","default":"hello","description":"Heading"},
            {"id":"size","type":"number","label":"Size","min":1,"max":5,"default":3},
            {"id":"mode","type":"select","label":"Mode","options":["a","b"],"default":"a"},
            {"id":"token","type":"secret","label":"Token"}
        ]);
        doc["sidebar"] = json!({"title":"Demo","items":[
            {"type":"status","label":"Ready","value":"Yes"},
            {"type":"action","label":"Settings","action":{"type":"open_settings"}},
            {"type":"action","label":"Copy","action":{"type":"copy_text","text":"value"}},
            {"type":"action","label":"Go","action":{"type":"open_url","url":"https://example.org"}},
            {"type":"action","label":"Find","action":{"type":"mcp_tool","tool":"find_item","arguments":{"q":"test"}}}
        ]});
        doc["mcp"] = json!({"command":"node","args":["${extensionDir}/index.js"],"env":{"TOKEN":"Bearer ${secret:token}","TITLE":"${setting:title}"},"promptRule":"Look up titles."});
        doc
    }

    #[test]
    fn omitted_boolean_default_is_false() {
        let setting = SettingKind::Boolean { default: None };
        assert_eq!(setting.default_value(), Some(json!(false)));
    }

    #[test]
    fn bounds_expansion_and_defaults_before_launch() -> TestResult {
        let mut doc = full();
        doc["settings"][1]["default"] = json!("x".repeat(8193));
        reject(doc.clone());
        doc["settings"][1]["default"] = json!("x".repeat(8192));
        doc["mcp"]["env"]["TITLE"] = json!("${setting:title}".repeat(3));
        reject(doc);
        let mut m: McpServerConfig = serde_json::from_value(full()["mcp"].clone())?;
        let secrets = BTreeMap::from([("token".into(), "x".repeat(8192))]);
        m.env = BTreeMap::from([("TOKEN".into(), "${secret:token}".repeat(3))]);
        assert!(m.expand("", &BTreeMap::new(), &secrets).is_err());
        m.env = (0..8)
            .map(|i| (format!("K{i}"), "${secret:token}".into()))
            .collect();
        assert!(m.expand("", &BTreeMap::new(), &secrets).is_err());
        m.env.clear();
        m.args = vec!["${extensionDir}".repeat(1025)];
        assert!(m
            .expand(&"x".repeat(16), &BTreeMap::new(), &secrets)
            .is_err());
        Ok(())
    }

    fn reject(doc: Value) {
        if let Ok(m) = serde_json::from_value::<ExtensionManifest>(doc.clone()) {
            assert!(!m.validate().is_empty(), "unexpectedly accepted {doc}");
        }
    }

    #[test]
    fn welcome_is_an_extension_place_only() -> TestResult {
        for roles in [json!(["welcome"]), json!(["welcome", "author", "reviewer"])] {
            let mut doc = full();
            doc["roles"] = roles.clone();
            let manifest: ExtensionManifest = serde_json::from_value(doc)?;
            assert!(manifest.validate().is_empty());
            assert_eq!(json!(manifest.roles), roles);
        }
        assert!(serde_json::from_value::<ProjectRole>(json!("welcome")).is_err());
        Ok(())
    }

    #[test]
    fn defaults_and_trust_signature() -> TestResult {
        let basic: ExtensionManifest = serde_json::from_value(minimal())?;
        assert_eq!(basic.roles, [ExtensionRole::Author]);
        assert!(basic.validate().is_empty());
        assert!(mcp_signature("abc", &basic).is_none());
        let mut m: ExtensionManifest = serde_json::from_value(full())?;
        assert!(m.validate().is_empty());
        assert_eq!(m.sidebar.as_ref().ok_or("sidebar")?.default_height, 140);
        assert_eq!(m.mcp.as_ref().ok_or("mcp")?.timeout_seconds, 30);
        let sig = mcp_signature("abc", &m).ok_or("signature")?;
        assert_eq!(sig.len(), 64);
        assert_ne!(mcp_signature("def", &m).as_ref(), Some(&sig));
        m.roles.pop();
        assert_ne!(mcp_signature("abc", &m).as_ref(), Some(&sig));
        Ok(())
    }

    #[test]
    fn rejects_reserved_invalid_ids_and_unknown_fields() {
        for id in RESERVED.iter().copied().chain([
            "",
            "a",
            "1a",
            "a--b",
            "abc-",
            "AZ",
            "a_b",
            "a/b",
            "../a",
            "a\\b",
            &"x".repeat(49),
        ]) {
            assert!(validate_extension_id(id).is_err(), "{id}");
        }
        for path in [
            "",
            "/mcp",
            "/sidebar",
            "/sidebar/items/0",
            "/sidebar/items/1/action",
            "/settings/0",
            "/settings/4",
        ] {
            let mut doc = full();
            if let Some(item) = doc.pointer_mut(path) {
                item["extra"] = json!(true);
            }
            reject(doc);
        }
    }

    #[test]
    fn rejects_invalid_manifest_and_setting_values() -> TestResult {
        for (path, value) in [
            ("/schemaVersion", json!(2)),
            ("/name", json!(" ")),
            ("/version", json!("a b")),
            ("/description", json!("x".repeat(241))),
            ("/roles", json!([])),
            ("/roles", json!(["welcome", "reviewer", "welcome"])),
            ("/roles", json!(["unknown"])),
            ("/roles", json!(["author", "author"])),
            ("/icon", json!("invalid")),
            ("/icon", Value::Null),
            ("/settings/0/id", json!("title")),
            ("/settings/1/id", json!("_bad")),
            ("/settings/0/default", json!("yes")),
            ("/settings/2/min", json!(8)),
            ("/settings/2/default", json!(6)),
            ("/settings/3/options", json!(["a", "a"])),
            ("/settings/3/options", json!(["a", " "])),
            ("/settings/3/default", json!("c")),
            ("/sidebar/items/2/action/text", json!("")),
            ("/sidebar/items/4/action/tool", json!("bad.tool")),
            ("/mcp/args", json!(vec!["arg"; 33])),
            ("/mcp/promptRule", json!("x".repeat(601))),
        ] {
            let mut doc = full();
            *doc.pointer_mut(path).ok_or("missing test field")? = value;
            reject(doc);
        }
        for default in [Value::Null, json!("secret")] {
            let mut doc = full();
            doc["settings"][4]["default"] = default;
            reject(doc);
        }
        let mut doc = full();
        doc.as_object_mut().ok_or("manifest")?.remove("mcp");
        reject(doc);
        for url in [
            "javascript:alert(1)",
            "file:///test",
            "http://example.org",
            "zotero://a",
            "https://",
            "https:///a",
            "https://a b",
            "https://a\n",
        ] {
            let mut doc = full();
            doc["sidebar"]["items"][3]["action"]["url"] = json!(url);
            reject(doc);
        }
        Ok(())
    }

    #[test]
    fn restricts_mcp_commands_environment_and_references() {
        for key in FORBIDDEN.iter().copied().chain([
            "Path",
            "LD_PRELOAD",
            "DYLD_LIBRARY_PATH",
            "CATALEX_TOKEN",
            "0BAD",
            "BAD-KEY",
        ]) {
            let mut doc = full();
            doc["mcp"]["env"][key] = json!("x");
            reject(doc);
        }
        for value in [
            "${setting:missing}",
            "${secret:unknown}",
            "${secret:mode}",
            "${setting:token}",
            "${setting:title} ${secret:bad}",
            "${secret:token",
        ] {
            let mut doc = full();
            doc["mcp"]["env"]["TOKEN"] = json!(value);
            reject(doc);
        }
        for command in [
            "",
            "  ",
            "./../escape",
            "folder/../server",
            "/tmp/server",
            "a\nb",
            "a\0b",
            "..\\server",
        ] {
            let mut doc = full();
            doc["mcp"]["command"] = json!(command);
            reject(doc);
        }
    }

    #[test]
    fn sdk_schema_matches_wire_contract() -> TestResult {
        let schema: Value = serde_json::from_str(include_str!(
            "../resources/catalex/extensions-sdk/extension.schema.json"
        ))?;
        let props = &schema["properties"];
        let defs = &schema["$defs"];
        let manifest: ExtensionManifest = serde_json::from_value(full())?;
        let wire = serde_json::to_value(manifest)?;
        let keys = |v: &Value| {
            v.as_object()
                .into_iter()
                .flat_map(|o| o.keys().cloned())
                .collect::<HashSet<_>>()
        };
        assert_eq!(keys(props), keys(&wire));
        for name in ["sidebar", "mcp"] {
            assert_eq!(keys(&defs[name]["properties"]), keys(&wire[name]));
        }
        assert_eq!(props["id"]["not"]["enum"], json!(RESERVED));
        let icons = props["icon"]["enum"].as_array().ok_or("icons")?;
        assert_eq!(icons.len(), 16);
        for i in icons {
            let _: ExtensionIcon = serde_json::from_value(i.clone())?;
        }
        assert_eq!(props["schemaVersion"]["const"], 1);
        let roles = &props["roles"];
        assert_eq!(
            roles["items"]["enum"],
            json!([
                ExtensionRole::Welcome,
                ExtensionRole::Author,
                ExtensionRole::Reviewer
            ])
        );
        assert_eq!(roles["minItems"], 1);
        assert_eq!(roles["maxItems"], 3);
        assert_eq!(roles["uniqueItems"], true);
        assert_eq!(props["roles"]["default"], json!(author()));
        assert_eq!(props["settings"]["maxItems"], 24);
        assert_eq!(
            defs["setting"]["oneOf"][3]["properties"]["options"]["maxItems"],
            50
        );
        let side = &defs["sidebar"]["properties"];
        assert_eq!(side["items"]["maxItems"], 16);
        assert_eq!(
            side["defaultHeight"],
            json!({"type":"integer","minimum":80,"maximum":360,"default":height()})
        );
        let mcp = &defs["mcp"]["properties"];
        assert_eq!(
            mcp["timeoutSeconds"],
            json!({"type":"integer","minimum":5,"maximum":120,"default":timeout()})
        );
        assert_eq!(mcp["args"]["maxItems"], 32);
        assert_eq!(mcp["promptRule"]["maxLength"], 600);
        for (field, n) in [("name", 64), ("version", 32), ("description", 240)] {
            assert_eq!(props[field]["maxLength"], n);
        }
        Ok(())
    }
}
