import { beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useSettingsStore } from "@/stores/settings-store";
import { getReleaseNotes } from "@/lib/desktop/updater";
import { announceVersion } from "./use-whats-new";

vi.mock("sonner", () => ({ toast: { info: vi.fn() } }));
vi.mock("@/lib/desktop/updater", () => ({ getReleaseNotes: vi.fn() }));
vi.mock("@/components/agent-chat/markdown-renderer", () => ({
  MarkdownRenderer: vi.fn(),
}));
const seen = () => useSettingsStore.getState().lastSeenVersion;
beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({ lastSeenVersion: "0.4.0" });
});
it.each([
  undefined,
  "0.5.0",
])("silently records first or same version (%s)", async (previous) => {
  useSettingsStore.setState({ lastSeenVersion: previous });
  await announceVersion("0.5.0", vi.fn());
  expect(seen()).toBe("0.5.0");
  expect(getReleaseNotes).not.toHaveBeenCalled();
  expect(toast.info).not.toHaveBeenCalled();
});
it.each([
  "0.5.0",
  "0.3.0",
])("announces a change to %s once and reuses the body", async (version) => {
  vi.mocked(getReleaseNotes).mockResolvedValueOnce("Notes");
  const show = vi.fn();
  await announceVersion(version, show);
  expect(seen()).toBe(version);
  await announceVersion(version, show);
  expect(toast.info).toHaveBeenCalledTimes(1);
  const action = vi.mocked(toast.info).mock.calls[0][1]?.action;
  if (action && typeof action === "object" && "onClick" in action)
    action.onClick({} as never);
  expect(show).toHaveBeenCalledWith(version, "Notes");
  expect(getReleaseNotes).toHaveBeenCalledTimes(1);
});
it("records missing notes without a toast", async () => {
  vi.mocked(getReleaseNotes).mockResolvedValueOnce(null);
  await announceVersion("0.5.0", vi.fn());
  expect(seen()).toBe("0.5.0");
  expect(toast.info).not.toHaveBeenCalled();
});
it("leaves a failed or already attempted launch unseen", async () => {
  vi.mocked(getReleaseNotes)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(undefined);
  await expect(announceVersion("0.5.0", vi.fn())).rejects.toThrow("offline");
  await announceVersion("0.5.0", vi.fn());
  expect(seen()).toBe("0.4.0");
  expect(toast.info).not.toHaveBeenCalled();
});
