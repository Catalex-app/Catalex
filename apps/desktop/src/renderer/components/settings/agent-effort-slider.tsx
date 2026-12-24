import {
  SteppedSlider,
  type SteppedSliderProps,
} from "@/components/ui/stepped-slider";
import type { ChatProvider } from "@/stores/settings-store";

export function effortShortLabel(level: string): string {
  const normalized = level.trim().toLowerCase();
  if (normalized === "default") return "Default";
  if (normalized === "off") return "Off";
  if (normalized === "minimal") return "Min";
  if (normalized === "low") return "L";
  if (normalized === "medium") return "M";
  if (normalized === "xhigh") return "XH";
  if (normalized === "high") return "H";
  if (normalized === "ultra") return "U";
  if (normalized === "max") return "Max";
  if (normalized === "persistent") return "∞";
  return level.slice(0, 2).toUpperCase();
}

type AgentEffortSliderProps<T extends string> = Pick<
  SteppedSliderProps<T>,
  | "ariaLabel"
  | "value"
  | "options"
  | "disabled"
  | "onChange"
  | "labelPlacement"
  | "className"
> & {
  provider: ChatProvider;
  onHoverLabelChange?: (label: string | null) => void;
};

export function AgentEffortSlider<T extends string>({
  provider,
  options,
  onHoverLabelChange,
  ...props
}: AgentEffortSliderProps<T>) {
  return (
    <SteppedSlider
      {...props}
      tone={provider}
      thumbMode="proportional"
      labelClassName="min-w-[60px]"
      options={options.map((option) => ({
        ...option,
        shortLabel: option.shortLabel ?? effortShortLabel(option.value),
        isOff: option.isOff ?? option.value === "off",
      }))}
      onHoverOptionChange={(option) =>
        onHoverLabelChange?.(option?.label ?? null)
      }
      renderThumb={(option) => (
        <span
          className={
            option.shortLabel === "∞"
              ? "truncate px-1 font-semibold text-[14px] leading-none"
              : "truncate px-1 font-semibold text-[11px] leading-none tracking-tight"
          }
        >
          {option.shortLabel}
        </span>
      )}
    />
  );
}
