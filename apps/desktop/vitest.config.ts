import { defineConfig } from "vitest/config";
import path from "node:path";
import { buildDocumentCore } from "../../scripts/build-document-core.mjs";

buildDocumentCore();

// Plain .test.ts and .spec.ts files run in Node. Use .tsx for React and
// .dom.test.ts for cases needing browser globals or the desktop mocks.
// The same globs select jsdom and exclude it from Node, including older suites.
const domTests = [
  "src/renderer/**/*.{test,spec}.tsx",
  ...[
    "**/*.dom",
    "{dev,lib/desktop,lib/debug}/**/*",
    "__tests__/{*store*,*chat*,agent-*,project-*,multi-tab-*,session-*,workspace-*}",
    "hooks/{use-updater,use-whats-new}",
    "stores/{claude-model-*,cli-updates-store,codex-*,document-*,history-*,pi-*,project-*}",
    "stores/{provider-*,settings-*,subscription-*,zotero-*}",
    "components/update-button",
    "components/workspace/{external-app-selector,history-workspace-model}",
    "components/workspace/editor/!(comment-range)",
    "components/workspace/preview/{markdown-comment-source,pdf-canvas-cache,pdf-comments}",
    "components/workspace/preview/pdf-{minimap,reading-anchor,selection-geometry}",
    "lib/spelling/prose",
    "lib/{agent-harness,agent-pdf,agent-workspace,app-zoom}",
    "lib/{comment-chat-context,comment-close-wait,context-menu-coordinator,custom-models}",
    "lib/{git-conflicts,keyboard-*,latex-*,markdown-theme*,mouse-events}",
    "lib/{mupdf/mupdf-client,navigation-scroll,pdf-comment-relink,project-*}",
    "lib/{reviewer-agent-runtime,reviewer-evidence,workspace-state-storage}",
  ].map((pattern) => `src/renderer/${pattern}.{test,spec}.ts`),
];

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src/renderer"),
    },
  },
  test: {
    pool: "threads",
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: ["src/renderer/**/*.{test,spec}.ts"],
          exclude: domTests,
        },
      },
      {
        extends: true,
        test: {
          name: "jsdom",
          environment: "jsdom",
          include: domTests,
          setupFiles: ["./src/renderer/__tests__/mocks/desktop.ts"],
        },
      },
    ],
  },
});
