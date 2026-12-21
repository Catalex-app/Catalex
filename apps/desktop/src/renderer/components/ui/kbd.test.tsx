import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { hideShortcutKeysClassName, Kbd, ShortcutKeys } from "./kbd";

describe("shortcut keys", () => {
  it("defaults to a keycap and forwards native attributes", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <Kbd title="Command" className="extra">
        ⌘
      </Kbd>,
    );
    const key = host.querySelector("kbd")!;
    expect(key.dataset.slot).toBe("kbd");
    expect(key.dataset.variant).toBe("keycap");
    expect(key.title).toBe("Command");
    expect(key.classList).toContain("extra");
    expect(key.classList).toContain("shadow-xs");
  });

  it("groups soft keys and preserves a spoken modifier and a single gesture", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <ShortcutKeys
        className="ml-auto"
        data-settings-detail
        aria-hidden
        keys={[{ text: "⌥", ariaLabel: "Option" }, "Double-click"]}
      />,
    );
    const group = host.querySelector('[data-slot="shortcut-keys"]')!;
    expect(group.hasAttribute("data-settings-detail")).toBe(true);
    expect(group.getAttribute("aria-hidden")).toBe("true");
    expect(group.classList).toContain("ml-auto");
    expect(group.classList).toContain("gap-[2px]");
    const keys = group.querySelectorAll("kbd");
    expect(Array.from(keys, (key) => key.textContent)).toEqual([
      "⌥",
      "Double-click",
    ]);
    expect(keys[0].getAttribute("aria-label")).toBe("Option");
    expect(keys[1].hasAttribute("aria-label")).toBe(false);
    for (const key of keys) {
      expect(key.dataset.variant).toBe("soft");
      expect(key.classList).not.toContain("shadow-xs");
    }
  });

  it.each([
    "keycap",
    "on-color",
  ] as const)("applies %s to every key", (variant) => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <ShortcutKeys variant={variant} keys={["Ctrl", "+"]} />,
    );
    expect(host.firstElementChild?.classList).toContain(
      variant === "keycap" ? "gap-1" : "gap-[2px]",
    );
    expect(
      host.querySelectorAll(`kbd[data-variant="${variant}"]`),
    ).toHaveLength(2);
  });

  it("leaves no flex item when unassigned and hides the whole group on overflow", () => {
    expect(renderToStaticMarkup(<ShortcutKeys keys={[]} />)).toBe("");
    expect(hideShortcutKeysClassName).toBe(
      "[&_kbd]:hidden [&_[data-slot=shortcut-keys]]:hidden",
    );
  });
});
