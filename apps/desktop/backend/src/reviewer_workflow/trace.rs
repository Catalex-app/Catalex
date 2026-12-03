use super::{Speaker, Step, Workflow, guidance};
use std::{collections::HashMap, fmt::Write};
const EARLIER: &str = "Some earlier exchanges were recorded without these details and are not counted.";
const REQUESTS: [(&str, &str); 4] = [
    ("feedback", "Get feedback"), ("rewrite", "Suggest wording"), ("suggest", "Find gaps"), ("typed", "Typed question"),
];
const METRICS: [&str; 4] = ["Reviewer wrote first", "Consultations", "Wording accepted", "Share of final text"];
type Words = HashMap<String, usize>;
type MarkedText = Vec<(String, bool)>;

#[derive(serde::Serialize)]
pub(super) struct TraceDisclosure {
    statement: String,
    overview: [String; 4],
    stages: Vec<StageRow>,
    requests: Vec<(&'static str, usize)>,
    accepted: Vec<Change>,
    declined: Vec<Change>,
    scores: &'static str,
    earlier: Option<&'static str>,
    record: Vec<Vec<String>>,
}
#[derive(serde::Serialize)]
struct StageRow { label: &'static str, first: &'static str, consultations: usize, wording: String, share: Option<usize> }
#[derive(serde::Serialize)]
struct Change { label: String, before: String, after: MarkedText }

fn words(text: &str) -> Words {
    text.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()).fold(Words::new(), |mut counts, word| {
        *counts.entry(word.to_lowercase()).or_default() += 1;
        counts
    })
}
fn retain(credit: &mut Words, text: &str) {
    let remaining = words(text);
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
        let mut requests = [0; REQUESTS.len()];
        let mut models = Vec::new();
        let (mut accepted, mut declined, mut record) = (Vec::new(), Vec::new(), Vec::new());
        let (mut earlier, mut first_count, mut offered, mut total, mut credited) = (false, 0, 0, 0, 0);
        let mut replies = HashMap::new();
        for event in self.events.iter().filter(|event| event.kind == "agentExchange") {
            let d = &event.detail;
            let label = event.step.filter(|step| *step < Step::Assessment).map_or("Review", |step| guidance::stage(step).label.as_str());
            let mut turn = vec![format!("{label} · {}", event.at)];
            for (key, speaker) in [("task", "Reviewer"), ("response", "Assistant"), ("proposedText", "Offered wording"), ("error", "Failed")] {
                if let Some(text) = d[key].as_str().filter(|text| !text.is_empty()) { turn.push(format!("{speaker}\n{text}")); }
            }
            for point in d["points"].as_array().into_iter().flatten().filter_map(|value| value.as_str()) { turn.push(point.into()); }
            for source in d["sources"].as_array().into_iter().flatten() {
                if let Some(quote) = source["quote"].as_str() {
                    turn.push(format!("{} · p. {}\n{quote}", source["file"].as_str().unwrap_or("Paper"), source["page"]));
                }
            }
            record.push(turn);
            let kind = REQUESTS.iter().position(|(key, _)| d["requestKind"].as_str() == Some(*key));
            let (Some(kind), Some(provider), Some(id), Some(selection)) = (kind, d["provider"].as_str(), d["requestId"].as_str(), d.get("selectedModel"))
                else { earlier = true; continue };
            if kind != 3 && !d["presetId"].is_string() { earlier = true; continue; }
            if !d["error"].is_null() || !d["response"].as_str().is_some_and(|reply| !reply.trim().is_empty()) { continue; }
            if let std::collections::hash_map::Entry::Vacant(entry) = replies.entry(id) { entry.insert(event.step); } else { continue; }
            requests[kind] += 1;
            let selected = selection.as_str().map(|id| d["selectedModelLabel"].as_str().filter(|name| !name.trim().is_empty()).unwrap_or(id)).unwrap_or(provider);
            let model = serde_json::from_str::<[String; 2]>(selected).map_or_else(|_| selected.into(), |[provider, model]| format!("{provider}/{model}"));
            let model = match model.as_str() { "claude" => "Claude".into(), "codex" => "Codex".into(), "pi" => "Pi".into(), _ => model };
            if !models.contains(&model) { models.push(model); }
        }
        for stage in self.steps.iter().filter(|stage| stage.id < Step::Assessment) {
            let label = guidance::stage(stage.id).label.as_str();
            let events = || self.events.iter().filter(|event| event.step == Some(stage.id));
            let first = match events().find(|event| matches!(event.kind.as_str(), "pointAdded" | "pointProposed")) {
                Some(event) if event.kind == "pointAdded" && event.actor == Speaker::Human => { first_count += 1; "Reviewer" }
                None if stage.reviewer_text().next().is_none() => "Not started",
                _ => "Unknown",
            };
            let mut offers = HashMap::new();
            let mut credit = HashMap::<&str, Words>::new();
            let (mut stage_offered, mut stage_accepted) = (0, 0);
            let (accepted_start, declined_start) = (accepted.len(), declined.len());
            for event in events() {
                let Some(point) = event.point_id.as_deref() else { continue };
                let d = &event.detail;
                let offer = d["offerId"].as_str();
                if let Some((id, wording)) = offer.zip(d["proposedText"].as_str())
                    .filter(|(id, _)| event.kind == "agentResult" && replies.get(id) == Some(&event.step)) {
                    stage_offered += usize::from(offers.insert((point, id), wording).is_none());
                }
                let after = if event.kind == "pointResolved" { Some(d["finalText"].as_str().unwrap_or("")) }
                    else if event.kind == "pointEdited" { d["after"].as_str() } else { None };
                if let Some(after) = after { retain(credit.entry(point).or_default(), after); }
                if event.kind != "pointResolved" { continue; }
                let Some((proposal, before)) = offer.and_then(|id| offers.remove(&(point, id))).zip(d["beforeText"].as_str()) else { continue };
                match d["resolution"].as_str() {
                    Some("accepted") => {
                        let after = after.unwrap_or_default();
                        let (prior, proposed) = (words(before), words(proposal));
                        let mut added = Words::new();
                        let credit = credit.entry(point).or_default();
                        for (word, count) in words(after) {
                            let new = count.min(*proposed.get(&word).unwrap_or(&0)).saturating_sub(*prior.get(&word).unwrap_or(&0));
                            if new > 0 { *credit.entry(word.clone()).or_default() += new; added.insert(word, new); }
                        }
                        accepted.push(Change { label: label.into(), before: before.into(), after: mark_added(after, added) });
                        stage_accepted += 1;
                    }
                    Some("keptOriginal" | "skipped") => declined.push(Change {
                        label: label.into(), before: proposal.into(), after: vec![(after.unwrap_or_default().into(), false)],
                    }),
                    _ => (),
                }
            }
            for changes in [&mut accepted[accepted_start..], &mut declined[declined_start..]] {
                if changes.len() > 1 {
                    for (index, change) in changes.iter_mut().enumerate() { change.label = format!("{label}, change {}", index + 1); }
                }
            }
            let (mut stage_words, mut stage_credit) = (0, 0);
            for point in &stage.points {
                let Some(text) = point.reviewer_text() else { continue };
                stage_words += words(text).into_values().sum::<usize>();
                if let Some(credit) = credit.get_mut(point.id.as_str()) {
                    retain(credit, text);
                    stage_credit += credit.values().sum::<usize>();
                }
            }
            stages.push(StageRow { label, first, consultations: replies.values().filter(|step| **step == Some(stage.id)).count(),
                wording: format!("{stage_accepted} of {stage_offered}"), share: share(stage_credit, stage_words) });
            (offered, total, credited) = (offered + stage_offered, total + stage_words, credited + stage_credit);
        }
        let first = if first_count == stages.len() { "every section".into() } else { format!("{first_count} of {} sections", stages.len()) };
        let consultations = replies.len();
        let percentage = percent(share(credited, total));
        let use_statement = if consultations == 0 { "I had no recorded assistant consultations in Guided review.".into() }
            else { format!("I consulted an AI assistant ({}) {} {}.", models.join(", "), consultations, if consultations == 1 { "time" } else { "times" }) };
        let wording = if offered == 0 { String::new() }
            else if accepted.is_empty() { format!(" I accepted none of the {offered} recorded wording suggestions.") }
            else if total == 0 { format!(" I accepted {} of {offered} recorded wording suggestions.", accepted.len()) }
            else { format!(" I accepted {} of {offered} recorded wording suggestions, accounting for an estimated {percentage} of the current text.", accepted.len()) };
        let (scores, score_statement) = if self.assessment.iter().any(|score| score.value.is_some()) {
            ("Set by the reviewer. The assistant is unavailable in Assessment.", "I set the scores entered in Assessment.")
        } else { ("No scores entered yet. The assistant is unavailable in Assessment.", "I have not entered scores yet.") };
        TraceDisclosure {
            statement: format!("I wrote the first draft of {first}. {use_statement}{wording} {score_statement}"),
            overview: [format!("{first_count} of {}", stages.len()), consultations.to_string(), format!("{} of {offered}", accepted.len()), percentage],
            stages, requests: REQUESTS.iter().zip(requests).map(|((_, label), count)| (*label, count)).collect(),
            accepted, declined, scores, earlier: earlier.then_some(EARLIER), record,
        }
    }

    pub(crate) fn render_trace(&self) -> String {
        let trace = self.trace_disclosure();
        let mut out = format!("# Trace\n\n## Statement\n\n{}\n", trace.statement);
        if let Some(earlier) = trace.earlier { let _ = writeln!(out, "\n{earlier}"); }
        let _ = writeln!(out, "\n## At a glance\n\n| Measure | Value |\n| --- | --- |");
        for (label, value) in METRICS.into_iter().zip(trace.overview) { let _ = writeln!(out, "| {label} | {value} |"); }
        out.push_str("\n## By section\n\n| Section | First draft | Consultations | Wording accepted | Share of final text |\n| --- | --- | --- | --- | --- |\n");
        for row in trace.stages {
            let label = row.label.replace('|', "\\|");
            let _ = writeln!(out, "| {label} | {} | {} | {} | {} |", row.first, row.consultations, row.wording, percent(row.share));
        }
        let _ = writeln!(out, "\n## What the assistant was asked\n\n| Request | Count |\n| --- | --- |");
        for (label, count) in trace.requests { let _ = writeln!(out, "| {label} | {count} |"); }
        for (title, changes, before, after) in [
            ("Wording taken from the assistant", trace.accepted, "Reviewer's wording", "Accepted wording"),
            ("Suggestions the reviewer declined", trace.declined, "Assistant's proposal", "Wording kept"),
        ] {
            let _ = writeln!(out, "\n## {title}\n");
            if changes.is_empty() { out.push_str("None recorded.\n"); }
            for change in changes {
                let text: String = change.after.into_iter().map(|(text, _)| text).collect();
                let _ = writeln!(out, "### {}\n\n{before}\n\n{}\n\n{after}\n\n{}\n", change.label, quote(&change.before), quote(if text.is_empty() { "No wording kept." } else { &text }));
            }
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

fn quote(value: &str) -> String {
    value
        .lines()
        .map(|line| format!("> {line}"))
        .collect::<Vec<_>>()
        .join("\n")
}
