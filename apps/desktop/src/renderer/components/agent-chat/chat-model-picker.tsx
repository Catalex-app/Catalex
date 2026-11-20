import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BotMessageSquareIcon,
  CheckIcon,
  ChevronDownIcon,
  Settings2Icon,
  ZapIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Hint } from "@/components/ui/tooltip";
import {
  PopupSurface,
  PopupHeader,
  PopupSeparator,
} from "@/components/ui/popup-surface";
import { ButtonGroup } from "@/components/ui/button-group";
import { Progress } from "@/components/ui/progress";
import { SettingsSwitch } from "@/components/settings/settings-switch";
import { invoke } from "@/lib/desktop/core";
import { cn } from "@/lib/utils";
import { consumeKey } from "@/lib/keyboard-events";
import { codexEffortLabel } from "@/lib/codex-models";
import {
  readSubscriptionUsage,
  type SubscriptionWindow,
} from "@/lib/subscription-usage";
import { ModelPickerTransition } from "./model-picker-transition";
import { ModelDescription } from "./model-description";

export type ComposerProvider = "claude" | "codex" | "pi";
export interface ChatModelOption {
  id: string;
  name: string;
  desc: string;
  modelId?: string;
}
export interface ChatModelPickerProps {
  provider: ComposerProvider;
  enabledProviders: Record<ComposerProvider, boolean>;
  ready: Record<ComposerProvider, boolean>;
  model: string | null;
  models: ChatModelOption[];
  modelsStatus: string;
  label: string;
  tooltipLabel?: string;
  blocked: boolean;
  effort: string;
  efforts: string[];
  fastMode: boolean;
  onProviderChange: (provider: ComposerProvider) => void;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: string) => void;
  onFastModeChange: (value: boolean) => void;
  onRefresh: () => void;
  /** Mini composer: show only an icon until its container is wide enough. */
  compact?: boolean;
  /** Optional controlled state, so callers can keep one composer popup open. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}
export function effortShortLabel(level: string) {
  return (
    (
      {
        minimal: "Min",
        low: "L",
        medium: "M",
        high: "H",
        xhigh: "XH",
        max: "Max",
        off: "Off",
      } as Record<string, string>
    )[level] ?? level
  );
}
function claudeEffortLabel(level: string) {
  return level === "xhigh"
    ? "Extra high"
    : level.charAt(0).toUpperCase() + level.slice(1);
}

/** Shared author/reviewer controls. Selection and execution policy belong to the caller. */
export function ChatModelPicker({
  provider: selectedProvider,
  enabledProviders,
  ready,
  model,
  models,
  modelsStatus,
  label: pickerLabel,
  tooltipLabel = pickerLabel,
  blocked: modelSelectionBlocked,
  effort: requestedEffort,
  efforts: effortOptions,
  fastMode,
  onProviderChange,
  onModelChange,
  onEffortChange,
  onFastModeChange,
  onRefresh,
  compact = false,
  open,
  onOpenChange,
  className,
}: ChatModelPickerProps) {
  const selectedEffort = requestedEffort || effortOptions[0] || "medium";
  const { claude: claudeReady, codex: codexReady, pi: piReady } = ready;
  const multipleProvidersEnabled =
    Object.values(enabledProviders).filter(Boolean).length > 1;
  const showEffort = !modelSelectionBlocked && effortOptions.length > 0;
  const [localOpen, setLocalOpen] = useState(false);
  const modelPickerOpen = open ?? localOpen;
  const setModelPickerOpen = (next: boolean) => {
    setLocalOpen(next);
    onOpenChange?.(next);
  };
  const modelPickerId = useId();
  const modelPickerRef = useRef<HTMLDivElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const [pickerPos, setPickerPos] = useState({ left: 0, bottom: 0 });
  const [usageRefresh, setUsageRefresh] = useState(0);
  const [subscriptionUsage, setSubscriptionUsage] = useState<{
    provider: ComposerProvider;
    windows: SubscriptionWindow[] | null;
  } | null>(null);
  useEffect(() => {
    if (!modelPickerOpen) return;
    let cancelled = false;
    setSubscriptionUsage(null);
    void (
      selectedProvider === "pi"
        ? Promise.resolve(null)
        : readSubscriptionUsage(selectedProvider)
    ).then(
      (windows) => {
        if (!cancelled)
          setSubscriptionUsage({ provider: selectedProvider, windows });
      },
      () => {
        if (!cancelled)
          setSubscriptionUsage({ provider: selectedProvider, windows: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [modelPickerOpen, selectedProvider, usageRefresh]);
  // Keep the popup anchored while the window is resized.
  useLayoutEffect(() => {
    if (!modelPickerOpen) return;
    const positionPicker = () => {
      const rect = modelButtonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = modelPickerRef.current?.offsetWidth ?? 288;
      setPickerPos({
        left: Math.max(
          8,
          Math.min(
            rect.left + (rect.width - width) / 2,
            window.innerWidth - width - 8,
          ),
        ),
        bottom: window.innerHeight - rect.top + 4,
      });
    };
    positionPicker();
    window.addEventListener("resize", positionPicker);
    return () => window.removeEventListener("resize", positionPicker);
  }, [modelPickerOpen]);
  useLayoutEffect(() => {
    if (modelPickerOpen) modelPickerRef.current?.focus({ preventScroll: true });
  }, [modelPickerOpen]);
  useEffect(() => {
    if (!modelPickerOpen) return;
    const close = (e: MouseEvent) => {
      if (
        !modelPickerRef.current?.contains(e.target as Node) &&
        !modelButtonRef.current?.contains(e.target as Node)
      )
        setModelPickerOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  });
  return (
    <>
      <Hint
        content={
          modelPickerOpen
            ? undefined
            : showEffort
              ? `${tooltipLabel} · Thinking effort: ${claudeEffortLabel(selectedEffort)}`
              : tooltipLabel
        }
      >
        <button
          ref={modelButtonRef}
          aria-label={
            compact ? "Model settings" : `${tooltipLabel} · Model settings`
          }
          aria-haspopup="dialog"
          aria-expanded={modelPickerOpen}
          aria-controls={modelPickerOpen ? modelPickerId : undefined}
          type="button"
          onClick={() => setModelPickerOpen(!modelPickerOpen)}
          className={cn(
            "flex h-7 min-w-6 items-center justify-center gap-1 rounded-md px-1 text-muted-foreground text-xs transition-colors hover:bg-muted hover:text-foreground",
            className,
          )}
        >
          {compact && (
            <BotMessageSquareIcon
              className="@min-[360px]/mini-composer:hidden size-3.5 shrink-0"
              aria-hidden="true"
            />
          )}
          <span
            className={cn(
              "min-w-0 items-center gap-1",
              compact ? "@min-[360px]/mini-composer:flex hidden" : "flex",
            )}
          >
            {selectedProvider === "codex" && fastMode && (
              <ZapIcon
                aria-label="Fast mode enabled"
                fill="currentColor"
                className="size-3 shrink-0"
              />
            )}
            <span className="max-w-[120px] truncate">{pickerLabel}</span>
            {showEffort && (
              <span className="shrink-0 text-muted-foreground/60">
                {effortShortLabel(selectedEffort)}
              </span>
            )}
          </span>
          <ChevronDownIcon
            className={cn(
              "size-3 shrink-0",
              compact && "@min-[360px]/mini-composer:block hidden",
            )}
            aria-hidden="true"
          />
        </button>
      </Hint>
      {modelPickerOpen &&
        createPortal(
          <PopupSurface
            ref={modelPickerRef}
            id={modelPickerId}
            role="dialog"
            aria-label="Model settings"
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              consumeKey(event);
              setModelPickerOpen(false);
              modelButtonRef.current?.focus();
            }}
            className="fixed flex w-72 max-w-[calc(100vw-1rem)] flex-col overflow-hidden"
            style={{
              left: pickerPos.left,
              bottom: pickerPos.bottom,
              maxHeight: `min(36rem, calc(100vh - ${pickerPos.bottom + 8}px))`,
              zIndex: 9999,
            }}
          >
            <PopupHeader
              action={
                <Hint
                  content={
                    selectedProvider === "pi"
                      ? "Agent Settings"
                      : "Manage legacy models"
                  }
                >
                  <button
                    type="button"
                    aria-label={
                      selectedProvider === "pi"
                        ? "Agent Settings"
                        : "Manage legacy models"
                    }
                    className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      setModelPickerOpen(false);
                      void invoke("open_settings_window", {
                        section: "agent",
                        provider: selectedProvider,
                      }).catch((error) =>
                        toast.error(
                          `Could not open Settings: ${String(error)}`,
                        ),
                      );
                    }}
                  >
                    <Settings2Icon className="size-3.5" />
                  </button>
                </Hint>
              }
            >
              <BotMessageSquareIcon
                className="size-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <h2>Model</h2>
            </PopupHeader>
            <PopupSeparator />
            {multipleProvidersEnabled ? (
              <div className="shrink-0 px-2 py-1.5">
                <div className="mb-1.5 font-medium text-muted-foreground text-xs">
                  Provider
                </div>
                <ButtonGroup aria-label="Provider" className="flex gap-1">
                  {[
                    {
                      id: "codex" as const,
                      label: "Codex",
                      ready: codexReady,
                    },
                    {
                      id: "claude" as const,
                      label: "Claude",
                      ready: claudeReady,
                    },
                    { id: "pi" as const, label: "Pi", ready: piReady },
                  ]
                    .filter((provider) => enabledProviders[provider.id])
                    .map((provider) => (
                      <button
                        key={provider.id}
                        aria-pressed={selectedProvider === provider.id}
                        className={cn(
                          "flex-1 rounded-md px-2 py-1.5 font-medium text-xs transition-colors motion-reduce:transition-none",
                          !provider.ready && "cursor-not-allowed opacity-50",
                          selectedProvider === provider.id
                            ? "bg-background text-foreground shadow-sm"
                            : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
                        )}
                        disabled={!provider.ready}
                        onClick={() => onProviderChange(provider.id)}
                      >
                        {provider.label}
                      </button>
                    ))}
                </ButtonGroup>
              </div>
            ) : null}

            {multipleProvidersEnabled && <PopupSeparator />}
            <ModelPickerTransition
              provider={`${selectedProvider}:${subscriptionUsage?.provider === selectedProvider ? "ready" : "loading"}`}
            >
              {selectedProvider !== "pi" && (
                <>
                  <div
                    role="group"
                    aria-label="Subscription usage"
                    data-subscription-usage=""
                    className="app-scrollbar max-h-40 shrink-0 space-y-2 overflow-y-auto px-2 py-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between font-medium text-muted-foreground">
                      <span>Subscription usage</span>
                      <button
                        type="button"
                        aria-label="Refresh subscription usage"
                        disabled={
                          subscriptionUsage?.provider !== selectedProvider
                        }
                        onClick={() => {
                          setSubscriptionUsage(null);
                          setUsageRefresh((value) => value + 1);
                        }}
                        className="hover:text-foreground disabled:opacity-50"
                      >
                        Refresh
                      </button>
                    </div>
                    <div data-subscription-content="" className="space-y-2">
                      {subscriptionUsage?.provider !== selectedProvider ? (
                        <div role="status" className="text-muted-foreground">
                          Loading usage...
                        </div>
                      ) : subscriptionUsage.windows?.length ? (
                        subscriptionUsage.windows.map((window) => (
                          <div key={window.id} className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span>{window.label}</span>
                              <span className="text-muted-foreground tabular-nums">
                                {Math.round(100 - window.usedPercent)}% left
                              </span>
                            </div>
                            <Progress
                              aria-label={`${window.label} subscription remaining`}
                              value={100 - window.usedPercent}
                              className="h-1.5"
                            />
                            {window.resetsAt && (
                              <div className="text-[10px] text-muted-foreground">
                                Resets{" "}
                                {new Date(window.resetsAt).toLocaleString(
                                  undefined,
                                  {
                                    month: "short",
                                    day: "numeric",
                                    hour: "numeric",
                                    minute: "2-digit",
                                  },
                                )}
                              </div>
                            )}
                          </div>
                        ))
                      ) : (
                        <div role="status" className="text-muted-foreground">
                          Usage unavailable
                        </div>
                      )}
                    </div>
                  </div>
                  <PopupSeparator />
                </>
              )}
              {/* Models */}
              <div
                data-model-provider={selectedProvider}
                className="app-scrollbar min-h-0 overflow-y-auto"
              >
                <div className="flex items-center justify-between px-2 py-1 font-medium text-muted-foreground text-xs">
                  <span>Available models</span>
                  <button
                    type="button"
                    disabled={modelsStatus === "loading"}
                    onClick={onRefresh}
                    className="hover:text-foreground disabled:opacity-50"
                  >
                    Refresh
                  </button>
                </div>
                {modelSelectionBlocked && (
                  <p className="px-2 py-2 text-muted-foreground text-xs">
                    {pickerLabel}
                  </p>
                )}
                {models.map((m) => (
                  <button
                    key={m.id}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors",
                      model === m.id
                        ? "bg-accent text-accent-foreground"
                        : "hover:bg-accent",
                    )}
                    aria-label={
                      "modelId" in m ? `${m.modelId} — ${m.desc}` : m.desc
                    }
                    onClick={() => onModelChange(m.id)}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="break-words font-medium text-xs">
                        {m.name}
                      </div>
                      {"modelId" in m && (
                        <div className="truncate font-mono text-[10px] text-muted-foreground">
                          {String(m.modelId)}
                        </div>
                      )}
                      <ModelDescription description={m.desc} />
                    </div>
                    {model === m.id && (
                      <CheckIcon className="size-3 shrink-0" />
                    )}
                  </button>
                ))}
              </div>

              {selectedProvider === "codex" && (
                <>
                  <PopupSeparator />
                  <div className="flex shrink-0 items-center justify-between px-2 py-1.5 text-xs">
                    <span className="flex items-center gap-1.5 font-medium text-muted-foreground">
                      Fast mode
                      <ZapIcon
                        aria-hidden="true"
                        data-fast-mode-icon=""
                        className="size-3 shrink-0"
                        fill={fastMode ? "currentColor" : "none"}
                      />
                    </span>
                    <Hint content="Faster responses on supported models. Uses more allowance. Applies to the next message.">
                      <button
                        type="button"
                        role="switch"
                        aria-label="Fast mode"
                        aria-checked={fastMode}
                        onClick={() => onFastModeChange(!fastMode)}
                        className="flex h-6 shrink-0 items-center rounded-md"
                      >
                        <SettingsSwitch
                          checked={fastMode}
                          size="sm"
                          indicatorOnly
                        />
                      </button>
                    </Hint>
                  </div>
                </>
              )}
              {showEffort && (
                <>
                  <PopupSeparator />

                  {/* Effort level */}
                  <div className="shrink-0 px-2 py-1.5">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="font-medium text-muted-foreground text-xs">
                        Effort
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {claudeEffortLabel(selectedEffort)}
                      </span>
                    </div>
                    <ButtonGroup
                      aria-label="Effort"
                      className="flex flex-wrap gap-1"
                    >
                      {effortOptions.map((level) => (
                        <Hint
                          content={
                            selectedProvider === "claude"
                              ? claudeEffortLabel(level)
                              : codexEffortLabel(level)
                          }
                          key={level}
                        >
                          <button
                            aria-pressed={selectedEffort === level}
                            aria-label={
                              selectedProvider === "claude"
                                ? claudeEffortLabel(level)
                                : codexEffortLabel(level)
                            }
                            className={cn(
                              "min-w-8 flex-1 rounded-md px-1 py-1.5 text-center font-medium text-xs transition-colors",
                              selectedEffort === level
                                ? "bg-background text-foreground shadow-sm"
                                : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
                            )}
                            onClick={() => onEffortChange(level)}
                          >
                            {effortShortLabel(level)}
                          </button>
                        </Hint>
                      ))}
                    </ButtonGroup>
                  </div>
                </>
              )}
            </ModelPickerTransition>
          </PopupSurface>,
          document.body,
        )}
    </>
  );
}
