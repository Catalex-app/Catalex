import { ButtonGroup } from "@/components/ui/button-group";
import { CodeIcon, EyeIcon } from "lucide-react";
import type { Ref } from "react";

export type MarkdownView = { preview: boolean; toggle: () => void };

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
          value: view.preview ? "preview" : "source",
          onValueChange: (next) => {
            if ((next === "preview") !== view.preview) view.toggle();
          },
          options: [
            {
              value: "source",
              label: "Source",
              icon: <CodeIcon className="size-3.5" aria-hidden="true" />,
              hint: "Source",
            },
            {
              value: "preview",
              label: "Preview",
              icon: <EyeIcon className="size-3.5" aria-hidden="true" />,
              hint: "Preview",
            },
          ],
        }}
      />
    </div>
  );
}
