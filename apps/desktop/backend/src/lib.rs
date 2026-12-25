mod agent_prompt;
mod agent_questions;
mod agent_workspace;
mod antigravity;
mod branding;
mod builtin_skills;
mod claude;
mod cli_updates;
mod codex;
mod comments;
mod compile_diagnostics;
mod custom_extensions;
mod extension_manifest;
mod extension_mcp;
mod extensions;
pub use custom_extensions::project_extension_data_path;
mod git_conflicts;
mod git_credentials;
mod history;
mod host;
mod latex;
mod compile_process;
mod model_verification;
mod pi;
mod private_files;
mod project_files;
mod project_storage;
mod reviewer_agent;
mod reviewer_pdf;
mod reviewer_project;
mod reviewer_workflow;
mod service;
mod subscription_usage;
mod shared_sessions;
mod slash_commands;
mod synctex_boxes;
mod text_merge;
mod verification;
mod workspace_mcp;
mod zotero;

pub fn check_extension_cli(dir: &std::path::Path, json_output: bool) -> Result<String, String> {
    let preview = custom_extensions::check_extension_dir(dir);
    let output = if json_output {
        serde_json::to_string_pretty(&preview).map_err(|e| e.to_string())?
    } else if let Some(manifest) = &preview.manifest {
        format!("Valid extension {} ({})", manifest.id, manifest.version)
    } else {
        preview.diagnostics.iter().map(|d| format!("{}: {}", d.field, d.message))
            .collect::<Vec<_>>().join("\n")
    };
    if preview.valid { Ok(output) } else { Err(output) }
}

pub fn tectonic_compile_subprocess(
    work_dir: &std::path::Path,
    main_file: &str,
) -> Result<(), String> {
    latex::compile_with_tectonic(work_dir, main_file)
}

pub async fn run() -> Result<(), String> {
    service::run().await
}
