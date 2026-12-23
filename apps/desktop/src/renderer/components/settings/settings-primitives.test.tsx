import { FolderIcon, XIcon } from "lucide-react";
import { act, createRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsDropdown } from "./settings-dropdown";
import { SettingsRow } from "./settings-layout";
import {
  SettingsAction,
  SettingsEmptyState,
  SettingsIconAction,
  SettingsInput,
  SettingsInputAction,
  SettingsListItem,
  SettingsNotice,
  SettingsStatus,
  SettingsUtility,
} from "./settings-primitives";
import { SettingsSwitch } from "./settings-switch";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(children: ReactNode) {
  act(() => root.render(children));
}

function press(target: Element, key: string, isComposing = false) {
  const event = new KeyboardEvent("keydown", {
    key,
    isComposing,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe("SettingsRow", () => {
  it("keeps a wrapping foreground title, inline help and ordered sans controls", async () => {
    render(
      <SettingsRow
        id="folder"
        className="px-3"
        title="Theme folder"
        icon={<FolderIcon />}
        help="Choose a directory."
        description="Used for custom themes"
        status="Saved"
        secondary={<SettingsUtility>Reset</SettingsUtility>}
        message="Changes applied"
      >
        <SettingsAction>Browse</SettingsAction>
      </SettingsRow>,
    );
    const row = container.querySelector('[data-settings-row-id="folder"]')!;
    expect(row.classList).toContain("px-3");
    const help = row.querySelector<HTMLButtonElement>(
      '[aria-label="About Theme folder"]',
    )!;
    const title = help.previousElementSibling!;
    expect(title.textContent).toBe("Theme folder");
    expect(Array.from(title.classList)).toEqual(
      expect.arrayContaining([
        "min-w-0",
        "text-sm",
        "font-normal",
        "text-foreground",
      ]),
    );
    expect(title.classList).not.toContain("whitespace-nowrap");
    expect(row.querySelector(".lucide-folder")).toBeTruthy();
    expect(help.parentElement?.nextElementSibling?.textContent).toBe(
      "Used for custom themes",
    );
    await act(async () => help.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      "Choose a directory.",
    );

    const controls = row.querySelector(".font-sans")!;
    expect(controls.classList).not.toContain("font-mono");
    expect(Array.from(controls.children, (child) => child.textContent)).toEqual(
      ["Saved", "Reset", "Browse"],
    );
    const message = row.querySelector('[aria-live="polite"]')!;
    expect(message.textContent).toBe("Changes applied");
    expect(message.classList).toContain("justify-end");
    expect(message.classList).toContain("text-right");
  });

  it("allows a custom title action and content overrides", () => {
    render(
      <SettingsRow
        title=""
        titleAction={<button type="button">Details</button>}
        contentClassName="font-mono gap-3"
      >
        v1.0
      </SettingsRow>,
    );
    expect(container.querySelector("button")?.textContent).toBe("Details");
    expect(container.querySelector(".font-mono.gap-3")?.textContent).toBe(
      "v1.0",
    );
    expect(container.querySelector(".font-sans")).toBeNull();
  });
});

describe("SettingsInput", () => {
  it("puts optional actions around the field and invalid styling on the shell", () => {
    render(<SettingsInput aria-label="Name" />);
    expect(container.querySelector("input")?.classList).toContain("font-sans");
    const inputRef = createRef<HTMLInputElement>();
    const save = vi.fn();
    render(
      <SettingsInput
        mono
        aria-label="Endpoint"
        aria-invalid
        inputRef={inputRef}
        inputClassName="text-right"
        containerClassName="w-56"
        startActions={
          <SettingsInputAction iconOnly disabled aria-label="Clear">
            <XIcon />
          </SettingsInputAction>
        }
        endActions={
          <SettingsInputAction emphasis onClick={save}>
            Save
          </SettingsInputAction>
        }
      />,
    );
    const shell = container.querySelector("[data-settings-input]")!;
    expect(shell.classList).toContain("w-56");
    expect(shell.classList).toContain("focus-within:border-foreground");
    expect(shell.classList).toContain(
      "has-[[aria-invalid=true]]:border-destructive",
    );
    expect(shell.className).not.toMatch(/focus-within:ring-|ring-ring/);
    const input = inputRef.current!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.classList).toContain("font-mono");
    expect(input.classList).toContain("text-right");
    expect(
      input.previousElementSibling?.querySelector("button:disabled")?.classList,
    ).toContain("w-6");
    const button = input.nextElementSibling!.querySelector("button")!;
    expect(button.classList).toContain("text-foreground");
    button.click();
    expect(save).toHaveBeenCalledOnce();
  });

  it.each([
    "Enter",
    "Escape",
  ])("guards composing and handled %s events", (key) => {
    const handler = vi.fn((event) => event.preventDefault());
    const parent = vi.fn();
    render(
      <div onKeyDown={parent}>
        <SettingsInput onKeyDown={handler} />
      </div>,
    );
    const input = container.querySelector("input")!;
    expect(press(input, key, true).defaultPrevented).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    expect(press(input, key).defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
    expect(parent).not.toHaveBeenCalled();
  });
});

it("keeps switch semantics without visible state text or a nested indicator button", () => {
  const change = vi.fn();
  render(<SettingsSwitch checked label="Sync" onCheckedChange={change} />);
  const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.hasAttribute("data-settings-switch")).toBe(true);
  expect(toggle.classList).toContain("rounded-full");
  expect(toggle.classList).not.toContain("h-8");
  expect(toggle.getAttribute("aria-label")).toBe("Sync");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(toggle.textContent).toBe("");
  toggle.click();
  expect(change).toHaveBeenCalledWith(false);
  render(
    <SettingsSwitch
      checked={false}
      disabled
      label="Sync"
      onCheckedChange={change}
    />,
  );
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.textContent).toBe("");
  toggle.click();
  expect(change).toHaveBeenCalledOnce();
  render(<SettingsSwitch checked indicatorOnly size="sm" />);
  expect(container.querySelector("button")).toBeNull();
  expect(
    container.querySelector('[data-sidebar-switch-track][aria-hidden="true"]'),
  ).toBeTruthy();
});

it.each([
  [undefined, "font-sans"],
  [true, "font-mono"],
] as const)("uses the same font for dropdown triggers and options with technical=%s", (technical, font) => {
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = vi.fn();
  try {
    render(
      <SettingsDropdown
        ariaLabel="Theme"
        technical={technical}
        value="light"
        options={[
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
        onChange={vi.fn()}
      />,
    );
    const trigger = container.querySelector('[role="combobox"]')!;
    expect(trigger.classList).toContain(font);
    press(trigger, "ArrowDown");
    const labels = document.querySelectorAll(`[role="option"] .${font}`);
    expect(Array.from(labels, (label) => label.textContent)).toEqual([
      "Light",
      "Dark",
    ]);
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

describe("SettingsListItem", () => {
  it("aligns fixed entries with the list and omits optional controls", () => {
    render(<SettingsListItem title="Files" icon={FolderIcon} fixed />);
    expect(container.firstElementChild?.classList).not.toContain("pl-7");
    expect(container.firstElementChild?.classList).toContain(
      "text-muted-foreground",
    );
    expect(container.querySelector("button")).toBeNull();
  });

  it("keeps focus while saving without accepting drags or consuming arrows", () => {
    const reorder = {
      index: 1,
      active: false,
      target: false,
      start: vi.fn(),
      end: vi.fn(),
      hover: vi.fn(),
      drop: vi.fn(),
      move: vi.fn(),
    };
    render(<SettingsListItem title="Files" reorder={reorder} />);
    const grip = container.querySelector("button")!;
    expect(grip.parentElement?.firstElementChild).toBe(grip);
    grip.focus();
    render(
      <SettingsListItem
        title="Files"
        reorder={{ ...reorder, disabled: true }}
      />,
    );
    expect(document.activeElement).toBe(grip);
    expect(grip.draggable).toBe(false);
    expect(grip.getAttribute("aria-disabled")).toBe("true");
    expect(grip.classList).toContain("cursor-default");
    expect(grip.classList).toContain("opacity-45");
    grip.dispatchEvent(new Event("dragstart", { bubbles: true }));
    expect(reorder.start).not.toHaveBeenCalled();
    for (const key of ["ArrowUp", "ArrowDown"]) {
      expect(press(grip, key).defaultPrevented).toBe(false);
    }
    expect(reorder.move).not.toHaveBeenCalled();
  });

  it("supports keyboard and drag reordering alongside a controlled switch", () => {
    const reorder = {
      index: 2,
      active: true,
      target: true,
      leave: vi.fn(),
      start: vi.fn(),
      end: vi.fn(),
      hover: vi.fn(),
      drop: vi.fn(),
      move: vi.fn(),
    };
    const change = vi.fn();
    render(
      <SettingsListItem
        title="Outline"
        subtitle="Workspace"
        reorderPosition="end"
        meta="Built in"
        checked={false}
        switchLabel="Show outline"
        onCheckedChange={change}
        reorder={reorder}
      />,
    );
    const grip = container.querySelector<HTMLButtonElement>(
      '[aria-label="Move Outline"]',
    )!;
    expect(grip.parentElement?.lastElementChild).toBe(grip);
    expect(grip.draggable).toBe(true);
    expect(grip.getAttribute("aria-keyshortcuts")).toBe("ArrowUp ArrowDown");
    expect(press(grip, "ArrowUp").defaultPrevented).toBe(true);
    expect(press(grip, "ArrowDown").defaultPrevented).toBe(true);
    expect(press(grip, "Tab").defaultPrevented).toBe(false);
    expect(reorder.move.mock.calls).toEqual([[1], [3]]);
    const dataTransfer = { setData: vi.fn(), effectAllowed: "" };
    for (const name of ["dragstart", "dragover", "drop", "dragend"]) {
      grip.dispatchEvent(
        Object.assign(new Event(name, { bubbles: true, cancelable: true }), {
          dataTransfer,
        }),
      );
    }
    expect(dataTransfer.setData).toHaveBeenCalledWith("text/plain", "Outline");
    expect(dataTransfer.effectAllowed).toBe("move");
    for (const callback of [
      reorder.start,
      reorder.hover,
      reorder.drop,
      reorder.end,
    ]) {
      expect(callback).toHaveBeenCalledOnce();
    }
    const toggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show outline"]',
    )!;
    grip.dispatchEvent(
      new MouseEvent("dragleave", { bubbles: true, relatedTarget: toggle }),
    );
    expect(reorder.leave).not.toHaveBeenCalled();
    grip.dispatchEvent(
      new MouseEvent("dragleave", { bubbles: true, relatedTarget: container }),
    );
    expect(reorder.leave).toHaveBeenCalledOnce();
    toggle.click();
    expect(change).toHaveBeenCalledWith(true);
    render(
      <SettingsListItem
        title="Outline"
        checked
        switchDisabled
        onCheckedChange={change}
      />,
    );
    expect(
      container.querySelector('[aria-label="Outline"]:disabled'),
    ).toBeTruthy();
  });
});

it("uses muted labels with status dots or a busy spinner", () => {
  render(
    <>
      <SettingsStatus>Ready</SettingsStatus>
      <SettingsStatus tone="busy">Checking</SettingsStatus>
    </>,
  );
  expect(container.firstElementChild?.classList).toContain(
    "text-muted-foreground",
  );
  expect(container.querySelector(".size-2.bg-emerald-500")).toBeTruthy();
  expect(
    container.querySelector("svg.animate-spin")?.parentElement?.textContent,
  ).toBe("Checking");
});

it("renders inline notices, callouts with actions and centered empty states", () => {
  render(
    <>
      <SettingsNotice tone="error">Failed</SettingsNotice>
      <SettingsNotice
        tone="warning"
        callout
        action={<SettingsAction>Retry</SettingsAction>}
      >
        Offline
      </SettingsNotice>
      <SettingsEmptyState>No entries</SettingsEmptyState>
    </>,
  );
  expect(container.querySelector("span.text-destructive")?.textContent).toBe(
    "Failed",
  );
  expect(
    container.querySelector(".border.rounded-lg button")?.textContent,
  ).toBe("Retry");
  expect(container.querySelector("p.text-center")?.textContent).toBe(
    "No entries",
  );
});

it("keeps utility actions quiet and merges icon overrides with accessible names", () => {
  render(
    <>
      <SettingsUtility>Reset</SettingsUtility>
      <SettingsIconAction
        title="Remove"
        aria-label="Remove item"
        className="size-8"
      >
        <XIcon />
      </SettingsIconAction>
    </>,
  );
  const [utility, icon] = container.querySelectorAll("button");
  expect(utility.dataset.variant).toBe("ghost");
  expect(utility.classList).toContain("text-muted-foreground");
  expect(utility.classList).toContain("hover:text-foreground");
  expect(icon.getAttribute("aria-label")).toBe("Remove item");
  expect(icon.classList).toContain("size-8");
  expect(icon.classList).not.toContain("size-7");
  expect(icon.classList).toContain("text-muted-foreground");
});
