import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PRODUCT_NAME } from "../../branding";
import { Hint } from "@/components/ui/tooltip";
import { fetchCcfddlDeadlines, resolveCcfddlCatLabel } from "@/lib/ccfddl";
import { useSettingsStore } from "@/stores/settings-store";

export const HANDWRITTEN_CAT_FONT =
  '"Caveat Brush", "Caveat", "Patrick Hand", "Comic Neue", "Chalkboard SE", "Comic Sans MS", cursive';
const HANDWRITTEN_CJK_CAT_FONT = `"Hannotate SC", "Xingkai SC", "Kaiti SC", "STKaiti", "KaiTi", "DFKai-SB", ${HANDWRITTEN_CAT_FONT}`;
const HANDWRITTEN_CJK_BOLD_SHADOW =
  "0.45px 0 currentColor, -0.45px 0 currentColor, 0 0.45px currentColor, 0 -0.45px currentColor";

export function CatCompanion() {
  const catDisplayMode = useSettingsStore((s) => s.catDisplayMode);
  const catStaticDisplay = useSettingsStore((s) => s.catStaticDisplay);
  const catCustomText = useSettingsStore((s) => s.catCustomText);
  const catSelectedCcfddlDeadline = useSettingsStore(
    (s) => s.catSelectedCcfddlDeadline,
  );
  const catCountdownPrecision = useSettingsStore(
    (s) => s.catCountdownPrecision,
  );
  const [ccfddlUnavailable, setCcfddlUnavailable] = useState(false);
  const [ccfddlNow, setCcfddlNow] = useState(() => Date.now());

  useEffect(() => {
    if (catDisplayMode !== "ccfddl") {
      setCcfddlUnavailable(false);
      return;
    }

    if (!catSelectedCcfddlDeadline) {
      setCcfddlUnavailable(false);
      return;
    }

    let cancelled = false;
    fetchCcfddlDeadlines()
      .then((entries) => {
        if (cancelled) return;
        setCcfddlUnavailable(
          !entries.some((entry) => entry.id === catSelectedCcfddlDeadline.id),
        );
      })
      .catch(() => {
        if (!cancelled) setCcfddlUnavailable(true);
      });

    return () => {
      cancelled = true;
    };
  }, [catDisplayMode, catSelectedCcfddlDeadline]);

  useEffect(() => {
    if (catDisplayMode !== "ccfddl") return;
    setCcfddlNow(Date.now());
    const timer = window.setInterval(() => setCcfddlNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [catDisplayMode]);

  const staticCatText =
    catStaticDisplay === "hakimi"
      ? "南北绿豆"
      : catStaticDisplay === "custom"
        ? catCustomText || "Bibilabu"
        : "Bibilabu";
  const wizardGreetingText =
    catDisplayMode === "ccfddl"
      ? resolveCcfddlCatLabel({
          mode: "ccfddl",
          selectedEntry: catSelectedCcfddlDeadline,
          countdownPrecision: catCountdownPrecision,
          unavailable: ccfddlUnavailable,
          now: ccfddlNow,
        })
      : resolveCcfddlCatLabel({
          mode: "static",
          staticText: staticCatText,
        });
  const wizardGreetingLines = wizardGreetingText.split("\n");
  const isCcfddlGreeting = catDisplayMode === "ccfddl" && !ccfddlUnavailable;
  const isCcfddlNoDeadlineGreeting =
    isCcfddlGreeting && !catSelectedCcfddlDeadline && !ccfddlUnavailable;
  const isStaticCjkGreeting =
    !isCcfddlGreeting && /[\u3400-\u9fff]/.test(wizardGreetingText);
  const wizardGreetingChars = Array.from(`| ${wizardGreetingText} |`);
  const wizardGreetingFontSize = isStaticCjkGreeting
    ? 13
    : !isCcfddlGreeting && wizardGreetingChars.length > 24
      ? 12
      : 16;
  const wizardGreetingFontFamily = isStaticCjkGreeting
    ? HANDWRITTEN_CJK_CAT_FONT
    : HANDWRITTEN_CAT_FONT;
  const wizardGreetingFontWeight = isStaticCjkGreeting ? 800 : 600;
  const greetingSlotRef = useRef<HTMLDivElement>(null);
  const greetingRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const slot = greetingSlotRef.current;
    const greeting = greetingRef.current;
    if (!slot || !greeting || !wizardGreetingText) return;
    const rotation = `rotate(${isCcfddlGreeting ? -8 : -10}deg)`;
    const fitGreeting = () => {
      // Measure the rotated letters, including their arc, before fitting them.
      greeting.style.transform = rotation;
      const box = slot.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const range = document.createRange();
      if (typeof range.getBoundingClientRect !== "function") return;
      range.selectNodeContents(greeting);
      const bounds = range.getBoundingClientRect();
      const label = greeting.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      // Account for the enlarged cat preview during onboarding as well.
      const zoom = box.width / slot.offsetWidth;
      // Keep the original font sizes. Only unusually wide labels need fitting;
      // the shared slot provides vertical space for the arc and rotation.
      const scale = Math.min(1, (box.width - 8 * zoom) / bounds.width);
      const centerX = label.x + label.width / 2;
      const centerY = label.y + label.height / 2;
      const x =
        (box.x +
          box.width / 2 -
          centerX -
          (bounds.x + bounds.width / 2 - centerX) * scale) /
        zoom;
      const y =
        (box.y +
          box.height / 2 -
          centerY -
          (bounds.y + bounds.height / 2 - centerY) * scale) /
        zoom;
      greeting.style.transform = `translate(${x}px, ${y}px) scale(${scale}) ${rotation}`;
    };
    fitGreeting();
    const observer = new ResizeObserver(fitGreeting);
    observer.observe(slot);
    observer.observe(greeting);
    return () => observer.disconnect();
  }, [wizardGreetingText, isCcfddlGreeting]);

  const renderGreetingArc = (
    text: string,
    {
      arcHeight,
      className,
      rotationScale = 0.42,
      withPipes = false,
    }: {
      arcHeight: number;
      className: string;
      rotationScale?: number;
      withPipes?: boolean;
    },
  ) => {
    const chars = Array.from(withPipes ? `| ${text} |` : text);
    const half = (chars.length - 1) / 2;

    return (
      <span className={className}>
        {chars.map((char, index) => {
          const x = index - half;
          const t = half === 0 ? 0 : x / half;
          const offsetY = -arcHeight * (1 - t * t);
          const slope = half === 0 ? 0 : (2 * arcHeight * x) / (half * half);
          const tangentAngle = (Math.atan(slope) * 180) / Math.PI;
          const rotation = tangentAngle * rotationScale;
          return (
            <span
              key={`${char}-${index}`}
              className="inline-block"
              style={{
                transform: `translateY(${offsetY.toFixed(2)}px) rotate(${rotation.toFixed(2)}deg)`,
                transformOrigin: "50% 85%",
              }}
            >
              {char === " " ? "\u00A0" : char}
            </span>
          );
        })}
      </span>
    );
  };

  return (
    <div data-cat-companion className="flex flex-col items-center pt-1">
      <div
        ref={greetingSlotRef}
        className="flex h-14 w-56 items-center justify-center"
      >
        <Hint content={wizardGreetingText.replace("\n", " ")}>
          <span
            ref={greetingRef}
            className="pointer-events-none relative z-10 flex shrink-0 select-none flex-col items-center whitespace-nowrap text-center text-foreground/90"
            style={{
              fontFamily: wizardGreetingFontFamily,
              fontWeight: wizardGreetingFontWeight,
              letterSpacing: "0.02em",
              transform: `rotate(${isCcfddlGreeting ? -8 : -10}deg)`,
              transformOrigin: "center",
              fontSize: `${wizardGreetingFontSize}px`,
              lineHeight: isStaticCjkGreeting ? 1.55 : 1.2,
              textShadow: isStaticCjkGreeting
                ? HANDWRITTEN_CJK_BOLD_SHADOW
                : undefined,
            }}
          >
            {isCcfddlGreeting ? (
              <>
                {renderGreetingArc(wizardGreetingLines[0] || "", {
                  arcHeight: 4,
                  className: "px-2 text-[15px] leading-[1.05]",
                })}
                {wizardGreetingLines[1]
                  ? renderGreetingArc(wizardGreetingLines[1], {
                      arcHeight: 8,
                      className: "mt-1.5 text-[11px] leading-[1.05]",
                      withPipes: !isCcfddlNoDeadlineGreeting,
                    })
                  : null}
              </>
            ) : (
              renderGreetingArc(wizardGreetingText, {
                arcHeight: 6,
                className: "",
                withPipes: true,
              })
            )}
          </span>
        </Hint>
      </div>
      <img
        src="/cat-leaf.svg"
        alt={`${PRODUCT_NAME} cat leaf`}
        className="relative z-0 -mt-3 h-16 w-auto shrink-0 select-none transition-[filter] duration-200 dark:invert"
        draggable={false}
      />
    </div>
  );
}
