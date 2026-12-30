use super::{Speaker, Step, Workflow, guidance};
use crate::shared_sessions::{SharedSessionFile, load_review_stage_sessions, session_summaries};
use serde_json::Value;
use std::{collections::HashMap, fmt::Write, path::Path};

type Words = HashMap<String, usize>;
type MarkedText = Vec<(String, bool)>;

#[derive(serde::Serialize)]
pub(super) struct TraceDisclosure {
    statement: String,
    overview: [String; 4],
    word_count: String,
    models: Vec<String>,
    stages: Vec<StageRow>,
    scores: &'static str,
    record: Vec<Vec<String>>,
    free_discussion: String,
}

#[derive(serde::Serialize)]
struct StageRow {
    label: &'static str,
    first: &'static str,
    chats: usize,
    consultations: usize,
    models: Vec<String>,
    wording: String,
    word_count: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pending: bool,
    accepted: Vec<Change>,
    declined: Vec<Change>,
}

#[derive(serde::Serialize)]
struct Change {
    before: String,
    after: MarkedText,
    rewritten: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    from_free_discussion: bool,
}

fn words(text: &str) -> Words {
    let mut counts = Words::new();
    for word in text.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()) {
        *counts.entry(word.to_lowercase()).or_default() += 1;
    }
    counts
}

fn retain(credit: &mut Words, remaining: &Words) {
    credit.retain(|word, count| {
        *count = (*count).min(*remaining.get(word).unwrap_or(&0));
        *count > 0
    });
}

fn mark_added(text: &str, added: &Words) -> MarkedText {
    let (mut parts, mut remaining) = (MarkedText::new(), words(text));
    for part in text.split_inclusive(|c: char| !c.is_alphanumeric()) {
        let word = part.trim_end_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
        let marked = remaining.get_mut(&word).is_some_and(|count| {
            let is_added = *count <= *added.get(&word).unwrap_or(&0);
            *count -= 1;
            is_added
        });
        if let Some((last, _)) = parts.last_mut().filter(|(_, previous)| *previous == marked) {
            last.push_str(part);
        } else {
            parts.push((part.into(), marked));
        }
    }
    parts
}

fn share(credited: usize, total: usize) -> Option<usize> {
    (total > 0).then(|| (100.0 * credited as f64 / total as f64).round() as usize)
}

fn message_text(message: &Value) -> String {
    let Some(content) = message["message"]["content"].as_array() else { return message["result"].as_str().unwrap_or_default().to_owned() };
    content.iter()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn append_stage_chats(
    label: &str,
    chats: &[SharedSessionFile],
    record: &mut Vec<Vec<String>>,
    models: &mut Vec<String>,
) -> usize {
    let mut exchanges = 0;
    for chat in chats {
        let messages = &chat.messages;
        let starts = messages.iter().enumerate().filter_map(|(index, message)| {
            (message["type"] == "user" && message["subtype"] != "question_answer" && !message_text(message).trim().is_empty()).then_some(index)
        });
        for (start, end) in starts.clone().zip(starts.skip(1).chain([messages.len()])) {
            let messages = &messages[start..end];
            let prompt = &messages[0];
            let mut heading = format!("{label} · {}", chat.title);
            if let Some(at) = messages.iter().rev().find_map(|message| message["roundCompletedAt"].as_i64())
                .or_else(|| prompt["sentAt"].as_i64()).and_then(chrono::DateTime::from_timestamp_millis)
            {
                let _ = write!(heading, " · {}", at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
            }
            let mut turn = vec![heading];
            let mut replied = false;
            let mut failed = false;
            for message in messages {
                failed |= message["is_error"] == true || message["error"].is_string();
                let speaker = match message["type"].as_str() {
                    Some("user") => "Reviewer",
                    Some(kind) if kind == "assistant" || (kind == "result" && !replied && !failed) => "Assistant",
                    _ => continue,
                };
                let text = message_text(message);
                if !text.trim().is_empty() {
                    replied |= speaker == "Assistant";
                    turn.push(format!("{speaker}\n{text}"));
                }
            }
            if replied && !failed {
                exchanges += 1;
                let provider = prompt["provider"].as_str().unwrap_or(&chat.last_provider);
                let model = prompt["model"].as_str().filter(|model| !model.is_empty())
                    .map_or_else(|| provider_name(provider).to_owned(), |model| format!("{provider}/{model}"));
                if !model.is_empty() && !models.contains(&model) { models.push(model); }
            }
            record.push(turn);
        }
    }
    exchanges
}

fn provider_name(provider: &str) -> &str {
    match provider {
        "claude" => "Claude", "codex" => "Codex", "pi" => "Pi",
        "antigravity" => "Antigravity", name => name,
    }
}

impl Workflow {
    pub(super) fn trace_disclosure(&self, round: &Path) -> Result<TraceDisclosure, String> {
        let mut stages = Vec::new();
        let mut models = Vec::new();
        let mut record = Vec::new();
        let sessions = session_summaries(&round.join("sessions"))?;
        let discussion_chats = load_review_stage_sessions(&sessions, Step::FreeDiscussion)?;
        let waiting = crate::agent_workspace::waiting_review_stages(round)?;
        let discussion = append_stage_chats("Free Discussion", &discussion_chats, &mut record, &mut models);
        let free_discussion = format!("Free Discussion: {}", chat_counts(discussion_chats.len(), discussion));
        let mut consultations = discussion;
        let mut first_count = 0;
        let (mut accepted_count, mut offered, mut total, mut credited) = (0, 0, 0, 0);
        for stage in self.steps.iter().filter(|stage| stage.id.is_text()) {
            let guidance = guidance::stage(stage.id);
            let chats = load_review_stage_sessions(&sessions, stage.id)?;
            let has_text = stage.has_text();
            let pending = stage.id.file().is_some_and(|path| waiting.contains(path));
            let current_words = words(&stage.text);
            let (mut accepted, mut declined, mut credit) = (Vec::new(), Vec::new(), Words::new());
            for event in self.events.iter().filter(|event| {
                event.step == Some(stage.id) && event.kind == "stageProposalSettled"
            }) {
                let detail = &event.detail;
                let from_free_discussion = detail["fromFreeDiscussion"] == true;
                let (Some(before), Some(proposed)) = (detail["before"].as_str(), detail["proposed"].as_str()) else { continue };
                match (detail["outcome"].as_str(), detail["after"].as_str()) {
                    (Some("accepted"), Some(after)) => {
                        let (prior, proposed) = (words(before), words(proposed));
                        let mut added = Words::new();
                        for (word, count) in words(after) {
                            let count = count.min(*proposed.get(&word).unwrap_or(&0))
                                .saturating_sub(*prior.get(&word).unwrap_or(&0));
                            if count > 0 {
                                *credit.entry(word.clone()).or_default() += count;
                                added.insert(word, count);
                            }
                        }
                        let rewritten = !added.is_empty() && added.keys().all(|word| !current_words.contains_key(word));
                        accepted.push(Change { before: before.into(), after: mark_added(after, &added), rewritten, from_free_discussion });
                    }
                    (Some("declined"), _) => declined.push(Change {
                        before: proposed.into(), after: vec![(before.into(), false)], rewritten: false, from_free_discussion,
                    }),
                    _ => (),
                }
            }
            if guidance.optional && !has_text && !pending && chats.is_empty() && accepted.is_empty() && declined.is_empty() {
                continue;
            }
            let first = match self.events.iter().find(|event| {
                event.step == Some(stage.id) && event.kind == "stageFirstDraft"
            }) {
                Some(event) if event.actor == Speaker::Human => {
                    first_count += 1;
                    "Reviewer"
                }
                Some(event) if event.actor == Speaker::Assistant => "Assistant",
                None if !has_text => "Not started",
                _ => "Unknown",
            };
            let label = guidance.label.as_str();
            let mut stage_models = Vec::new();
            let exchanges = append_stage_chats(label, &chats, &mut record, &mut stage_models);
            consultations += exchanges;
            for model in &stage_models {
                if !models.contains(model) {
                    models.push(model.clone());
                }
            }
            retain(&mut credit, &current_words);
            let stage_credit: usize = credit.values().sum();
            let stage_words: usize = current_words.values().sum();
            let stage_offered = accepted.len() + declined.len();
            accepted_count += accepted.len();
            offered += stage_offered;
            total += stage_words;
            credited += stage_credit;
            stages.push(StageRow {
                label,
                first,
                chats: chats.len(),
                consultations: exchanges,
                models: stage_models,
                wording: format!("{} of {stage_offered}", accepted.len()),
                word_count: format!("{stage_credit} of {stage_words} words"),
                pending,
                accepted,
                declined,
            });
        }
        let first = if first_count == stages.len() { "every section".into() } else { format!("{first_count} of {} sections", stages.len()) };
        let use_statement = if consultations == 0 { "I had no recorded assistant consultations in this review.".into() }
            else { format!("I consulted an AI assistant ({}) {} {}.", models.join(", "), consultations, if consultations == 1 { "time" } else { "times" }) };
        let wording = if offered == 0 { String::new() }
            else if accepted_count == 0 { format!(" I accepted none of the {offered} recorded wording suggestions.") }
            else { format!(" I accepted {accepted_count} of {offered} recorded wording suggestions.") };
        let percentage = share(credited, total).map_or_else(|| "—".into(), |value| format!("{value}%"));
        let word_count = format!("{credited} of {total} words");
        let estimate = if total > 0 { format!(" (about {percentage})") } else { String::new() };
        let (scores, score_statement) = if self.assessment.iter().any(|score| score.value.is_some()) {
            ("Set by the reviewer. The assistant is unavailable in Assessment.", "I set the scores entered in Assessment.")
        } else { ("No scores entered yet. The assistant is unavailable in Assessment.", "I have not entered scores yet.") };
        Ok(TraceDisclosure {
            free_discussion,
            statement: format!("I wrote the first draft of {first}. {use_statement}{wording} {word_count} in the current text come from accepted suggestions{estimate}. {score_statement}"),
            overview: [format!("{first_count} of {}", stages.len()), consultations.to_string(), format!("{accepted_count} of {offered}"), percentage],
            word_count,
            models, stages, scores, record,
        })
    }

    pub(crate) fn render_trace(&self, round: &Path) -> Result<String, String> {
        let trace = self.trace_disclosure(round)?;
        let [first, consultations, suggestions, _] = trace.overview;
        let mut out = format!("# Trace\n\n**{}** from accepted suggestions, still in the review.\n\n- Sections drafted by the reviewer: {first}\n- Consultations: {consultations}\n- Suggestions accepted: {suggestions}\n", trace.word_count);
        if !trace.models.is_empty() { let _ = writeln!(out, "- Models: {}", trace.models.join(", ")); }
        let _ = writeln!(out, "- {}", trace.free_discussion);
        let _ = writeln!(out, "\n## Statement\n\n{}", trace.statement);
        for row in trace.stages {
            let _ = writeln!(out, "\n## {}\n\n- First draft: {}\n- {}",
                row.label, row.first, chat_counts(row.chats, row.consultations));
            if !row.models.is_empty() { let _ = writeln!(out, "- Models: {}", row.models.join(", ")); }
            let _ = writeln!(out, "- From accepted suggestions: {}\n- Suggestions accepted: {}", row.word_count, row.wording);
            for (title, changes, accepted) in [
                ("Suggest wording · accepted", row.accepted, true),
                ("Suggest wording · declined", row.declined, false),
            ] {
                for change in changes {
                    let title = if change.rewritten { "Suggest wording · accepted, later rewritten" } else { title };
                    let origin = if change.from_free_discussion { " · Free Discussion" } else { "" };
                    let accepted_heading = if change.rewritten { "Accepted wording no longer in the text" } else { "Accepted wording" };
                    let text: String = change.after.into_iter().map(|(text, _)| text).collect();
                    let kept = if text.is_empty() { "No wording kept." } else { &text };
                    let (first, second) = if accepted { (("Reviewer's wording", change.before.as_str()), (accepted_heading, kept)) } else { (("Reviewer kept", kept), ("Assistant offered", change.before.as_str())) };
                    let _ = writeln!(out, "\n### {title}{origin}\n\n{}\n\n{}\n\n{}\n\n{}", first.0, quote(first.1), second.0, quote(second.1));
                }
            }
            if row.pending { let _ = writeln!(out, "\n### Suggest wording · pending\n\nNo decision recorded."); }
        }
        let _ = writeln!(out, "\n## Scores\n\n{}\n\n## Full record\n", trace.scores);
        if trace.record.is_empty() { out.push_str("No exchanges recorded.\n"); }
        for turn in trace.record {
            let _ = writeln!(out, "### {}\n", turn[0]);
            for part in &turn[1..] { let _ = writeln!(out, "{}\n", quote(part)); }
        }
        Ok(out)
    }
}

fn chat_counts(chats: usize, exchanges: usize) -> String {
    let chat_label = if chats == 1 { "chat" } else { "chats" };
    let exchange_label = if exchanges == 1 { "exchange" } else { "exchanges" };
    format!("{chats} {chat_label} · {exchanges} {exchange_label}")
}

fn quote(value: &str) -> String {
    value
        .lines()
        .map(|line| format!("> {line}"))
        .collect::<Vec<_>>()
        .join("\n")
}
