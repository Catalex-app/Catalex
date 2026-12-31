---
name: catalex-verify-latex
description: Verify LaTeX changes with the app's compiler, repair actionable errors, and check text or layout as needed. Use for changes to .tex, .bib, .sty, or related sources unless the user declines verification.
---

# Verify LaTeX

Skip compilation or PDF checks when the user explicitly asks to skip them. For read-only questions, compile only if requested. Use the app's MCP tools with the current draft and its compiler settings. No separate server or shell build is needed.

## Preserve the source of truth

- Read and edit project files through filesystem tools. Treat the saved LaTeX sources as authoritative.
- Never manipulate CodeMirror, the DOM, editor selection, cursor position, panes, or other UI state to change document content.
- Preserve the existing preamble, packages, bibliography setup, and document structure unless the task requires a targeted change.

## Compile and repair

Use at most three compile attempts total. Announce each as `LaTeX verification attempt N/3`. Call `mcp__catalex__compile` for the resolved draft root.

- **Successful first compile or retry.** With `"status": "success"`, leave harmless warnings alone. Check `pageCount` for page limits. If the task needs no further checks, finish here.
- **Actionable compile failure.** With `"status": "error"`, even `"pdfAvailable": true` means the PDF may be partial. Read the diagnostics, fix supported source errors and recompile within budget. Stop for missing tools, inaccessible files or uncertain repairs.
- **Retry exhausted.** After a failed third attempt, stop editing and report unresolved errors. Never verify against a stale or partial PDF.

## Inspect only what matters

- For text, pagination or page breaks, use `mcp__catalex__read_page` with one to five unique one-based pages. It returns selectable text without OCR.
- Use `mcp__catalex__render_page` only when visual layout could be affected. Inspect one to three affected pages for problems such as overflow, clipping, overlapping figures or misaligned tables.
- **Visual problem.** Repair only actionable issues when another compile remains. Recompile and repeat the affected check. If inspection fails, report what remains unchecked.

Report the compile result and attempts, any pages read or visually inspected, remaining problems and any skipped checks. Never claim a successful compile or inspection unless the corresponding tool succeeded this turn.
