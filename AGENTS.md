# Catalex Agent Notes

See [Contributing](CONTRIBUTING.md), [the repository map](docs/development/architecture.md), and [testing conventions](docs/testing/README.md) for setup, module boundaries, and checks.

## GitHub Issue Manager

- Use the project-local [$github-issue-manager-catalex](.agents/skills/github-issue-manager-catalex/SKILL.md) to select, start, continue, or complete GitHub issues, including completion commits. Prefer this copy over the global issue-manager skill for this project.
- Read `.githubissues.json` at the repository root for the task repository; follow the skill's setup instructions if it is missing. Keep this machine-local configuration ignored by Git.
- Keep project checks, branch rules, and version commands in this file.
- Target routing override: select 'target:dev' if not specified.

## Implementation Guidelines

- Use English, and prefer simple wording, but don't omit necessary details.
- For the UI, try to avoid verbose explanatory text, be simple and compact, while not losing information
- Try to reuse the existing UI components and designs, unless the user explicitly ask for a new one. And when implementing new components, try to make the styling align with the existing UI. If you find it necessary to create new components, ask user for confirmation. This is mainly for the convenience of app maintainance, and give a coherent visual.
- For the backend, prefer simple and robust rules, and don't overengineer. However, do pay attention to the possible edge cases, to ensure robustness.

### UI Primitives & Focus Contract

- Reuse the shared controls in `apps/desktop/src/renderer/components/ui/`. Use `Button`, `ButtonGroup` (including `role="tablist"`), `Input` (optional `startActions`, `endActions`, and `mono`, wrapped by `SettingsInput` in Settings), `Textarea`, `Select`, `Checkbox`, `Dialog`, `Popover`, `DropdownMenu`, `ContextMenu`, `Hint` (from `tooltip.tsx`), `Badge`, `Kbd`, `Progress`, and `SearchablePicker`.
- Show one focus stroke. Bordered inputs and textareas use only `border-foreground` on click, typing, and Tab. Keep the system Highlight outline in forced colors.
- Let `focus.css` draw the keyboard-only inset outline (`outline-offset: -3px`) on ghost buttons, ButtonGroup buttons, tabs, SelectTrigger, and menu triggers. Keep pointer clicks quiet. Pickers and switches use a single dedicated stroke that fits within the surrounding layout.
- Never add legacy focus utilities (`ring-[3px]`, `ring-ring`, `outline-ring`, `border-ring`). Lower the ceiling in `scripts/test-hygiene.mjs` as existing uses are removed.

## Branding

- Root `branding.json` defines productName, namespace, appId, and profileDirectory. Change the display name independently of stable technical identifiers. Namespace changes require updating static package/crate names, resources, and integration checks. Preserve historical release notes and real repository/worktree names.

## Project

Catalex is a desktop app with related workspace packages, using pnpm workspaces, React, TypeScript, Vite, Electron, and a headless Rust service. The Claude Agent SDK bridge is bundled JavaScript running on Electron's Node runtime.

- `pnpm dev:desktop` prepares the native service and Claude bridge, then starts Electron with Vite.
- `pnpm build:desktop` builds the production application directory; `pnpm package:desktop` also creates a platform distributable. These scripts call `pnpm` internally, so `pnpm` must be on the PATH (run `corepack enable` once).
- `apps/desktop/backend/` contains the headless Rust service and bundled resources. Electron main, preload, and renderer code live in their respective directories under `apps/desktop/src/`. Packaging icons live in `apps/desktop/build/icons/`.
- Develop on the configured target branch. Push `dev` only at approved completion of a parent issue or an issue with no subissues. Keep subissue completion commits local until the parent is complete. Pushing to or merging into `main`, creating or pushing tags, bumping versions, and releasing require explicit user approval. Never force-push.

## Verification

Verify the working branch or the final merge candidate after any version update.

- Run commands from the repository root with `pnpm` or `npx --yes corepack pnpm`.
- **Subissue checks.** Run `pnpm check` for source checks, test hygiene, script and document-core tests, type checks, and unit tests. Run `pnpm test:affected` for checks selected by changed files. Preview with `pnpm test:affected --dry-run` and add any relevant checks it misses. Use `--files path ...` for changes already committed locally.
- **Parent or standalone checks.** Include the subissue checks and `pnpm verify:desktop` on macOS. It builds the app directory once and runs launch and profile-persistence smokes. Reuse a successful run on the same candidate, including one selected by `test:affected`. Exercise changed native IPC, subprocesses, restart behavior and packaged resources with the relevant Electron checks. Reserve installer packaging for installer work or approved releases. Follow the signing and version rules below.
- **Keep one test owner per subsystem.** Extend the owning suite or fixture for bug fixes. Do not add ticket-named `?debug=` routes, `*.spec.ts` files or `e2e/electron/*-smoke.mjs` scripts. Keep `@core` focused on 25–35 portable Author and Reviewer journeys, with a hard limit of 40 discovered cases. Run `pnpm test:hygiene` after changing tests. Wait for observable outcomes and lower the sleep ceiling when removing sleeps.
- **Flakes.** Fix the cause. If quarantine is necessary, link a tracking issue, record an owner and expiry, and restore coverage within 14 days. No permanent `test.fixme`.
- Never run the full browser suite serially as a gate. Do not start Docker, containers, or VMs on the developer's machine for checks.
- **After pushing.** For eligible pushes to `dev` or `main`, GitHub's **Tests** workflow runs lint, type checks, unit tests and the Ubuntu `@core` browser set. It selects Rust and packaged Electron checks by change scope. Report the result. If it fails, reopen the same issue if closed and fix the failure there as a small follow-up before starting the next task.
- **Release Tests.** Start `release-tests.yml` manually for the candidate ref and report both jobs. The gate targets under 20 minutes. Ubuntu runs the combined `@core` and `@release` browser set (120 cases maximum) and production startup. One macOS ARM64 runner builds once for the eight packaged journeys in `pnpm verify:release-desktop`. Tags do not trigger it. Keep local parent checks in place while remote reliability is verified. Run `pnpm canary:local` only by hand on a Mac for TeX and agent CLI compatibility. Paid inference requires explicit opt-in.
- Tests must pass on a clean machine. Do not rely on local tools or state such as a system LaTeX installation, agent CLIs, or saved settings; set up what a test needs or cover the missing case explicitly.
- Set `CATALEX_TEST_BACKGROUND_WINDOWS=1` when running the real Electron application for checks, so its windows open on a secondary display without taking focus. See `docs/testing/README.md`.
- For UI changes, inspect rendered behavior and visual fit yourself before asking the user to verify. Code checks and builds alone are insufficient. Prefer Playwright against Vite; use Computer Use only when explicitly requested.
- During visual iteration, skip repeated full production builds before user checks unless diagnosing compile, import, or runtime issues.
- If rendered checks are blocked, explain exactly why, report lighter checks run, and ask the user to verify manually.
- For new UI or animation behavior, also inspect a rendered harness and confirm it matches expectations; code assertions alone are insufficient.
- For duet↔vibe input-bar transfer changes, run `npx --yes corepack pnpm -C apps/desktop exec playwright test -c playwright.config.ts e2e/input-transfer-harness.spec.ts`.
- For sidebar section motion/overlap changes, run `npx --yes corepack pnpm -C apps/desktop exec playwright test -c playwright.config.ts e2e/sidebar-animation-harness.spec.ts`.

## Test organization

- Follow `docs/testing/README.md`: module tests beside source, renderer cross-module tests in `src/renderer/__tests__/`, and browser/Electron application tests in `e2e/`.
- Keep the existing Rust test layout and the sidecar MCP smoke entry point used by Rust integration tests.

## Branches and Delegation

- Develop on the configured target branch. An approved merge completion permits a temporary integration worktree; otherwise, do not create workspaces or switch branches without instruction.
- Use subagents only for independent, parallelizable work whose speed or quality gain justifies coordination and token costs. Handle small, tightly coupled, exploratory, and UI-polish tasks directly.
- When delegating, the primary agent owns task breakdown, review, integration, and final verification.

## Releases

- Before creating or updating a draft release, or pushing a tag that creates one, show the full proposed release notes in chat and wait for user approval. Include a short **TL;DR** followed by **Full Changelog**, and keep the approved text in the version's `CHANGELOG.md` entry.
- Stable macOS releases must use `npx --yes corepack pnpm package:mac:signed`. This signs with Developer ID, submits to Apple for notarization, and staples the ticket. Verify with `codesign --verify --deep --strict`, `xcrun stapler validate`, and `spctl --assess --type execute --verbose`; Gatekeeper must report `Notarized Developer ID`. Mount the final DMG and test its app, then upload that exact installer from `apps/desktop/release/signed/` to the draft. If signing or notarization fails, resolve it before uploading a stable installer.
- In-app updates work only for Developer ID signed builds, and only when the release carries the ZIP and `latest-mac.yml` next to the DMG; see [Releases](docs/development/releases.md). Preview and CI builds keep opening the release page. Upload all five signed update files to every release, and test a real update from the previous signed build before publishing a stable release that changes the update path.
- The desktop workflow creates preview drafts only for prerelease tags (`v*-*`), after validation and macOS ARM64 build/tests pass. Stable releases use the local signed build and manual draft upload described in [Releases](docs/development/releases.md). Regular `package:desktop` and CI builds use ad-hoc signing and do not notarize. Publishing and selecting Latest require separate user approval.
- `.release-env.sh` remains local and gitignored. Keep private signing keys outside the repo. Never print, commit, or paste private keys, signing passwords, or tokens; No signing material belongs in source control.
- Report platform coverage precisely: Windows/Linux workflow targets are not proof of runtime or installer parity. Electron uses a separate browser profile; preserving Rust domain data does not migrate browser-stored settings or preferences.
- Preserve and verify app state across windows and full application restarts. Do not add profile migrations without an explicit task.

## Versions

- Bump only for an approved merge-to-main patch, minor, or major choice, using the latest main version as the baseline. Otherwise, do not bump or create release tags.
- Use root `package.json` as the authoritative version. Apply an approved bump with `npx --yes corepack pnpm version:set <nextVersion>`, then run `npx --yes corepack pnpm version:check`.
- The script synchronizes the root, desktop, and Claude bridge package versions, `apps/desktop/backend/Cargo.toml`, and the root crate version in `Cargo.lock`; `version:check` verifies all five values.
- For version changes, before committing, run the required native build with the synchronized `apps/desktop/backend/Cargo.lock`; keep dependency versions and checksums unchanged for a version-only update.
- Pure version bumps need not change `pnpm-lock.yaml` unless dependencies or pnpm metadata also change.
- Keep unreleased changes under `## [Unreleased]` in `CHANGELOG.md`; prepare one nonempty `## [<version>]` entry for the approved release before final verification. The release workflow uses that entry verbatim.
- Every bump requires `npx --yes corepack pnpm build:desktop` before committing or tagging. Create an annotated tag on the verified final main commit with `git tag -a v<version> <verified-main-commit> -m "Catalex v<version>"`. Never use lightweight release tags: GitHub Desktop and Git's follow-tags behavior push annotated tags alongside their commits. Keep repository-local `push.followTags` enabled. Never rewrite an already-pushed tag.
- Publishing the resulting draft release requires separate approval.
