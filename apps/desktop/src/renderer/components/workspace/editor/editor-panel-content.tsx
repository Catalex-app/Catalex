import type { ReactNode, Ref } from "react";
import { editorMinimapHostClass } from "./editor-appearance";

export function EditorPanelContent({
  beforeHeader,
  header,
  beforeReview,
  review,
  afterReview,
  bodyRef,
  drawerHost,
  preview,
  children,
}: {
  beforeHeader?: ReactNode;
  header: ReactNode;
  beforeReview?: ReactNode;
  review?: ReactNode;
  afterReview?: ReactNode;
  bodyRef?: Ref<HTMLDivElement>;
  drawerHost?: boolean;
  preview?: ReactNode;
  children: ReactNode;
}) {
  const content = (
    <>
      {beforeHeader}
      {header}
      {beforeReview}
      {review}
      {afterReview}
      <div
        ref={bodyRef}
        data-drawer-host={drawerHost ? "true" : undefined}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {children}
      </div>
    </>
  );
  return preview === undefined ? (
    content
  ) : (
    <>
      <div
        className={preview ? "invisible contents" : "contents"}
        inert={!!preview}
      >
        {content}
      </div>
      {preview && <div className="absolute inset-0">{preview}</div>}
    </>
  );
}

export function EditorTextHost({
  hostRef,
  hidden,
  minimap,
}: {
  hostRef: Ref<HTMLDivElement>;
  hidden?: boolean;
  minimap?: ReactNode;
}) {
  return (
    <>
      <div
        ref={hostRef}
        className={
          hidden
            ? "hidden"
            : minimap
              ? editorMinimapHostClass
              : "absolute inset-0"
        }
      />
      {minimap}
    </>
  );
}
