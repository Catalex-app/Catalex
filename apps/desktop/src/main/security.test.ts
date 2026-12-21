import { describe, expect, it } from "vitest";
import {
  hasAllowedExternalUrlScheme,
  isAllowedExternalUrl,
  RENDERER_CSP,
} from "./security";

const directives = new Map(
  RENDERER_CSP.split(";").map((directive) => {
    const [name, ...sources] = directive.trim().split(/\s+/);
    return [name, sources];
  }),
);

describe("packaged renderer content policy", () => {
  it("allows CodeMirror runtime styles without nonce rules that disable them", () => {
    const styles = directives.get("style-src")!;
    expect(styles).toContain("'unsafe-inline'");
    expect(styles.some((source) => source.startsWith("'nonce-"))).toBe(false);
  });

  it("allows MuPDF WebAssembly while forbidding inline scripts and JavaScript eval", () => {
    expect(directives.get("script-src")).toEqual([
      "'self'",
      "'wasm-unsafe-eval'",
    ]);
    expect(directives.get("worker-src")).toEqual(["'self'", "blob:"]);
  });

  it("allows local theme fonts, embedded fonts and trusted Google fonts", () => {
    expect(directives.get("font-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "catalex-asset:",
        "data:",
        "https://fonts.gstatic.com",
      ]),
    );
    expect(directives.get("style-src")).toContain(
      "https://fonts.googleapis.com",
    );
  });

  it("limits image and frame content to app resources, local assets and blobs", () => {
    expect(directives.get("img-src")).toEqual([
      "'self'",
      "catalex-asset:",
      "data:",
      "blob:",
    ]);
    expect(directives.get("frame-src")).toEqual(["'self'", "blob:"]);
    expect(directives.get("default-src")).toEqual(["'self'"]);
  });

  it("permits required data services without allowing arbitrary network origins", () => {
    const connections = directives.get("connect-src")!;
    expect(connections).toEqual(
      expect.arrayContaining([
        "catalex-asset:",
        "https://ccfddl.github.io",
        "https://ccfddl.com",
      ]),
    );
    expect(connections).not.toContain("https://api.zotero.org");
    for (const unrestricted of ["*", "http:", "https:", "file:", "ipc:"]) {
      expect(connections).not.toContain(unrestricted);
    }
  });
});

describe("external URL allowlist", () => {
  it("allows https, http, mailto, and zotero deep links", () => {
    expect(isAllowedExternalUrl("https://www.zotero.org/settings/keys")).toBe(
      true,
    );
    expect(isAllowedExternalUrl("http://example.com")).toBe(true);
    expect(isAllowedExternalUrl("mailto:author@example.com")).toBe(true);
    expect(isAllowedExternalUrl("zotero://select/library/items/ABCD1234")).toBe(
      true,
    );
    expect(
      isAllowedExternalUrl("zotero://open-pdf/library/items/PDFKEY12?page=3"),
    ).toBe(true);
  });

  it("rejects disallowed protocols and URLs containing whitespace or control characters", () => {
    expect(hasAllowedExternalUrlScheme("ZOTERO://select/item")).toBe(true);
    expect(hasAllowedExternalUrlScheme("zotero-other:open")).toBe(false);
    expect(isAllowedExternalUrl("unknown://example.com")).toBe(false);
    expect(isAllowedExternalUrl("https://example.com/\u0000")).toBe(false);
    expect(isAllowedExternalUrl("mailto:user@host\u00a0")).toBe(false);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedExternalUrl("zotero://select/library/items/A B")).toBe(
      false,
    );
    expect(isAllowedExternalUrl("zotero://select/library/items/A\nB")).toBe(
      false,
    );
    expect(isAllowedExternalUrl("https://example.com/\tfoo")).toBe(false);
  });
});
