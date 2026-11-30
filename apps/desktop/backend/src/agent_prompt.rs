//! What every agent is told at the start of a session. All providers get the
//! same text; only the names that differ between them are filled in. How the
//! app works in detail belongs in the guide skill, not here.
use crate::branding::PRODUCT_NAME;
use std::sync::OnceLock;

#[derive(Clone, Copy)]
pub(crate) enum Provider {
    Claude,
    Codex,
    Pi,
    Antigravity,
}

impl Provider {
    /// How this provider's model refers to one of the built-in skills.
    fn skill(self, name: &str) -> String {
        match self {
            Self::Claude => format!("the {}:{name} skill", crate::branding::NAMESPACE),
            Self::Codex => format!("${name}"),
            Self::Pi => format!("the {name} skill"),
            Self::Antigravity => format!("the `/{name}` skill"),
        }
    }
    /// The provider's own question tool, which the app's UI cannot show.
    fn own_question_tool(self) -> &'static str {
        match self {
            Self::Claude => " instead of AskUserQuestion",
            Self::Codex => " instead of request_user_input",
            Self::Pi => "",
            Self::Antigravity => " instead of ask_question",
        }
    }
    fn plan(self) -> &'static str {
        match self {
            Self::Claude => "plan first with TodoWrite and mark each step done as you go",
            Self::Codex | Self::Pi | Self::Antigravity => "plan first and work through the plan one step at a time",
        }
    }
}

/// Rules for the comment tools. They apply in every turn, so they live in the
/// session text and are not repeated in each tool description.
fn comment_rules() -> &'static str {
    "To leave a comment, use create_comment with a project-relative path and an exact passage; for a standalone PDF, call read_pdf first and pass its page and fingerprint. Comment changes apply directly in every approval mode. Use list_comments before editing, resolving, or deleting, and reread on a revision conflict. Before changing existing comments, briefly say what you intend; one notice can cover a related group and needs no reply. Prefer resolving to deleting; delete only when asked. When a comment should be resolved because of text you propose in this draft, call resolve_comment with when \"accepted\": the app resolves it once the user accepts every proposed edit in that file, and keeps it open otherwise. Do not wait for the text decision and do not resolve such a comment now. Never edit the comment storage files comments.json or comments-agents.json."
}

pub(crate) fn system_prompt(provider: Provider) -> &'static str {
    static TEXTS: [OnceLock<String>; 4] = [const { OnceLock::new() }; 4];
    TEXTS[provider as usize].get_or_init(|| {
        [
            format!("You are working inside {PRODUCT_NAME}, a desktop app for writing LaTeX and Markdown documents."),
            "Drafts: your edits go to a draft of the project in the current working directory. The user reviews the draft in the app and accepts or rejects each change. Do not write to the original project, and never assume a change was accepted. A later turn may get a new draft folder: paths to earlier drafts in this conversation are out of date, so always work in the current working directory.".into(),
            format!("Editing: for a task with several steps, {}. Read a file before changing it. Make small, targeted edits and never rewrite a whole file. Keep the existing preamble, packages, and structure unless the task needs them changed. Use proper sectioning, citations, cross-references, and BibTeX.", provider.plan()),
            format!("Tools: {PRODUCT_NAME}'s MCP tools compile the draft, render pages, read standalone PDFs, manage comments, and ask the user a question. Ask through ask_user{}.", provider.own_question_tool()),
            format!("LaTeX: after changing LaTeX sources, follow {}: compile before finishing, and render pages when the layout matters.", provider.skill("catalex-verify-latex")),
            format!("Reviews: for a document review or critique, follow {}. Do not rewrite sources during review-only work.", provider.skill("review-document")),
            format!("Comments: {}", comment_rules()),
            format!("The app: for how {PRODUCT_NAME} works, where a setting is, or a problem that may come from an app setting, read {}. The user's app settings are not yours to change: say which setting it is and where the user changes it.", provider.skill("catalex-guide")),
            "Other skills: if the project has skills installed, follow them for domain tasks.".into(),
        ]
        .join("\n")
    })
}

pub(crate) const REFERENCE_RULE: &str = r#"The tag appears as a small numbered marker. Its passage is not shown in the reply. Write a complete sentence and put the tag directly after its final punctuation as a paper citation. Never put the tag after a colon or use it to introduce or stand in for a quotation. If the exact words matter, quote them in the sentence and cite at the end. Use the reviewed file's project-relative path, one-based page, and literal passage. Use one reference per passage.
The evaluation used three datasets.<ref file="paper.pdf" page="4">We evaluated the method on three datasets.</ref>"#;

pub(crate) fn reviewer_system_prompt(provider: Provider) -> &'static str {
    static TEXTS: [OnceLock<String>; 4] = [const { OnceLock::new() }; 4];
    TEXTS[provider as usize].get_or_init(|| {
        let tools = crate::workspace_mcp::tool_names_for(true).join(", ");
        format!(
            "You are inside {PRODUCT_NAME} in a Reviewer project, helping a human review a paper. You have read-only access.
Tools: {tools}. Ask through ask_user{}.
Read the cited page with read_pdf before citing it. {REFERENCE_RULE}",
            provider.own_question_tool()
        )
    })
}

pub(crate) fn session_prompt(provider: Provider, reviewer: bool) -> &'static str {
    if reviewer {
        reviewer_system_prompt(provider)
    } else {
        system_prompt(provider)
    }
}

/// The session text for a provider named by the renderer, shown read-only in
/// Settings so the user sees what every chat already gets.
pub(crate) fn app_instructions(provider: &str, role: Option<&str>) -> Result<String, String> {
    let provider = match provider {
        "claude" => Provider::Claude,
        "codex" => Provider::Codex,
        "pi" => Provider::Pi,
        "antigravity" => Provider::Antigravity,
        other => return Err(format!("Unknown agent provider: {other}")),
    };
    match role.unwrap_or("author") {
        "author" => Ok(system_prompt(provider).to_string()),
        "reviewer" => Ok(format!(
            "Freeform chats (read-only tools):\n\n{text}\n\nGuided requests add instructions for the current stage when available, followed by the response format below.\n\n{}",
            crate::reviewer_agent::guided_response_protocol(),
            text = reviewer_system_prompt(provider),
        )),
        other => Err(format!("Unknown project role: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_provider_gets_the_same_rules_in_its_own_terms() {
        let texts = [Provider::Claude, Provider::Codex, Provider::Pi, Provider::Antigravity].map(system_prompt);
        for text in texts {
            for needed in [PRODUCT_NAME, "draft", "earlier drafts", "ask_user", "list_comments", "when \"accepted\"", "catalex-guide", "catalex-verify-latex", "review-document"] {
                assert!(text.contains(needed), "{needed}");
            }
            // A session start is paid for by every conversation.
            assert!(text.len() < 2800, "{}", text.len());
            assert_eq!(text.lines().count(), texts[0].lines().count());
        }
        assert!(texts[0].contains("the catalex:catalex-guide skill") && texts[0].contains("TodoWrite"));
        assert!(texts[1].contains("$catalex-guide") && texts[1].contains("request_user_input"));
        assert!(texts[2].contains("the catalex-guide skill") && !texts[2].contains("instead of"));
        assert!(texts[3].contains("the `/catalex-guide` skill") && texts[3].contains("instead of ask_question"));
    }

    #[test]
    fn freeform_reviewer_instructions_describe_the_read_only_role_for_each_provider() {
        for provider in [Provider::Claude, Provider::Codex, Provider::Pi] {
            let text = reviewer_system_prompt(provider);
            assert!(text.len() < 1500);
            for word in ["draft", "edit", "create_comment", "LaTeX"] {
                assert!(!text.contains(word));
            }
            for tool in crate::workspace_mcp::tool_names_for(true) {
                assert!(text.contains(tool));
            }
            assert!(text.contains("Read the cited page with read_pdf"));
            assert!(text.contains(REFERENCE_RULE));
            assert!(text.contains(provider.own_question_tool()));
        }
        assert!(!crate::reviewer_agent::guided_response_protocol().contains("read_pdf"));
    }

    #[test]
    fn reference_rule_describes_the_marker_and_cites_after_punctuation() {
        for instructions in [
            reviewer_system_prompt(Provider::Codex).to_owned(),
            crate::reviewer_agent::guided_response_protocol(),
        ] {
            for phrase in [
                "small numbered marker",
                "not shown in the reply",
                "directly after its final punctuation",
                "Never put the tag after a colon",
                "quote them in the sentence",
                "datasets.<ref file=",
            ] {
                assert!(instructions.contains(phrase), "{phrase}");
            }
        }
    }

    #[test]
    fn settings_show_author_and_reviewer_instructions() {
        assert_eq!(app_instructions("claude", None).unwrap(), system_prompt(Provider::Claude));
        assert_eq!(app_instructions("codex", Some("author")).unwrap(), system_prompt(Provider::Codex));
        assert_eq!(app_instructions("pi", None).unwrap(), system_prompt(Provider::Pi));
        assert_eq!(app_instructions("antigravity", None).unwrap(), system_prompt(Provider::Antigravity));
        assert!(app_instructions("other", None).is_err());
        let reviewer = app_instructions("claude", Some("reviewer")).unwrap();
        assert!(reviewer.contains(reviewer_system_prompt(Provider::Claude)));
        assert!(reviewer.contains("instructions for the current stage"));
        assert!(reviewer.contains(&crate::reviewer_agent::guided_response_protocol()));
        assert!(app_instructions("claude", Some("editor")).is_err());
    }
}
