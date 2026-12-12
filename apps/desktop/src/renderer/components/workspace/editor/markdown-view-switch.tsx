import { broadcastSettingsChanged } from "@/components/settings/solar-mode-effect";
import { useSettingsStore } from "@/stores/settings-store";
import { ButtonGroup } from "@/components/ui/button-group";
import { CodeXmlIcon, EyeIcon, PencilIcon } from "lucide-react";
import type { Ref } from "react";

const options = {
  source: {
    value: "source",
    label: "Source",
    icon: <CodeXmlIcon className="size-3.5" aria-hidden="true" />,
    hint: "Source",
  },
  live: {
    value: "live",
    label: "Live",
    icon: <PencilIcon className="size-3.5" aria-hidden="true" />,
    hint: "Live preview",
  },
  reading: {
    value: "reading",
    label: "Reading",
    icon: <EyeIcon className="size-3.5" aria-hidden="true" />,
    hint: "Reading view",
  },
} as const;

type MarkdownViewValue = keyof typeof options;

export type MarkdownView = {
  options: readonly MarkdownViewValue[];
  value: MarkdownViewValue;
  onValueChange: (value: MarkdownViewValue) => void;
};

export function useAuthorMarkdownView(): MarkdownView {
  const live = useSettingsStore((state) => state.markdownPreviewEditable);
  return {
    options: ["source", "live"],
    value: live ? "live" : "source",
    onValueChange(next) {
      useSettingsStore.getState().setMarkdownPreviewEditable(next === "live");
      broadcastSettingsChanged();
    },
  };
}

/** The search bar's segmented switch, including its compact menu form. */
export function MarkdownViewSwitch({
  view,
  ref,
}: {
  view: MarkdownView;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={ref} className="shrink-0">
      <ButtonGroup
        aria-label="Markdown view"
        className="[&>button]:w-7 [&>button]:px-0"
        selection={{
          layout: "responsive",
          compactLabel: "Markdown view",
          compactIconsOnly: true,
          value: view.value,
          onValueChange: (next) => {
            if (next !== view.value) view.onValueChange(next);
          },
          options: view.options.map((value) => options[value]),
        }}
      />
    </div>
  );
}
