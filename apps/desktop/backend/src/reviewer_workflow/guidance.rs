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
    #[serde(rename = "label")]
    _label: String,
    pub(super) review_heading: String,
    pub(super) kind: Kind,
    #[serde(rename = "placeholder")]
    _placeholder: String,
    #[serde(rename = "optional")]
    _optional: bool,
    pub(super) requires: Vec<Step>,
    pub(super) instructions: String,
    prompts: Vec<Prompt>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Kind {
    Single,
    Assessment,
    Output,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prompt {
    id: String,
    #[serde(rename = "title")]
    _title: String,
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
    CheckSummary,
    Feedback,
    Rewrite,
    Suggest,
    Retry,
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
        for (index, stage) in guidance.stages.iter().enumerate() {
            let expected_kind = match stage.id {
                Step::Assessment => Kind::Assessment,
                Step::Review => Kind::Output,
                _ => Kind::Single,
            };
            if stage.kind != expected_kind {
                return Err(format!("Invalid guidance kind for {:?}", stage.id));
            }
            if stage
                .requires
                .iter()
                .any(|id| !Step::ALL[..index].contains(id))
            {
                return Err(format!(
                    "Guidance for {:?} requires a later stage or itself",
                    stage.id
                ));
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
    &GUIDANCE.stages[step as usize]
}

#[cfg(test)]
mod tests {
    #[test]
    fn bundled_guidance_is_valid() {
        let _ = super::Guidance::load().unwrap();
    }
}
