import { describe, expect, it } from "vitest";
import { projectKey, projectRole } from "../project-role";

describe("project role", () => {
  it("uses the same author identity for legacy and explicit author entries", () => {
    expect(projectRole(undefined)).toBe("author");
    expect(projectRole("author")).toBe("author");
    expect(projectRole("reviewer")).toBe("reviewer");
    expect(projectKey("/paper")).toBe(projectKey("/paper", "author"));
    expect(projectKey("/paper", "reviewer")).not.toBe(projectKey("/paper"));
  });
  it.each([
    null,
    "",
    "invalid",
    1,
    {},
  ])("rejects an invalid saved role: %j", (role) => {
    expect(() => projectRole(role)).toThrow("Unknown project role");
    expect(() => projectKey("/paper", role as never)).toThrow(
      "Unknown project role",
    );
  });
});
