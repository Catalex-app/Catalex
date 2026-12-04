import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { ReviewerRounds } from "./reviewer-rounds";

vi.mock("@/lib/desktop/core", () => ({ invoke: vi.fn() }));

const call = vi.mocked(invoke);
const switchRound = vi.fn(async () => {});
const createdAt = "2026-12-02T02:30:00Z";
const rows = [
  { id: "a", name: "First", createdAt, done: 5, missing: null, current: false },
  {
    id: "b",
    name: "Current round",
    createdAt,
    done: 0,
    missing: "Available when every section has content.",
    current: true,
  },
  {
    id: "c",
    name: "Third",
    createdAt,
    done: 1,
    missing: "Available when every section has content.",
    current: false,
  },
];
let root: Root;
let host: HTMLDivElement;

const render = () =>
  act(async () => {
    root.render(
      <ReviewerRounds root="/paper" reviewId="b" switchRound={switchRound} />,
    );
  });
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (item) =>
      (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name,
  )!;
const click = (name: string) => act(async () => button(name).click());
const choose = (id: string) =>
  act(async () => document.getElementById(id)!.click());
const action = (value: unknown) =>
  expect(call).toHaveBeenCalledWith("reviewer_rounds", {
    projectRoot: "/paper",
    expectedReviewId: "b",
    action: value,
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  call.mockImplementation(async (_command, args) => {
    const action = args?.action as { type?: string } | undefined;
    return action?.type === "list" ? rows : null;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("defaults carry-over on and uses local click time for an empty name", async () => {
  await render();
  await click("New review round");
  const dialog = document.querySelector('[role="dialog"]')!;
  const suggested =
    dialog.querySelector<HTMLInputElement>("#review-round-name")!.placeholder;
  expect(suggested).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  const carry = dialog.querySelectorAll<HTMLInputElement>(
    'input[type="checkbox"]',
  );
  expect(carry).toHaveLength(1);
  expect(carry[0].id).toBe("carryScales");
  expect(carry[0].checked).toBe(true);
  await click("Create");
  expect(switchRound).toHaveBeenCalledExactlyOnceWith({
    type: "create",
    name: suggested,
    carryScales: true,
  });
});

it("confirms deletion of two inactive rounds and excludes the current round", async () => {
  await render();
  await click("Review rounds");
  expect(document.body.textContent).toContain("5 of 6 done");
  await choose("a");
  expect(button("Open").disabled).toBe(false);
  expect(button("Delete").disabled).toBe(false);
  expect(button("Continue").disabled).toBe(true);
  await choose("b");
  expect(button("Delete").disabled).toBe(true);
  await choose("a");
  expect(button("Open").disabled).toBe(true);
  expect(button("Export").disabled).toBe(true);
  expect(button("Rename").disabled).toBe(false);
  await choose("a");
  await choose("b");
  await choose("c");
  expect(button("Rename").disabled).toBe(true);
  await click("Delete");
  expect(button("Delete").getAttribute("aria-pressed")).toBe("true");
  expect(call).toHaveBeenCalledTimes(1);
  await click("Continue");
  expect(document.body.textContent).toContain(
    "Permanently delete the selected rounds (2)?",
  );
  expect(call).toHaveBeenCalledTimes(1);
  await click("Delete rounds");
  action({ type: "delete", ids: ["a", "c"] });
});
