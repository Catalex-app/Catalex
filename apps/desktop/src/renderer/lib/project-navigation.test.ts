import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateProjectScreen } from "./project-navigation";

const projectRoot = "/project";
const root = document.documentElement;
const animateRow = vi.fn(() => ({ cancel: vi.fn() }));

beforeEach(() => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.stubGlobal("CSS", { supports: () => true });
  Object.defineProperty(root, "animate", {
    configurable: true,
    value: animateRow,
  });
  document.body.innerHTML = `
    <main data-project-screen>
      <div data-testid="welcome-layout">
        <div data-project-path="/other"></div>
        <div data-project-path="/project" data-project-role="author"></div>
        <div data-project-path="/project" data-project-role="reviewer"></div>
      </div>
    </main>
  `;
});

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "startViewTransition");
  Reflect.deleteProperty(root, "animate");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  animateRow.mockClear();
});

function mockViewTransition(start: (update: () => void) => unknown) {
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: start,
  });
}

describe.each(["open", "close"] as const)("%s project", (direction) => {
  it.each([
    { role: "reviewer", sign: -1, travelByRow: [8, 5, 20] },
    { role: "author", sign: 1, travelByRow: [8, 20, 5] },
    { role: undefined, sign: 1, travelByRow: [8, 20, 5] },
  ])("keeps the row ranks and animates with role $role", async ({
    role,
    sign,
    travelByRow,
  }) => {
    let finish = () => {};
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const isMirrored = role === "reviewer";
    const mirrorAttribute = "data-project-navigation-mirrored";
    mockViewTransition((update) => {
      expect(root.dataset.projectNavigation).toBe(direction);
      expect(root.hasAttribute(mirrorAttribute)).toBe(isMirrored);
      update();
      return {
        ready: Promise.resolve(),
        finished,
        updateCallbackDone: finished,
      };
    });
    const update = vi.fn();
    const navigation = updateProjectScreen(
      direction,
      update,
      projectRoot,
      role,
    );
    try {
      await Promise.resolve();
      expect(update).toHaveBeenCalledOnce();
      expect(root.hasAttribute(mirrorAttribute)).toBe(isMirrored);
      expect(animateRow).toHaveBeenCalledTimes(6);
      for (const [index, travel] of travelByRow.entries()) {
        const offset = { transform: `translateX(${travel * sign}px)` };
        const rest = { transform: "none" };
        expect(animateRow).toHaveBeenNthCalledWith(
          index * 2 + 1,
          direction === "open" ? [rest, offset] : [offset, rest],
          expect.objectContaining({
            pseudoElement: `::view-transition-${direction === "open" ? "old" : "new"}(project-row-${index})`,
          }),
        );
      }
    } finally {
      finish();
      await navigation;
    }
    expect(root.hasAttribute(mirrorAttribute)).toBe(false);
    expect(root.hasAttribute("data-project-navigation")).toBe(false);
  });
});

it("clears the mirror marker if starting the transition throws", async () => {
  mockViewTransition(() => {
    expect(root.hasAttribute("data-project-navigation-mirrored")).toBe(true);
    throw new Error("View transition could not start");
  });
  const update = vi.fn();
  await updateProjectScreen("open", update, projectRoot, "reviewer");
  expect(update).toHaveBeenCalledOnce();
  expect(root.hasAttribute("data-project-navigation-mirrored")).toBe(false);
  expect(root.hasAttribute("data-project-navigation")).toBe(false);
});
