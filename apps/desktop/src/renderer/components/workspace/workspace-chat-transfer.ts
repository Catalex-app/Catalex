import { WORKSPACE_PANEL_EXPAND_ANIMATION_MS } from "./use-workspace-layout-animation";

export type ComposerTransferPhase =
  | "idle"
  | "drawer_exit"
  | "panel_exit"
  | "panel_tv_exit"
  | "panel_enter_prep"
  | "panel_enter"
  | "drawer_enter_prep"
  | "drawer_enter";

export const COMPOSER_TRANSFER_SOURCE_EXIT_MS = 180;
export const COMPOSER_TRANSFER_REVERSE_SOURCE_EXIT_MS = 180;
export const COMPOSER_TRANSFER_TARGET_ENTER_MS = 210;

/** Shared Author/Reviewer choreography. Hosts retain their own drawer geometry. */
export function runWorkspaceChatTransfer({
  toWorkspace,
  current,
  delay,
  phase,
  hidePanel,
  commit,
  enterDrawer,
}: {
  toWorkspace: boolean;
  current: () => boolean;
  delay: (callback: () => void, milliseconds: number) => void;
  phase: (value: ComposerTransferPhase) => void;
  hidePanel: (value: boolean) => void;
  commit: () => void;
  enterDrawer: () => void;
}) {
  hidePanel(false);
  phase(toWorkspace ? "drawer_exit" : "panel_exit");
  const exit = () => {
    if (!current()) return;
    delay(
      () => {
        if (!current()) return;
        if (!toWorkspace) hidePanel(true);
        commit();
        phase(toWorkspace ? "panel_enter_prep" : "drawer_enter_prep");
        delay(() => {
          window.requestAnimationFrame(() => {
            if (!current()) return;
            if (!toWorkspace) {
              enterDrawer();
              return;
            }
            phase("panel_enter");
            delay(() => {
              if (!current()) return;
              phase("idle");
              hidePanel(false);
            }, COMPOSER_TRANSFER_TARGET_ENTER_MS);
          });
        }, WORKSPACE_PANEL_EXPAND_ANIMATION_MS);
      },
      toWorkspace
        ? COMPOSER_TRANSFER_SOURCE_EXIT_MS
        : COMPOSER_TRANSFER_REVERSE_SOURCE_EXIT_MS,
    );
  };
  if (toWorkspace) exit();
  else window.requestAnimationFrame(() => window.requestAnimationFrame(exit));
}
