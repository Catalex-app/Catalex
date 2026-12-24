import { type ReactNode, useId, useState } from "react";
import { cn } from "@/lib/utils";
import "./stepped-slider.css";

type Option<T> = {
  value: T;
  label: string;
  shortLabel?: string;
  isOff?: boolean;
};

export type SteppedSliderProps<T extends string | number> = {
  ariaLabel: string;
  options: readonly Option<T>[];
  value: T | null | undefined;
  onChange: (value: T) => void;
  disabled?: boolean;
  tone: "parchment" | "claude" | "codex" | "antigravity" | "pi";
  thumbMode: "square" | "proportional";
  renderThumb: (option: Option<T>, index: number) => ReactNode;
  labelPlacement?: "left" | "none";
  labelClassName?: string;
  className?: string;
  onHoverOptionChange?: (option: Option<T> | null) => void;
  solarAttributes?: boolean;
};

const thumbBase =
  "pointer-events-none absolute top-1/2 flex h-[24px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[6px] border dark:border-white/12";
const activeThumb = cn(
  thumbBase,
  "border-border/75 bg-background shadow-xs dark:bg-[#2c2c30]",
);

export function SteppedSlider<T extends string | number>({
  ariaLabel,
  options,
  value,
  onChange,
  disabled = false,
  tone,
  thumbMode,
  renderThumb,
  labelPlacement = "left",
  labelClassName,
  className,
  onHoverOptionChange,
  solarAttributes,
}: SteppedSliderProps<T>) {
  const name = useId();
  const [hovered, setHovered] = useState<T | null>(null);
  const [settle, setSettle] = useState<{ from: T | null; to: T } | null>(null);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const hoveredIndex = disabled
    ? -1
    : options.findIndex((option) => option.value === hovered);
  const displayIndex = hoveredIndex < 0 ? selectedIndex : hoveredIndex;
  const instant = settle !== null && settle.to === value;
  const exitIndex = instant
    ? options.findIndex((option) => option.value === settle.from)
    : -1;
  const solar = solarAttributes ? "" : undefined;

  const count = options.length;
  const square = thumbMode === "square";
  const thumbWidth =
    count <= 1 ? "100%" : square ? "24px" : `calc(100% / ${count})`;
  const stopPos = (index: number) => {
    if (count <= 1) return "50%";
    return square
      ? `calc(12px + (100% - 24px) * ${index} / ${count - 1})`
      : `${((index + 0.5) / count) * 100}%`;
  };
  const thumbStyle = (index: number) => ({
    left: stopPos(index),
    width: thumbWidth,
  });
  // Both layouts are symmetric, so the right inset mirrors the displayed stop.
  const rightInset = stopPos(count - 1 - Math.max(0, displayIndex));

  function preview(option: Option<T> | null) {
    if (disabled) return;
    setHovered(option?.value ?? null);
    onHoverOptionChange?.(option);
  }

  function select(option: Option<T>, index: number) {
    setSettle(
      hoveredIndex === index && index !== selectedIndex
        ? { from: options[selectedIndex]?.value ?? null, to: option.value }
        : null,
    );
    onChange(option.value);
  }

  const track = (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      data-slider-tone={tone}
      data-solar-picker={solar}
      onMouseLeave={() => preview(null)}
      onKeyDown={() => {
        if (hovered !== null) preview(null);
      }}
      className={cn(
        "stepped-slider relative h-8 w-[184px] select-none rounded-lg border border-border/70 bg-muted/55 p-[3px] transition-[border-color] dark:bg-[#161618]",
        disabled && "pointer-events-none opacity-50",
        className,
      )}
    >
      <div className="relative h-full w-full">
        <span
          aria-hidden="true"
          data-slider-fill=""
          data-solar-fill={solar}
          data-solar-level={
            solarAttributes ? options[displayIndex]?.value : undefined
          }
          className="pointer-events-none absolute inset-0 rounded-[6px]"
          style={{
            clipPath: `inset(0 ${rightInset} 0 0 round 6px)`,
            opacity: displayIndex > 0 ? 1 : 0,
          }}
        />
        {options.map((option, index) => (
          <span
            key={option.value}
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute top-1/2 z-10 size-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full",
              tone === "parchment"
                ? "bg-foreground/20 dark:bg-white/22"
                : "bg-foreground/28 dark:bg-white/35",
            )}
            style={{ left: stopPos(index) }}
          />
        ))}
        {exitIndex >= 0 && (
          <span
            key={exitIndex}
            aria-hidden="true"
            data-slider-thumb-exit=""
            data-slider-off={options[exitIndex]?.isOff ? "" : undefined}
            data-solar-thumb-exit={solarAttributes ? exitIndex : undefined}
            className={cn(activeThumb, "z-[14]")}
            style={thumbStyle(exitIndex)}
            onAnimationEnd={() => setSettle(null)}
          >
            {renderThumb(options[exitIndex], exitIndex)}
          </span>
        )}
        {hoveredIndex >= 0 && hoveredIndex !== selectedIndex && (
          <span
            aria-hidden="true"
            data-slider-hover-preview=""
            data-slider-off={options[hoveredIndex]?.isOff ? "" : undefined}
            data-solar-hover-preview={
              solarAttributes ? hoveredIndex : undefined
            }
            className={cn(
              thumbBase,
              "z-[15] border-border/55 bg-[#f7f7f8] transition-[left,opacity] duration-150 ease-out motion-reduce:transition-none dark:border-white/10 dark:bg-[#222225]",
            )}
            style={thumbStyle(hoveredIndex)}
          >
            <span className="flex min-w-0 opacity-55">
              {renderThumb(options[hoveredIndex], hoveredIndex)}
            </span>
          </span>
        )}
        {selectedIndex >= 0 && (
          <span
            aria-hidden="true"
            data-slider-thumb=""
            data-slider-off={options[selectedIndex]?.isOff ? "" : undefined}
            data-slider-instant={instant ? "" : undefined}
            data-solar-thumb={solar}
            data-solar-level={solarAttributes ? value : undefined}
            data-solar-instant={instant ? solar : undefined}
            className={cn(activeThumb, "z-20")}
            style={thumbStyle(selectedIndex)}
            onAnimationEnd={() => {
              if (exitIndex < 0) setSettle(null);
            }}
          >
            {renderThumb(options[selectedIndex], selectedIndex)}
          </span>
        )}
        <div className="relative z-30 grid h-full w-full auto-cols-fr grid-flow-col">
          {options.map((option, index) => (
            <label
              key={option.value}
              title={option.label}
              onMouseEnter={() => preview(option)}
              className="relative cursor-pointer"
            >
              <input
                className="absolute inset-0 size-full cursor-pointer opacity-0"
                type="radio"
                name={name}
                value={option.value}
                aria-label={option.label}
                checked={selectedIndex === index}
                disabled={disabled}
                onChange={() => select(option, index)}
              />
            </label>
          ))}
        </div>
      </div>
    </div>
  );

  if (labelPlacement === "none") return track;
  return (
    <div className="inline-flex items-center gap-2.5">
      <span
        data-stepped-label=""
        data-solar-label={solar}
        className={cn(
          "inline-block text-right text-muted-foreground text-xs tabular-nums",
          labelClassName,
        )}
      >
        {options[displayIndex]?.label ?? ""}
      </span>
      {track}
    </div>
  );
}
