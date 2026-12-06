use super::{Speaker, Step, Workflow, guidance};
use std::{collections::HashMap, fmt::Write};
const EARLIER: &str = "Some earlier exchanges were recorded without these details and are not counted.";
const REQUESTS: [(&str, &str); 3] = [
    ("feedback", "Check my draft"), ("rewrite", "Suggest wording"), ("typed", "Typed question"),
];
type Words = HashMap<String, usize>;
type MarkedText = Vec<(String, bool)>;

#[derive(serde::Serialize)]
pub(super) struct TraceDisclosure {
    statement: String,
    overview: [String; 4],
    word_count: String,
    models: Vec<String>,
    stages: Vec<StageRow>,
    requests: Vec<(&'static str, usize)>,
    scores: &'static str,
    earlier: Option<&'static str>,
    record: Vec<Vec<String>>,
    free_discussion: String,
}
#[derive(serde::Serialize)]
struct StageRow {
    label: &'static str, first: &'static str, consultations: usize, wording: String, word_count: String, pending: usize,
    requests: Vec<(&'static str, usize)>, accepted: Vec<Change>, declined: Vec<Change>,
}
#[derive(serde::Serialize)]
struct Change { before: String, after: MarkedText, rewritten: bool }

fn words(text: &str) -> Words {
    text.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()).fold(Words::new(), |mut counts, word| {
        *counts.entry(word.to_lowercase()).or_default() += 1;
        counts
    })
}
fn retain(credit: &mut Words, remaining: &Words) {
    credit.retain(|word, count| { *count = (*count).min(*remaining.get(word).unwrap_or(&0)); *count > 0 });
}
fn mark_added(text: &str, added: Words) -> MarkedText {
    let (mut parts, mut remaining): (MarkedText, _) = (Vec::new(), words(text));
    for part in text.split_inclusive(|c: char| !c.is_alphanumeric()) {
        let word = part.trim_end_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
        let marked = remaining.get_mut(&word).is_some_and(|count| {
            let is_added = *count <= *added.get(&word).unwrap_or(&0);
            *count -= 1;
            is_added
        });
        if let Some((last, _)) = parts.last_mut().filter(|(_, previous)| *previous == marked) {
            last.push_str(part);
        } else { parts.push((part.into(), marked)); }
    }
    parts
}
fn share(credited: usize, words: usize) -> Option<usize> {
    (words > 0).then(|| (100.0 * credited as f64 / words as f64).round() as usize)
}
fn percent(value: Option<usize>) -> String { value.map_or_else(|| "—".into(), |value| format!("{value}%")) }

impl Workflow {
    pub(super) fn trace_disclosure(&self) -> TraceDisclosure {
        let mut stages = Vec::new();
        let presets = &guidance::stage(Step::FreeDiscussion).prompts;
        let mut requests = request_counts([0; REQUESTS.len()]);
        requests.extend(presets.iter().map(|prompt| (prompt.title.as_deref().unwrap_or(&prompt.id), 0)));
        let mut models = Vec::new();
        let mut record = Vec::new();
        let mut stage_requests = HashMap::<Step, [usize; REQUESTS.len()]>::new();
        let (mut earlier, mut first_count, mut offered, mut total, mut credited) = (false, 0, 0, 0, 0);
        let mut replies = HashMap::new();
        let (mut discussion, mut before_summary) = (0, 0);
        for event in self.events.iter().filter(|event| event.kind == "agentExchange") {
            let d = &event.detail;
            let free = event.step == Some(Step::FreeDiscussion);
            let before = free && d["beforeSummary"].as_bool() == Some(true);
            let kind = if free && d["requestKind"] == "ask" {
                presets.iter().position(|prompt| d["presetId"].as_str() == Some(prompt.id.as_str()))
                    .map(|index| REQUESTS.len() + index)
            } else {
                REQUESTS.iter().position(|(key, _)| d["requestKind"].as_str() == Some(*key))
            };
            let preset_title = kind.filter(|&kind| kind >= REQUESTS.len())
                .map_or_else(String::new, |kind| format!(" · {}", requests[kind].0));
            let label = event.step.filter(|step| step.is_text() || free).map_or("Review", |step| guidance::stage(step).label.as_str());
            let timing = if before { " · Before the first Summary draft" } else { "" };
            let mut turn = vec![format!("{label}{preset_title} · {}{timing}", event.at)];
            for (key, speaker) in [("task", "Reviewer"), ("response", "Assistant"), ("proposedText", "Offered wording"), ("error", "Failed")] {
                if let Some(text) = d[key].as_str().filter(|text| !text.is_empty()) { turn.push(format!("{speaker}\n{text}")); }
            }
            for source in d["sources"].as_array().into_iter().flatten() {
                if let Some(quote) = source["quote"].as_str() {
                    turn.push(format!("{} · p. {}\n{quote}", source["file"].as_str().unwrap_or("Paper"), source["page"]));
                }
            }
            record.push(turn);
            let (Some(kind), Some(provider), Some(id), Some(selection)) = (kind, d["provider"].as_str(), d["requestId"].as_str(), d.get("selectedModel"))
                else { earlier = true; continue };
            if d["requestKind"] != "typed" && !d["presetId"].is_string() { earlier = true; continue; }
            if !d["error"].is_null() || !d["response"].as_str().is_some_and(|reply| !reply.trim().is_empty()) { continue; }
            if let std::collections::hash_map::Entry::Vacant(entry) = replies.entry(id) { entry.insert(event.step); } else { continue; }
            requests[kind].1 += 1;
            discussion += usize::from(free);
            before_summary += usize::from(before);
            if let Some(step) = event.step.filter(|_| kind < REQUESTS.len()) { stage_requests.entry(step).or_default()[kind] += 1; }
            let selected = selection.as_str().map(|id| d["selectedModelLabel"].as_str().filter(|name| !name.trim().is_empty()).unwrap_or(id)).unwrap_or(provider);
            let model = serde_json::from_str::<[String; 2]>(selected).map_or_else(|_| selected.into(), |[provider, model]| format!("{provider}/{model}"));
            let model = match model.as_str() { "claude" => "Claude".into(), "codex" => "Codex".into(), "pi" => "Pi".into(), _ => model };
            if !models.contains(&model) { models.push(model); }
        }
        for stage in self.steps.iter().filter(|stage| stage.id.is_text()) {
            let guidance = guidance::stage(stage.id);
            let events = || self.events.iter().filter(|event| event.step == Some(stage.id));
            let current = stage.reviewer_text().collect::<Vec<_>>().join("\n");
            if guidance.optional
                && current.is_empty()
                && !events().any(|event| matches!(event.kind.as_str(), "agentExchange" | "agentResult"))
            {
                continue;
            }
            let label = guidance.label.as_str();
            let first = match events().find(|event| matches!(event.kind.as_str(), "pointAdded" | "pointProposed")) {
                Some(event) if event.kind == "pointAdded" && event.actor == Speaker::Human => { first_count += 1; "Reviewer" }
                None if current.is_empty() => "Not started",
                _ => "Unknown",
            };
            let mut offers = HashMap::new();
            let current_words = words(&current);
            let mut credit = Words::new();
            let mut stage_offered = 0;
            let (mut accepted, mut declined) = (Vec::new(), Vec::new());
            for event in events() {
                let Some(point) = event.point_id.as_deref() else { continue };
                let d = &event.detail;
                let offer = d["offerId"].as_str();
                if let Some((id, wording)) = offer.zip(d["proposedText"].as_str())
                    .filter(|(id, _)| event.kind == "agentResult" && replies.get(id) == Some(&event.step)) {
                    stage_offered += usize::from(offers.insert((point, id), wording).is_none());
                }
                if event.kind != "pointResolved" { continue; }
                let Some((proposal, before)) = offer.and_then(|id| offers.remove(&(point, id))).zip(d["beforeText"].as_str()) else { continue };
                let after = d["finalText"].as_str().unwrap_or_default();
                match d["resolution"].as_str() {
                    Some("accepted") => {
                        let (prior, proposed) = (words(before), words(proposal));
                        let mut added = Words::new();
                        for (word, count) in words(after) {
                            let new = count.min(*proposed.get(&word).unwrap_or(&0)).saturating_sub(*prior.get(&word).unwrap_or(&0));
                            if new > 0 { *credit.entry(word.clone()).or_default() += new; added.insert(word, new); }
                        }
                        let rewritten = !added.is_empty() && added.keys().all(|word| !current_words.contains_key(word));
                        accepted.push(Change { before: before.into(), after: mark_added(after, added), rewritten });
                    }
                    Some("keptOriginal" | "skipped") => declined.push(Change {
                        before: proposal.into(), after: vec![(after.into(), false)], rewritten: false,
                    }),
                    _ => (),
                }
            }
            let stage_words = current_words.values().sum::<usize>();
            retain(&mut credit, &current_words);
            let stage_credit = credit.values().sum::<usize>();
            stages.push(StageRow { label, first, consultations: replies.values().filter(|step| **step == Some(stage.id)).count(),
                wording: format!("{} of {stage_offered}", accepted.len()), word_count: format!("{stage_credit} of {stage_words} words"),
                pending: offers.len(),
                requests: request_counts(stage_requests.remove(&stage.id).unwrap_or_default()), accepted, declined });
            (offered, total, credited) = (offered + stage_offered, total + stage_words, credited + stage_credit);
        }
        let first = if first_count == stages.len() { "every section".into() } else { format!("{first_count} of {} sections", stages.len()) };
        let consultations = replies.len();
        let accepted: usize = stages.iter().map(|stage| stage.accepted.len()).sum();
        let percentage = percent(share(credited, total));
        let use_statement = if consultations == 0 { "I had no recorded assistant consultations in this review.".into() }
            else { format!("I consulted an AI assistant ({}) {} {}.", models.join(", "), consultations, if consultations == 1 { "time" } else { "times" }) };
        let wording = if offered == 0 { String::new() }
            else if accepted == 0 { format!(" I accepted none of the {offered} recorded wording suggestions.") }
            else { format!(" I accepted {accepted} of {offered} recorded wording suggestions.") };
        let word_count = format!("{credited} of {total} words");
        let estimate = if total > 0 { format!(" (about {percentage})") } else { String::new() };
        let (scores, score_statement) = if self.assessment.iter().any(|score| score.value.is_some()) {
            ("Set by the reviewer. The assistant is unavailable in Assessment.", "I set the scores entered in Assessment.")
        } else { ("No scores entered yet. The assistant is unavailable in Assessment.", "I have not entered scores yet.") };
        let noun = if discussion == 1 { "exchange" } else { "exchanges" };
        let mut free_discussion = format!("Free Discussion: {discussion} {noun}");
        if before_summary > 0 {
            let _ = write!(free_discussion, " · {before_summary} before the first Summary draft");
        }
        TraceDisclosure {
            free_discussion,
            statement: format!("I wrote the first draft of {first}. {use_statement}{wording} {word_count} in the current text come from accepted suggestions{estimate}. {score_statement}"),
            overview: [format!("{first_count} of {}", stages.len()), consultations.to_string(), format!("{accepted} of {offered}"), percentage],
            word_count, models, stages, requests, scores, earlier: earlier.then_some(EARLIER), record,
        }
    }

    pub(crate) fn render_trace(&self) -> String {
        let trace = self.trace_disclosure();
        let format_requests = |requests: &[(&str, usize)]|
            requests.iter().map(|(label, count)| format!("{label} ({count})")).collect::<Vec<_>>().join(", ");
        let mut out = format!("# Trace\n\n**{}** from accepted suggestions, still in the review.\n\n", trace.word_count);
        let [first, consultations, suggestions, _] = trace.overview;
        let _ = writeln!(out, "- Sections drafted by the reviewer: {first}\n- Consultations: {consultations}\n- Suggestions accepted: {suggestions}");
        if !trace.models.is_empty() { let _ = writeln!(out, "- Models: {}", trace.models.join(", ")); }
        let _ = writeln!(out, "- {}", trace.free_discussion);
        let _ = writeln!(out, "\n## Statement\n\n{}", trace.statement);
        if let Some(earlier) = trace.earlier { let _ = writeln!(out, "\n{earlier}"); }
        let _ = writeln!(out, "\nRequests across the review: {}", format_requests(&trace.requests));
        for row in trace.stages {
            let _ = writeln!(out, "\n## {}\n\n- From accepted suggestions: {}\n- First draft: {}\n- Consultations: {}\n- Suggestions accepted: {}",
                row.label, row.word_count, row.first, row.consultations, row.wording);
            let _ = writeln!(out, "\n{}", if row.consultations == 0 { "No assistant use.".into() } else { format!("Requests: {}", format_requests(&row.requests)) });
            for (title, changes, accepted) in [
                ("Suggest wording · accepted", row.accepted, true),
                ("Suggest wording · declined", row.declined, false),
            ] {
                for change in changes {
                    let title = if change.rewritten { "Suggest wording · accepted, later rewritten" } else { title };
                    let accepted_heading = if change.rewritten { "Accepted wording no longer in the text" } else { "Accepted wording" };
                    let text: String = change.after.into_iter().map(|(text, _)| text).collect();
                    let kept = if text.is_empty() { "No wording kept." } else { &text };
                    let (first, second) = if accepted { (("Reviewer's wording", change.before.as_str()), (accepted_heading, kept)) } else { (("Reviewer kept", kept), ("Assistant offered", change.before.as_str())) };
                    let _ = writeln!(out, "\n### {title}\n\n{}\n\n{}\n\n{}\n\n{}", first.0, quote(first.1), second.0, quote(second.1));
                }
            }
            if row.pending > 0 { let _ = writeln!(out, "\n### Suggest wording · pending\n\nNo decision recorded."); }
        }
        let _ = writeln!(out, "\n## Scores\n\n{}\n\n## Full record\n", trace.scores);
        if trace.record.is_empty() { out.push_str("No exchanges recorded.\n"); }
        for turn in trace.record {
            let _ = writeln!(out, "### {}\n", turn[0]);
            for part in &turn[1..] { let _ = writeln!(out, "{}\n", quote(part)); }
        }
        out
    }
}

fn request_counts(counts: [usize; REQUESTS.len()]) -> Vec<(&'static str, usize)> {
    REQUESTS.iter().zip(counts).map(|((_, label), count)| (*label, count)).collect()
}

fn quote(value: &str) -> String {
    value
        .lines()
        .map(|line| format!("> {line}"))
        .collect::<Vec<_>>()
        .join("\n")
}
