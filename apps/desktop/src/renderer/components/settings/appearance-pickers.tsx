import { highlightingFor } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { type Tag, tags } from "@lezer/highlight";
import { useTheme } from "next-themes";
import { StyleModule } from "style-mod";
import {
  createEditorColorSchemeExtensions,
  type EditorResolvedTheme,
} from "@/components/workspace/editor/editor-appearance";
import { MonitorIcon, MoonIcon, SunIcon, type LucideIcon } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type {
  EditorColorScheme,
  SolarModeLevel,
} from "@/stores/settings-store";
import {
  EDITOR_COLOR_SCHEME_OPTIONS,
  SettingsDropdown,
  SOLAR_MODE_LABELS,
  SOLAR_MODE_OPTIONS,
} from "./settings-dropdown";
import "./appearance-pickers.css";

export type ThemeOption = "system" | "light" | "dark";

export const THEME_OPTIONS: Array<{
  value: ThemeOption;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
];

// Inline vector artwork from apps/desktop/public/cat-leaf.svg, cropped tightly around the cat + leaf.
function CatalexCat({ className }: { className?: string }) {
  return (
    <svg
      viewBox="108 176 624 344"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M219.5 452C219.5 452 208 467.5 201.5 471.5C195 475.5 192.416 478.386 184 477C165.672 473.983 177.5 443.124 170.5 431C163.5 418.876 152.65 412.653 149 395.5C144.314 373.476 152 351.5 170.5 339C189 326.5 215 337.5 219.5 331C224 324.5 202.756 309.397 208 296C214.416 279.61 237 283 245.5 285C254 287 267.5 296 284 296C300.5 296 321.5 280 343 276C364.5 272 388.5 276 394.5 272C400.5 268 407 248 420.5 245C434 242 455.5 252 469 264C482.5 276 485 296 498.5 296C512 296 530.89 298.003 537.5 312.5C545.142 329.261 512 349.5 512 349.5"
        stroke="currentColor"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M504 491.5C504 491.5 538.604 407.673 575.5 367.5C588.117 353.762 592.5 348 607 340C621.5 332 627.553 318.771 622.5 303"
        stroke="currentColor"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M519 294.5C519 294.5 536 284 543 271.5C550 259 560.541 236.159 574.5 241"
        stroke="currentColor"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M380 365C380 365 396.662 368.212 406.5 365C413.744 362.635 422.287 356.074 426.639 352.463C428.417 350.987 430.857 350.55 433.032 351.329C438.847 353.41 450.444 357.093 457 356C466 354.5 473 342.5 473 342.5"
        stroke="currentColor"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M454.5 364C454.5 364 411.5 424.5 400 419C388.5 413.5 395 372.5 395 372.5"
        stroke="currentColor"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M128.5 504C128.5 504 119.965 471.422 125.5 453C130.591 436.057 152.5 414.5 152.5 414.5"
        stroke="currentColor"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="357.5" cy="327.5" r="14.5" fill="currentColor" />
      <circle cx="441.5" cy="314.5" r="14.5" fill="currentColor" />
      <path
        d="M579.757 221.389C566.857 240.998 575.5 249 584.5 268.5C598.244 255.415 606.89 243.981 622 232.5C637.289 220.884 660 209 660 209L675.528 204.326C679.379 203.167 683.257 206.05 683.257 210.072V218.174C683.257 220.182 682.253 222.057 680.58 223.17L646.257 246L616.138 269.137C612.498 271.933 613.286 277.452 617.699 278.711C628.877 281.898 646.933 284.956 656.5 275.389C670.991 260.898 681.962 242.387 690.242 228.415L690.257 228.389C698.995 213.646 711.976 200.253 718.19 194.238C719.478 192.991 718.671 190.758 716.879 190.691C704.715 190.241 672.153 189.295 646.257 190.889C613.757 192.889 592.747 201.644 579.757 221.389Z"
        fill="currentColor"
      />
      <path
        d="M584.5 268.5C575.5 249 566.857 240.998 579.757 221.389C592.747 201.644 613.757 192.889 646.257 190.889C672.153 189.295 704.715 190.241 716.879 190.691C718.671 190.758 719.478 192.991 718.19 194.238C711.976 200.253 698.995 213.646 690.257 228.389C681.975 242.363 671 260.889 656.5 275.389C646.933 284.956 628.877 281.898 617.699 278.711C613.286 277.452 612.498 271.933 616.138 269.137L646.257 246L680.58 223.17C682.253 222.057 683.257 220.182 683.257 218.174V210.072C683.257 206.05 679.379 203.167 675.528 204.326L660 209C660 209 637.289 220.884 622 232.5C606.89 243.981 598.244 255.415 584.5 268.5ZM584.5 268.5C569.786 285.314 565.5 294.5 565.5 294.5"
        stroke="currentColor"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const TRAFFIC_DOTS = ["#ff5f57", "#febc2e", "#28c840"] as const;

function TrafficLights({ className }: { className?: string }) {
  return (
    <span
      data-traffic-lights=""
      aria-hidden="true"
      className={cn("inline-flex items-center gap-[2.5px]", className)}
    >
      {TRAFFIC_DOTS.map((color) => (
        <span
          key={color}
          className="size-[3.5px] rounded-full opacity-80"
          style={{ backgroundColor: color }}
        />
      ))}
    </span>
  );
}

// One shared mini-window primitive across System (x2), Light (x1), and Dark (x1).
function MiniWindowCard({
  theme,
  className,
}: {
  theme: "light" | "dark";
  className?: string;
}) {
  const dark = theme === "dark";
  return (
    <span
      data-mini-window={theme}
      className={cn(
        "relative flex h-[44px] w-[74px] items-center justify-center rounded-[7px] border pt-[4px]",
        dark
          ? "border-white/15 bg-[#111113] text-[#f4f4f5] shadow-sm"
          : "border-black/10 bg-white text-[#18181b] shadow-xs",
        className,
      )}
    >
      <TrafficLights className="absolute top-[5px] left-[6px]" />
      <CatalexCat className="h-[24px] w-auto" />
    </span>
  );
}

function AppearanceCatCard({ mode }: { mode: ThemeOption }) {
  if (mode === "system") {
    return (
      <span className="relative block h-[66px] w-full bg-[#f4f4f5] dark:bg-[#1c1c1f]">
        <MiniWindowCard
          theme="light"
          className="absolute top-[6px] left-[6px] -rotate-[2.5deg]"
        />
        <MiniWindowCard
          theme="dark"
          className="absolute right-[6px] bottom-[6px] rotate-[2.5deg]"
        />
      </span>
    );
  }

  return (
    <span className="flex h-[66px] w-full items-center justify-center bg-[#f4f4f5] dark:bg-[#1c1c1f]">
      <MiniWindowCard theme={mode} />
    </span>
  );
}

export function AppearancePicker({
  value,
  onChange,
}: {
  value: ThemeOption;
  onChange: (mode: ThemeOption) => void;
}) {
  const name = useId();
  return (
    <div className="w-full min-w-0">
      <div
        role="radiogroup"
        aria-label="Appearance"
        className="grid grid-cols-3 gap-2"
        data-appearance-picker="framed"
      >
        {THEME_OPTIONS.map(({ value: mode, label, icon: Icon }) => (
          <label
            key={mode}
            className="picker-option relative flex min-w-0 cursor-pointer flex-col items-center gap-1.5 text-xs"
          >
            <input
              className="peer sr-only"
              type="radio"
              name={name}
              value={mode}
              checked={value === mode}
              onChange={() => onChange(mode)}
            />
            <span
              aria-hidden="true"
              className="picker-frame w-full rounded-[14px] border-2 border-transparent p-[2px] transition-colors"
            >
              <span className="picker-art relative isolate block w-full overflow-hidden rounded-[10px] bg-background">
                <AppearanceCatCard mode={mode} />
              </span>
            </span>
            <span className="px-1 text-muted-foreground peer-checked:font-medium peer-checked:text-foreground">
              <span className="inline-flex items-center gap-1">
                <Icon
                  className="size-3 shrink-0"
                  strokeWidth={1.85}
                  aria-hidden="true"
                />
                <span>{label}</span>
              </span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

const RAY_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const;
const RAY_START_Y = 6.5; // r = 5.5 from center (12, 12)
const RAY_END_Y = 3.1; // r = 8.9 from center — compact, never touches 24x24 edges
const RAY_LENGTH = RAY_START_Y - RAY_END_Y; // 3.4 SVG units

const solarThumbConfig: Record<
  SolarModeLevel,
  {
    rayProgress: number;
    rayOpacity: number;
    rotation: number;
    fillOpacity: number;
  }
> = {
  0: { rayProgress: 0, rayOpacity: 0, rotation: 0, fillOpacity: 0 },
  1: { rayProgress: 0.3, rayOpacity: 0.72, rotation: 6, fillOpacity: 0.06 },
  2: { rayProgress: 0.55, rayOpacity: 0.85, rotation: 12, fillOpacity: 0.15 },
  3: { rayProgress: 0.78, rayOpacity: 0.94, rotation: 18, fillOpacity: 0.32 },
  4: { rayProgress: 1, rayOpacity: 1, rotation: 24, fillOpacity: 0.5 },
};

function SolarThumbSun({ level }: { level: SolarModeLevel }) {
  const cfg = solarThumbConfig[level];
  const dashOffset = Number((RAY_LENGTH * (1 - cfg.rayProgress)).toFixed(2));
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className="solar-sun-svg size-[16px] text-foreground/75"
      aria-hidden="true"
    >
      <g
        data-solar-rays=""
        data-ray-progress={String(cfg.rayProgress)}
        className="solar-sun-rays"
        style={{ transform: `rotate(${cfg.rotation}deg)` }}
      >
        {RAY_ANGLES.map((deg) => (
          <g
            key={deg}
            style={{
              transform: `rotate(${deg}deg)`,
              transformOrigin: "12px 12px",
            }}
          >
            <line
              x1="12"
              y1={RAY_START_Y}
              x2="12"
              y2={RAY_END_Y}
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeDasharray={RAY_LENGTH}
              strokeDashoffset={dashOffset}
              className="solar-sun-ray"
              style={{ opacity: cfg.rayOpacity }}
            />
          </g>
        ))}
      </g>
      <circle
        cx="12"
        cy="12"
        r="3.1"
        fill="currentColor"
        fillOpacity={cfg.fillOpacity}
        stroke="currentColor"
        strokeWidth="1.65"
        className="solar-sun-core"
      />
    </svg>
  );
}

export function SolarizeSlider({
  value,
  onChange,
  className,
  showLabel = true,
}: {
  className?: string;
  showLabel?: boolean;
  value: SolarModeLevel;
  onChange: (level: SolarModeLevel) => void;
}) {
  const name = useId();
  const [hoveredLevel, setHoveredLevel] = useState<SolarModeLevel | null>(null);
  const [settledLevel, setSettledLevel] = useState<SolarModeLevel | null>(null);
  const [exitingThumb, setExitingThumb] = useState<{
    level: SolarModeLevel;
    key: number;
  } | null>(null);
  const exitKeyRef = useRef(0);
  const displayLevel = hoveredLevel ?? value;
  const instantSettle = settledLevel === value;
  const stopPos = (index: number) =>
    `calc(12px + (100% - 24px) * ${index} / 4)`;
  const revealClipPath = `inset(0 calc((100% - 24px) * ${(4 - displayLevel) / 4} + 12px) 0 0 round 6px)`;

  const handleSelect = (level: SolarModeLevel) => {
    if (hoveredLevel === level && level !== value) {
      exitKeyRef.current += 1;
      setExitingThumb({ level: value, key: exitKeyRef.current });
      setSettledLevel(level);
    } else {
      setExitingThumb(null);
      setSettledLevel(null);
    }
    onChange(level);
  };

  return (
    <div className="inline-flex items-center gap-2.5">
      {showLabel && (
        <span
          data-solar-label=""
          className="inline-block min-w-[30px] text-right text-muted-foreground text-xs tabular-nums"
        >
          {SOLAR_MODE_LABELS[displayLevel]}
        </span>
      )}
      <div
        role="radiogroup"
        aria-label="Solarize"
        onMouseLeave={() => {
          setHoveredLevel(null);
          setSettledLevel(null);
        }}
        data-solar-picker=""
        className={cn(
          "solar-slider relative h-8 w-[184px] select-none rounded-lg border border-border/70 bg-muted/55 p-[3px] transition-[border-color] dark:bg-[#161618]",
          className,
        )}
      >
        <div className="relative h-full w-full">
          <span
            aria-hidden="true"
            data-solar-fill=""
            data-solar-level={displayLevel}
            className="solar-capsule-fill pointer-events-none absolute inset-0 rounded-[6px]"
            style={{
              clipPath: revealClipPath,
              opacity: displayLevel === 0 ? 0 : 1,
            }}
          />

          {SOLAR_MODE_OPTIONS.map(({ value: level }) => (
            <span
              key={level}
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 z-10 size-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground/20 dark:bg-white/22"
              style={{ left: stopPos(level) }}
            />
          ))}

          {exitingThumb && (
            <span
              key={exitingThumb.key}
              aria-hidden="true"
              data-solar-thumb-exit={exitingThumb.level}
              onAnimationEnd={() =>
                setExitingThumb((current) =>
                  current?.key === exitingThumb.key ? null : current,
                )
              }
              className="solar-slider-thumb-exit pointer-events-none absolute top-1/2 z-[14] flex size-[24px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[6px] border border-border/75 bg-background shadow-xs dark:border-white/12 dark:bg-[#2c2c30]"
              style={{ left: stopPos(exitingThumb.level) }}
            >
              <SolarThumbSun level={exitingThumb.level} />
            </span>
          )}

          {hoveredLevel !== null && hoveredLevel !== value && (
            <span
              aria-hidden="true"
              data-solar-hover-preview={hoveredLevel}
              className="pointer-events-none absolute top-1/2 z-[15] flex size-[24px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[6px] border border-border/70 bg-background/90 transition-[left,opacity] duration-150 ease-out motion-reduce:transition-none dark:border-white/12 dark:bg-[#232327]"
              style={{ left: stopPos(hoveredLevel) }}
            >
              <span className="opacity-55">
                <SolarThumbSun level={hoveredLevel} />
              </span>
            </span>
          )}

          <span
            aria-hidden="true"
            data-solar-thumb=""
            data-solar-level={value}
            data-solar-instant={instantSettle ? "" : undefined}
            className="solar-slider-thumb pointer-events-none absolute top-1/2 z-20 flex size-[24px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[6px] border border-border/75 bg-background shadow-xs dark:border-white/12 dark:bg-[#2c2c30]"
            style={{ left: stopPos(value) }}
          >
            <SolarThumbSun level={value} />
          </span>

          <div className="relative z-30 grid h-full w-full grid-cols-5">
            {SOLAR_MODE_OPTIONS.map(({ value: level, label }) => (
              <label
                key={level}
                title={label}
                onMouseEnter={() => setHoveredLevel(level)}
                className="flex h-full cursor-pointer items-center justify-center"
              >
                <input
                  className="sr-only"
                  type="radio"
                  name={name}
                  value={level}
                  aria-label={label}
                  checked={value === level}
                  onChange={() => handleSelect(level)}
                />
              </label>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const SCHEME_SWATCH_TOKENS = ["keyword", "macro", "string"] as const;

// Use the editor's cached highlighters for the preview and swatches. This
// keeps the private EDITOR_COLOR_SCHEME_PALETTES in one place.
function buildSchemePreview(
  scheme: EditorColorScheme,
  theme: EditorResolvedTheme,
) {
  const state = EditorState.create({
    extensions: createEditorColorSchemeExtensions(scheme, theme),
  });
  const token = (tag: Tag) => highlightingFor(state, [tag]) ?? "";
  // The default dark specimen uses One Dark's ivory, blue and orange
  // accents for variables, macros and numbers respectively.
  const defaultDark = scheme === "default" && theme === "dark";
  return {
    styles: state.facet(EditorView.styleModule),
    keyword: token(tags.keyword),
    variable: defaultDark
      ? token(tags.definition(tags.name))
      : token(tags.variableName),
    macro: defaultDark
      ? token(tags.function(tags.variableName))
      : token(tags.macroName),
    string: token(tags.string),
    number: defaultDark ? token(tags.atom) : token(tags.number),
    comment: token(tags.comment),
  };
}

type SchemePreview = ReturnType<typeof buildSchemePreview>;
const schemePreviewCache = new Map<string, SchemePreview>();

function getSchemePreview(
  scheme: EditorColorScheme,
  theme: EditorResolvedTheme,
): SchemePreview {
  const key = `${scheme}:${theme}`;
  const cached = schemePreviewCache.get(key);
  if (cached) return cached;
  const built = buildSchemePreview(scheme, theme);
  schemePreviewCache.set(key, built);
  return built;
}

export function EditorColorSchemeSwatch({
  scheme,
  className,
}: {
  scheme: EditorColorScheme;
  className?: string;
}) {
  const { resolvedTheme } = useTheme();
  const theme: EditorResolvedTheme =
    resolvedTheme === "dark" ? "dark" : "light";
  const preview = getSchemePreview(scheme, theme);
  useLayoutEffect(() => {
    StyleModule.mount(document, preview.styles);
  }, [preview]);

  return (
    <span
      aria-hidden="true"
      data-scheme-swatch={scheme}
      className={cn("inline-flex shrink-0 items-center gap-[1.5px]", className)}
    >
      {SCHEME_SWATCH_TOKENS.map((token) => (
        <span
          key={token}
          className={cn(
            "h-[10px] w-[2.5px] rounded-[1px] bg-current",
            preview[token],
          )}
        />
      ))}
    </span>
  );
}

export function EditorColorSchemeDropdown({
  value,
  onChange,
  ariaLabel = "Editor color scheme",
}: {
  value: EditorColorScheme;
  onChange: (scheme: EditorColorScheme) => void;
  ariaLabel?: string;
}) {
  return (
    <SettingsDropdown
      ariaLabel={ariaLabel}
      value={value}
      options={EDITOR_COLOR_SCHEME_OPTIONS}
      renderIcon={(scheme) => <EditorColorSchemeSwatch scheme={scheme} />}
      onChange={onChange}
    />
  );
}

export function EditorColorSchemePicker({
  value,
  onChange,
}: {
  value: EditorColorScheme;
  onChange: (scheme: EditorColorScheme) => void;
}) {
  const name = useId();
  const { resolvedTheme } = useTheme();
  const theme: EditorResolvedTheme =
    resolvedTheme === "dark" ? "dark" : "light";
  const schemes = useMemo(
    () =>
      EDITOR_COLOR_SCHEME_OPTIONS.map(({ value, label }) => ({
        scheme: value,
        label,
        palette: getSchemePreview(value, theme),
      })),
    [theme],
  );
  useLayoutEffect(() => {
    StyleModule.mount(
      document,
      Array.from(new Set(schemes.flatMap(({ palette }) => palette.styles))),
    );
  }, [schemes]);
  const { palette } =
    schemes.find(({ scheme }) => value === scheme) ?? schemes[0];

  return (
    <div className="scheme-picker w-full min-w-0">
      <div
        role="radiogroup"
        aria-label="Editor color scheme"
        className="scheme-pill-grid mb-2 grid grid-cols-5 gap-1.5"
      >
        {schemes.map(({ scheme, label }) => (
          <label
            key={scheme}
            className="scheme-pill-option relative flex min-w-0 cursor-pointer"
          >
            <input
              className="peer sr-only"
              type="radio"
              name={name}
              value={scheme}
              checked={value === scheme}
              onChange={() => onChange(scheme)}
            />
            <span className="scheme-pill flex h-7 w-full min-w-0 items-center justify-center gap-1.5 rounded-lg border border-border/65 bg-background/75 px-1.5 text-muted-foreground text-xs transition-[color,background-color] hover:border-foreground/25 hover:text-foreground peer-checked:border-foreground/80 peer-checked:bg-background peer-checked:font-medium peer-checked:text-foreground peer-checked:shadow-xs dark:bg-white/[0.03] dark:peer-checked:border-foreground/75 dark:peer-checked:bg-white/[0.09]">
              <EditorColorSchemeSwatch scheme={scheme} />
              <span className="truncate">{label}</span>
            </span>
          </label>
        ))}
      </div>

      <div
        data-latex-preview={value}
        className="rounded-xl border border-border/70 bg-white px-3 py-2.5 font-mono text-[12px] leading-[1.6] dark:bg-[#111113]"
      >
        <div className="flex items-baseline gap-2.5">
          <span
            aria-hidden="true"
            className="w-3 shrink-0 select-none text-right text-[10px] text-muted-foreground/45"
          >
            1
          </span>
          <span className="truncate whitespace-pre">
            <span className={palette.keyword}>\section</span>
            <span className={palette.variable}>{"{"}</span>
            <span className={palette.string}>Introduction</span>
            <span className={palette.variable}>{"}"}</span>
          </span>
        </div>
        <div className="flex items-baseline gap-2.5">
          <span
            aria-hidden="true"
            className="w-3 shrink-0 select-none text-right text-[10px] text-muted-foreground/45"
          >
            2
          </span>
          <span className="truncate whitespace-pre">
            <span className={palette.macro}>\alpha</span>
            <span className={palette.variable}>{" = "}</span>
            <span className={palette.macro}>\sum</span>
            <span className={palette.variable}>{" x_i + "}</span>
            <span className={palette.number}>1</span>
            <span className={palette.comment}>{"  % norm"}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
