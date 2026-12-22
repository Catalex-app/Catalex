//! Built-in workspace extensions. Reject unsupported roles before reading settings.
use crate::{host::ServiceContext, project_storage::ProjectRole, workspace_mcp::ToolDef};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tokio_util::sync::CancellationToken;

pub(crate) struct BuiltinExtension {
    pub id: &'static str,
    pub roles: &'static [ProjectRole],
    pub tools: &'static [ToolDef],
    pub auto_approve_tool: fn(&str, ProjectRole) -> bool,
    is_enabled: fn(&ServiceContext, &str) -> bool,
    is_tool_enabled: fn(&ServiceContext, &str) -> bool,
    pub prompt_rule: fn(ProjectRole, &[&str]) -> Option<String>,
    policy: fn(&ServiceContext) -> &ExtensionPolicy,
}

impl BuiltinExtension {
    pub fn supports_role(&self, role: ProjectRole) -> bool {
        self.roles.contains(&role)
    }

    fn is_enabled_for_role(&self, service: &ServiceContext, root: &str) -> bool {
        self.supports_role(service.agent_project_role()) && (self.is_enabled)(service, root)
    }

    pub fn enabled_tools(&self, service: &ServiceContext) -> Vec<&'static ToolDef> {
        self.tools
            .iter()
            .filter(|tool| (self.is_tool_enabled)(service, tool.name))
            .collect()
    }

    pub fn revocation(
        &self,
        service: &ServiceContext,
        project: PathBuf,
        tool: &'static str,
    ) -> CancellationToken {
        (self.policy)(service)
            .projects
            .lock()
            .unwrap()
            .entry((project, tool))
            .or_default()
            .clone()
    }
}

const ZOTERO: BuiltinExtension = BuiltinExtension {
    id: "zotero",
    roles: &[ProjectRole::Author],
    tools: crate::zotero::TOOLS,
    auto_approve_tool: |name, role| {
        role == ProjectRole::Author
            && matches!(name, "zotero_browse" | "zotero_search" | "zotero_get_item")
    },
    is_enabled: |service, root| service.zotero.is_project_enabled(service, root),
    is_tool_enabled: |service, name| service.zotero.is_agent_tool_enabled(name),
    prompt_rule: |role, tools| match role {
        ProjectRole::Author => crate::agent_prompt::author_zotero_rule(tools),
        ProjectRole::Reviewer => None,
    },
    policy: |service| &service.zotero.policy,
};

pub(crate) const BUILTIN_EXTENSIONS: &[BuiltinExtension] = &[ZOTERO];

pub(crate) fn find_extension(id: &str) -> Option<&'static BuiltinExtension> {
    BUILTIN_EXTENSIONS.iter().find(|ext| ext.id == id)
}

pub(crate) fn extension_supports_role(id: &str, role: ProjectRole) -> bool {
    find_extension(id).is_some_and(|ext| ext.supports_role(role))
}

pub(crate) fn enabled_extensions<'a>(
    service: &'a ServiceContext,
    root: &'a str,
) -> impl Iterator<Item = &'static BuiltinExtension> + 'a {
    BUILTIN_EXTENSIONS
        .iter()
        .filter(move |ext| ext.is_enabled_for_role(service, root))
}

// A disable cancels the old token permanently, even if a second write re-enables
// the project before the next tool call. Other projects keep their approvals.
#[derive(Default)]
pub(crate) struct ExtensionPolicy {
    generation: AtomicU64,
    projects: Mutex<HashMap<(PathBuf, &'static str), CancellationToken>>,
}

impl ExtensionPolicy {
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub fn committed(&self, project: Option<&Path>, enabled: bool) {
        self.commit_tools(project, |_| enabled);
    }

    pub fn commit_tools(&self, project: Option<&Path>, enabled: impl Fn(&str) -> bool) {
        self.projects.lock().unwrap().retain(|(path, name), token| {
            if project.is_none_or(|root| root == path) && !enabled(name) {
                token.cancel();
                return false;
            }
            true
        });
        self.generation.fetch_add(1, Ordering::Release);
    }
}

pub(crate) fn generation(service: &ServiceContext) -> u64 {
    BUILTIN_EXTENSIONS
        .iter()
        .filter(|ext| ext.supports_role(service.agent_project_role()))
        .map(|ext| (ext.policy)(service).generation())
        .sum::<u64>()
        .wrapping_add(service.custom_extensions.policy_generation())
}

pub(crate) fn custom_tool_public_name(ext_id: &str, tool_name: &str) -> String {
    format!("ext_{}__{tool_name}", ext_id.replace('-', "_"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn extension_ids_and_workspace_tool_names_are_unique() {
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for tool in crate::workspace_mcp::baseline_tools() {
            assert!(names.insert(tool.name), "{}", tool.name);
        }
        for ext in BUILTIN_EXTENSIONS {
            assert!(ids.insert(ext.id), "{}", ext.id);
            for tool in ext.tools {
                assert!(names.insert(tool.name), "{}", tool.name);
            }
        }
    }

    #[test]
    fn zotero_is_author_only() {
        let ext = find_extension("zotero").unwrap();
        assert!(ext.supports_role(ProjectRole::Author));
        assert!(!ext.supports_role(ProjectRole::Reviewer));
        for mask in 0..8 {
            let active: Vec<_> = ext
                .tools
                .iter()
                .enumerate()
                .filter(|(i, _)| mask & (1 << i) != 0)
                .map(|(_, tool)| tool.name)
                .collect();
            assert_eq!((ext.prompt_rule)(ProjectRole::Reviewer, &active), None);
            let rule = (ext.prompt_rule)(ProjectRole::Author, &active);
            assert_eq!(rule.is_some(), mask != 0);
            for tool in ext.tools {
                assert_eq!(
                    rule.as_deref().unwrap_or_default().contains(tool.name),
                    active.contains(&tool.name)
                );
            }
        }
        for tool in ext.tools {
            assert!((ext.auto_approve_tool)(tool.name, ProjectRole::Author));
            assert!(!(ext.auto_approve_tool)(tool.name, ProjectRole::Reviewer));
        }
        assert!(!(ext.auto_approve_tool)("future_tool", ProjectRole::Author));
    }
}
