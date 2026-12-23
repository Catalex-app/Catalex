import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { Input } from "./input";
import { Textarea } from "./textarea";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps bare inputs directly refable and groups only fields with a shell or actions", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const ref = createRef<HTMLInputElement>();
  try {
    await act(async () =>
      root.render(
        <Input
          ref={ref}
          aria-invalid
          mono
          className="h-7"
          inputClassName="text-right"
        />,
      ),
    );
    expect(host.firstElementChild).toBe(ref.current);
    expect(ref.current?.dataset.slot).toBe("input");
    expect(ref.current?.getAttribute("aria-invalid")).toBe("true");
    for (const token of [
      "h-7",
      "text-right",
      "font-mono",
      "focus:border-foreground",
    ]) {
      expect(ref.current?.classList).toContain(token);
    }

    for (const props of [
      { startActions: <button type="button">Find</button> },
      { endActions: <button type="button">Clear</button> },
      { containerClassName: "w-48" },
    ]) {
      await act(async () => root.render(<Input {...props} inputRef={ref} />));
      const group = host.querySelector('[data-slot="input-group"]');
      expect(group).toBe(host.firstElementChild);
      expect(group?.classList).toContain("focus-within:border-foreground");
      expect(group?.querySelector("input")).toBe(ref.current);
      expect(ref.current?.classList).not.toContain("border");
    }
  } finally {
    await act(async () => root.unmount());
  }
});

describe("shared input keyboard ownership", () => {
  for (const Component of [Input, Textarea]) {
    it(`${Component.name} leaves IME Enter/Escape native and skips application actions`, async () => {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      const action = vi.fn();
      const parent = vi.fn();
      await act(async () =>
        root.render(
          <div onKeyDown={parent}>
            <Component onKeyDown={action} />
          </div>,
        ),
      );
      const input = host.querySelector("input, textarea")!;
      for (const key of ["Enter", "Escape"]) {
        const event = new KeyboardEvent("keydown", {
          key,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        });
        input.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
      expect(action).not.toHaveBeenCalled();
      expect(parent).not.toHaveBeenCalled();
      await act(async () => root.unmount());
      host.remove();
    });
    it(`${Component.name} keeps control-specific actions and stops handled keys`, async () => {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      const action = vi.fn((event) => event.preventDefault());
      const parent = vi.fn();
      await act(async () =>
        root.render(
          <div onKeyDown={parent}>
            <Component onKeyDown={action} />
          </div>,
        ),
      );
      host.querySelector("input, textarea")!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(action).toHaveBeenCalledTimes(1);
      expect(parent).not.toHaveBeenCalled();
      await act(async () => root.unmount());
      host.remove();
    });
  }
});
