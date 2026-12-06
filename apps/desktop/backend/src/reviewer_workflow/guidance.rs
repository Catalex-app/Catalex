use super::Step;
use serde::Deserialize;
use std::{collections::HashSet, sync::LazyLock};

const BUNDLED_GUIDANCE: &str = include_str!("../../../src/reviewer-guidance.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Guidance {
    version: u32,
    stages: [Stage; Step::ALL.len()],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Stage {
    id: Step,
    pub(super) label: String,
    pub(super) review_heading: String,
    pub(super) kind: Kind,
    #[serde(rename = "placeholder")]
    _placeholder: String,
    #[serde(rename = "description")]
    _description: Option<String>,
    pub(super) optional: bool,
    pub(super) instructions: String,
    pub(super) prompts: Vec<Prompt>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Kind {
    Single,
    Discussion,
    Assessment,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Prompt {
    pub(super) id: String,
    pub(super) title: Option<String>,
    #[serde(rename = "description")]
    _description: Option<String>,
    availability: Option<PromptAvailability>,
    #[serde(rename = "prompt")]
    _prompt: String,
    #[serde(rename = "action")]
    _action: PromptAction,
    #[serde(rename = "icon")]
    _icon: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum PromptAction {
    Feedback,
    Rewrite,
    Ask,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum PromptAvailability {
    Always,
    Selection,
    Issues,
}

impl Step {
    pub(crate) fn preset_needs_selection(self, id: &str) -> Option<bool> {
        stage(self).prompts.iter().find(|prompt| prompt.id == id)
            .map(|prompt| matches!(prompt.availability, Some(PromptAvailability::Selection)))
    }
}

impl Guidance {
    fn load() -> Result<Self, String> {
        let guidance: Self = serde_json::from_str(BUNDLED_GUIDANCE).map_err(|e| e.to_string())?;
        if guidance.version != 1 {
            return Err("Unknown guidance version".into());
        }
        if !guidance.stages.iter().map(|stage| stage.id).eq(Step::ALL) {
            return Err("Guidance stages must match the built-in stage order".into());
        }
        for stage in &guidance.stages {
            let expected_kind = match stage.id {
                Step::Assessment => Kind::Assessment,
                Step::FreeDiscussion => Kind::Discussion,
                _ => Kind::Single,
            };
            if stage.kind != expected_kind {
                return Err(format!("Invalid guidance kind for {:?}", stage.id));
            }
            let mut prompts = HashSet::new();
            for prompt in &stage.prompts {
                if !prompts.insert(&prompt.id) {
                    return Err(format!(
                        "Duplicate prompt {} in {:?} guidance",
                        prompt.id, stage.id
                    ));
                }
            }
        }
        Ok(guidance)
    }
}

pub(super) fn stage(step: Step) -> &'static Stage {
    static GUIDANCE: LazyLock<Guidance> = LazyLock::new(|| {
        Guidance::load()
            .unwrap_or_else(|error| panic!("Invalid bundled reviewer guidance: {error}"))
    });
    GUIDANCE.stages.iter().find(|stage| stage.id == step)
        .unwrap_or_else(|| panic!("Missing bundled guidance for {step:?}"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn bundled_guidance_is_valid() {
        let _ = super::Guidance::load().unwrap();
    }
}
