import {
  Undo2Icon,
  Redo2Icon,
  ScissorsIcon,
  CopyIcon,
  ClipboardPasteIcon,
  TextSelectIcon,
  ExternalLinkIcon,
  LinkIcon,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { getContextMenuCoordinator } from "@/lib/context-menu-coordinator";
import {
  CONTEXT_MENU_EVENT,
  CONTEXT_MENU_DISMISS_EVENT,
  installContextMenus,
  type ContextMenuRequest,
  type ContextAction,
} from "@/lib/context-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
} from "./context-menu";

const actionIcons: Record<string, LucideIcon> = {
  Undo: Undo2Icon,
  Redo: Redo2Icon,
  Cut: ScissorsIcon,
  Copy: CopyIcon,
  Paste: ClipboardPasteIcon,
  "Select All": TextSelectIcon,
  "Open Link": ExternalLinkIcon,
  "Copy Link": LinkIcon,
};

function renderAction(action: ContextAction, open: boolean) {
  const Icon = action.icon ?? actionIcons[action.label];
  const label = (
    <>
      {Icon ? (
        <Icon aria-hidden="true" className="mr-2 size-4" />
      ) : (
        <span aria-hidden="true" className="mr-2 size-4 shrink-0" />
      )}
      {action.label}
    </>
  );
  return (
    <Fragment key={action.label}>
      {action.separator && <ContextMenuSeparator />}
      {action.children ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={action.disabled}>
            {label}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {action.children.map((child) => renderAction(child, open))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : (
        <ContextMenuItem
          checked={action.checked}
          disabled={action.disabled}
          onPointerLeave={(event) => {
            // Radix otherwise focuses the closing menu after the action restored editor focus.
            if (!open) event.preventDefault();
          }}
          onSelect={() => {
            // Native editing commands need the source to be focusable
            // after Radix closes and the coordinator restores the background.
            setTimeout(() => {
              Promise.resolve()
                .then(action.run)
                .catch((error: unknown) => {
                  toast.error(`${action.label} failed`, {
                    description: String(error),
                  });
                });
            }, 0);
          }}
        >
          {label}
        </ContextMenuItem>
      )}
    </Fragment>
  );
}

/** One shared Radix menu serves text surfaces, including preview iframes. */
export function AppContextMenu() {
  const [request, setRequest] = useState<ContextMenuRequest | null>(null);
  const [revision, setRevision] = useState(0);
  const activeRequest = useRef<ContextMenuRequest | null>(null);
  const trigger = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const dismiss = useCallback(() => {
    activeRequest.current = null;
    setOpen(false);
    setRequest(null);
    setRevision((value) => value + 1);
  }, []);
  const host = request?.portalContainer;
  useEffect(() => {
    if (!open || !host) return;
    // Dialogs can unmount independently of this window-level menu.
    if (!host.isConnected) {
      dismiss();
      return;
    }
    const observer = new MutationObserver(() => {
      if (!host.isConnected) dismiss();
    });
    observer.observe(host.ownerDocument, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [open, host, dismiss]);
  useEffect(() => {
    const remove = installContextMenus(document);
    const show = (event: Event) => {
      // Iframe requests follow the same rule as document right-clicks.
      if (!getContextMenuCoordinator(document).canOpen()) return;
      const next = (event as CustomEvent<ContextMenuRequest>).detail;
      activeRequest.current = next;
      flushSync(() => {
        setRequest(next);
        setRevision((value) => value + 1);
      });
      if (next.actions.length)
        trigger.current?.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: next.x,
            clientY: next.y,
          }),
        );
      if (next.loadActions) {
        void next
          .loadActions()
          .then((actions) => {
            if (activeRequest.current === next)
              setRequest({ ...next, actions });
          })
          .catch(() => {
            if (activeRequest.current === next)
              setRequest({
                ...next,
                actions: next.actions.map((action) =>
                  action.label === "Checking spelling…"
                    ? { ...action, label: "Spelling suggestions unavailable" }
                    : action,
                ),
              });
          });
      }
    };
    window.addEventListener(CONTEXT_MENU_EVENT, show);
    window.addEventListener(CONTEXT_MENU_DISMISS_EVENT, dismiss);
    return () => {
      activeRequest.current = null;
      remove();
      window.removeEventListener(CONTEXT_MENU_EVENT, show);
      window.removeEventListener(CONTEXT_MENU_DISMISS_EVENT, dismiss);
    };
  }, [dismiss]);
  return (
    <ContextMenu
      key={revision}
      modal={false}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) activeRequest.current = null;
      }}
    >
      <ContextMenuTrigger asChild>
        <span
          ref={trigger}
          aria-hidden="true"
          className="pointer-events-none fixed size-0"
        />
      </ContextMenuTrigger>
      <ContextMenuContent
        portalContainer={request?.portalContainer}
        className="min-w-44 data-[state=closed]:pointer-events-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
        }}
        onEscapeKeyDown={() => request?.restoreFocus()}
      >
        {request?.actions.map((action) => renderAction(action, open))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
