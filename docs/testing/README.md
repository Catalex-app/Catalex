# Testing Catalex

Start in the repository root after [desktop setup](../development/setup.md). Use `pnpm` or `npx --yes corepack pnpm`.

## Choose the checks

| Command | When to run it | What it covers |
| --- | --- | --- |
| `pnpm check` | Every change | Branding, versions, guide, Biome, test hygiene, script tests, document-core, renderer and Electron type checks and Vitest, sidecar types and tests |
| `pnpm test:affected` | Before finishing a change | Checks selected from the working tree, including untracked files. Preview with `--dry-run`. Pass `--files path ...` for committed changes. Add any checks the selection misses. |
| `pnpm verify:desktop` | Parent or standalone completion on macOS, or when selected by affected checks | Builds the app directory once, then tests launch and profile persistence against that executable. Reuse a passing run on the same candidate. |
| `pnpm verify:release-desktop` | Release candidate on macOS | Builds the app directory once and runs all eight packaged journeys. |
| `pnpm canary:local` | Manual pre-release check on a developer Mac | Compares local and bundled TeX output and checks installed agent command lines. |

Ordinary changes need no installer. Follow the [release guide](../development/releases.md) for signing and packaging. GitHub **Tests** runs source checks, unit tests and a single Ubuntu browser job. Changes to native or packaging paths can also trigger macOS Rust and packaged-app checks. On pull requests to `main`, **Tests** owns those checks and **Build and Prepare Electron Release** builds the macOS distributable and verifies its signature. Manual builds and prerelease tags retain full validation.

## Put a regression with its owner

- **Modules and stores.** Keep tests beside the code. Put renderer integration tests in `apps/desktop/src/renderer/__tests__/`. Use `pnpm -C apps/desktop test` for the renderer and `pnpm -C apps/desktop test:electron` for main and preload. Use `pnpm --filter @catalex/desktop-sidecar test` for the Claude bridge.
- **Native logic.** Keep Rust's existing inline and integration suites and the sidecar MCP smoke entry point. Use `pnpm build:native --test` for the service. For document-core, run `cargo test --locked --manifest-path packages/document-core/Cargo.toml` and `pnpm test:document-core`.
- **Browser interactions.** Extend a feature suite in `apps/desktop/e2e/` for real editor, preview, pointer, focus and keyboard behavior. Vite serves the renderer with controlled fixtures. Inspect the rendered result for UI changes.
- **Application boundaries.** Use an Electron smoke for real preload IPC, filesystem effects, subprocesses, native windows, menus, restarts or packaged resources. Keep profiles and projects disposable. Avoid dependencies on personal settings, credentials, LaTeX or installed agents in unattended checks.

Keep one owner per subsystem. Extend existing fixtures for bug fixes. Avoid ticket-named specs, Electron scripts and `?debug=` routes. Fix flakes at the source. Any quarantine needs an issue, an owner and an expiry within 14 days. Restore the coverage by that date. No permanent `test.fixme`.

## Browser journeys

```sh
pnpm -C apps/desktop exec playwright install chromium
pnpm -C apps/desktop exec playwright test -c playwright.config.ts --list
pnpm -C apps/desktop exec playwright test -c playwright.config.ts --grep '@core\b' --workers=2
```

Keep 25–35 portable `@core` cases covering Author and Reviewer workflows. Prioritize edits that could be lost, incorrect changes to files or reviews, and failures that block recovery. `pnpm test:hygiene` counts cases through Playwright discovery, including loops and inherited tags. It enforces the hard limit of 40, the sleep ceiling, screenshot policy and [Electron manifest](../../apps/desktop/e2e/electron/manifest.json). Wait for an observable outcome and lower the ceiling when removing sleeps. Use `ControlOrMeta` for portable shortcuts.

For a focused run, replace the grep argument with one or more spec paths. Use `e2e/input-transfer-harness.spec.ts` for composer handoffs and `e2e/sidebar-animation-harness.spec.ts` for sidebar motion and overlap. Guided Reviewer coverage is grouped by rounds, proposals, assessment and discussion. Freeform and editor search have separate suites. Never use a serial full browser run as a gate.

Playwright starts Vite on port 4173. See [browser demos](browser-demos.md), [agent pause](agent-pause-harness.md) and [sidebar motion](sidebar-animation-harness.md). Use `saveEvidence` for optional screenshots and set `CATALEX_SAVE_SHOTS=1` to collect them. Set `CATALEX_PW_TRACE=1` or `CATALEX_PW_VIDEO=1` for failure diagnostics. Keep artifacts out of source control. Run [PDF](pdf-performance.md) and [long-project](long-paper-performance.md) measurements separately without competing builds or tests.

## Manual release gate

Dispatch [Release Tests](../../.github/workflows/release-tests.yml) on the candidate ref. Tags never start it. A newer dispatch on the same ref cancels the older run. Two jobs run in parallel with an overall target under 20 minutes. Keep local parent checks in place while remote reliability is verified.

- Ubuntu 24.04 has 15 minutes for the combined browser set and a production renderer build. Chromium checks onboarding, settings, diagnostics, offline MathJax rendering and opening a real PDF in the bundled MuPDF worker via Vite preview.
- One macOS 26 ARM64 runner has 20 minutes to build the desktop app once, check the executable and bundled resources, and run all eight journeys. Each job uploads its own evidence only on failure.

Use `@release` to extend the portable `@core` set with high-risk regression cases. Aim for 90–115 combined cases covering editing, review, comments, PDF sync, Markdown, CSV, agents, Git, history and settings. Hygiene enforces a maximum of 120 discovered cases in the union and counts a case carrying both tags once.

```sh
pnpm -C apps/desktop exec playwright test -c playwright.config.ts --grep '@core\b|@release\b' --workers=2
pnpm -C apps/desktop build
pnpm -C apps/desktop exec playwright test -c playwright.production.config.ts --project=chromium
```

## Electron checks

Set `CATALEX_TEST_BACKGROUND_WINDOWS=1` when launching the real app. It uses a secondary display when available and avoids taking focus. Focus-specific checks can still bring a window forward.

```sh
export CATALEX_TEST_BACKGROUND_WINDOWS=1
pnpm verify:release-desktop
# Reuse the same candidate for focused checks.
pnpm -C apps/desktop test:electron-persistence
pnpm -C apps/desktop test:electron-windows
```

Both verification commands accept `--skip-build` to reuse an existing candidate. The shared harness opens the packaged `catalex://app` renderer with disposable profiles and projects. It accepts `CATALEX_TEST_EXECUTABLE` or `CATALEX_SMOKE_EXECUTABLE` for an existing build. Failure screenshots go to `output/playwright/electron/`. Set `CATALEX_SAVE_SHOTS=1` for successful runs too.

The [manifest](../../apps/desktop/e2e/electron/manifest.json) lists the eight `core` journeys. The fast `verify:desktop` command runs only the launch and profile pair in the first row.

| Desktop script | What it verifies |
| --- | --- |
| `test:electron-launch` | First launch, project creation, typing, save, restart, profile persistence and single-instance behavior |
| `test:electron-persistence` | External file reload, dirty conflicts and unsaved edits across restart |
| `test:electron-comments` | Inline comment anchors after a rename and restart |
| `test:electron-draft` | Accept and reject local agent drafts while preserving concurrent human edits |
| `test:electron-reviewer` | Read-only paper isolation and saved review stages after reopening |
| `test:electron-windows` | Exclusive project ownership, settings, workspace and pop-out synchronization |
| `test:electron-pdf` | Native PDF loading, worker rendering, menu export and print title restoration |
| `test:electron-service` | Unsaved content and safe close after the isolated native helper fails |

Read prerequisites before selecting a `specialist` or `localCanary` entry. See [agent harnesses](../development/agent-harnesses.md) and [private draft snapshots](private-draft-snapshots.md) for provider and draft boundaries.

Ubuntu Chromium coverage does not establish Linux desktop support. Report actual runtime and installer coverage separately for each platform.

## Local Mac canary

Run `pnpm canary:local` by hand after `pnpm build:native` or a desktop build of the candidate. It refuses to run in CI. It uses a temporary home and compiles the same one-page document with local `latexmk` (or `pdflatex`) and the native helper's embedded Tectonic. It checks the SyncTeX source mapping and compares the text MuPDF extracts from both PDFs. A cold Tectonic cache may require a network download.

The report records macOS, Node, pnpm, TeX and agent versions. It checks the command-line interfaces for Claude, Codex, Pi and Antigravity (`agy`). Missing optional tools and disabled live inference show `SKIP`. Broken tools or mismatched outputs show `FAIL` and return a nonzero exit code. Review skips before claiming coverage. Only `pnpm canary:local --paid-inference` sends a small prompt to each compatible agent and may incur charges. It uses provider keys from the environment and a disposable profile.

## macOS permission prompts

To retest first-use prompts, quit Catalex, install the build under test and reset only its macOS privacy permissions.

```sh
tccutil reset All com.catalex.desktop
```

This [app-scoped reset](https://developer.apple.com/documentation/xcode/resetting-access-to-protected-resources-in-macos) preserves projects, chat history, settings and agent accounts. Earlier grants or denials can hide first-use prompts.

Open a small project in Downloads. Automatic Claude status and model checks should leave Apple Music, Photos, Desktop and unrelated Documents alone. Access to the selected project can trigger a legitimate prompt. Check model discovery with the existing account, then start a normal conversation to verify project instructions, skills and tool permissions. A tool accessing another protected resource can trigger a later prompt. Check macOS privacy-service logs for the responsible app and subprocess. Never grant Full Disk Access to mask a regression.
