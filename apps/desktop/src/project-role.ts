export type ProjectRole = "author" | "reviewer";

export function projectRole(value?: unknown): ProjectRole {
  if (value === undefined || value === "author") return "author";
  if (value === "reviewer") return "reviewer";
  throw new Error("Unknown project role.");
}

/** Existing author keys remain valid without a migration. */
export function projectKey(path: string, role?: ProjectRole) {
  return projectRole(role) === "author" ? path : `reviewer:${path}`;
}
