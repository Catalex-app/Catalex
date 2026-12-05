import { type ReactNode } from "react";
import {
  MinusIcon,
  MoveHorizontalIcon,
  MoveVerticalIcon,
  PlusIcon,
  RotateCcwIcon,
} from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DocumentZoomControl } from "../document-zoom-control";
import { FilePanelHeader } from "./file-panel-header";
import {
  type ImageFitMode,
  MIN_IMAGE_SCALE,
  MAX_IMAGE_SCALE,
} from "./use-image-zoom";

export function ImagePanelHeader({
  scale,
  onScaleChange,
  fileSize,
  fitMode = null,
  onFitModeChange,
  actions,
  toolbarContent,
}: {
  actions?: ReactNode;
  toolbarContent?: ReactNode;
  scale: number;
  onScaleChange?: (scale: number) => void;
  fileSize?: number;
  fitMode?: ImageFitMode;
  onFitModeChange?: (mode: ImageFitMode) => void;
}) {
  const zoomIn = () => onScaleChange?.(Math.min(MAX_IMAGE_SCALE, scale + 0.25));
  const zoomOut = () =>
    onScaleChange?.(Math.max(MIN_IMAGE_SCALE, scale - 0.25));
  const fits = [
    ["fit-height", "Fit height", MoveVerticalIcon],
    ["fit-width", "Fit width", MoveHorizontalIcon],
  ] as const;
  const controls = [
    ...fits
      .filter(() => !!onFitModeChange)
      .map(([id, label, Icon]) => ({
        id,
        probeClassName: "w-7",
        menu: (
          <DropdownMenuItem onSelect={() => onFitModeChange?.(id)}>
            <Icon className="size-3.5" />
            {label}
          </DropdownMenuItem>
        ),
      })),
    {
      id: "zoom",
      probeClassName: "w-[98px]",
      menu: (
        <>
          <DropdownMenuItem
            disabled={!onScaleChange || scale >= MAX_IMAGE_SCALE}
            onSelect={zoomIn}
          >
            <PlusIcon className="size-3.5" />
            Zoom in
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!onScaleChange || scale <= MIN_IMAGE_SCALE}
            onSelect={zoomOut}
          >
            <MinusIcon className="size-3.5" />
            Zoom out
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!onScaleChange}
            onSelect={() => onScaleChange?.(1)}
          >
            <RotateCcwIcon className="size-3.5" />
            Reset zoom
            <span className="ml-auto text-muted-foreground text-xs tabular-nums">
              {Math.round(scale * 100)}%
            </span>
          </DropdownMenuItem>
        </>
      ),
    },
  ];
  return (
    <FilePanelHeader
      label="Image controls"
      fileSize={fileSize}
      fileType="image"
      toolbarContent={toolbarContent}
      controls={controls}
      renderControls={(hidden) =>
        hidden < controls.length && (
          <DocumentZoomControl
            label="Image zoom"
            scale={scale}
            minScale={MIN_IMAGE_SCALE}
            maxScale={MAX_IMAGE_SCALE}
            fitMode={fitMode}
            onFitModeChange={onFitModeChange}
            hideFitHeight={hidden >= 1}
            hideFitWidth={hidden >= 2}
            onChange={onScaleChange}
            zoomIn={zoomIn}
            zoomOut={zoomOut}
          />
        )
      }
    >
      {actions}
    </FilePanelHeader>
  );
}
