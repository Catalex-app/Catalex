import {
  useMemo,
  type ComponentProps,
  type ComponentPropsWithRef,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import {
  CodeXmlIcon,
  FileCodeIcon,
  FileIcon,
  ImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  MessagesSquareIcon,
  SplitSquareHorizontalIcon,
} from "lucide-react";
import type { FileListEntry } from "@/lib/file-selectors";
import { isMarkdownFile } from "@/lib/markdown";
import { Hint } from "@/components/ui/tooltip";
import { PdfFileIcon } from "@/components/ui/pdf-file-icon";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WORKSPACE_FILE_SWITCHER_CLASS_NAME } from "./editor/editor-toolbar";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { WorkspacePanel } from "./workspace-panel";
import { cn } from "@/lib/utils";
import { useDocumentStore } from "@/stores/document-store";
import { useProjectStore } from "@/stores/project-store";
import { projectKey } from "../../../project-role";
import type { ChatProvider } from "@/stores/agent-chat-store";

export function WorkspaceTitlebar({
  className,
  workspaceChat,
  dragRegion = workspaceChat,
  ...props
}: ComponentPropsWithRef<"div"> & {
  workspaceChat: boolean;
  dragRegion?: boolean;
}) {
  return (
    <div
      {...props}
      data-workspace-titlebar=""
      data-window-drag-region={dragRegion ? "" : undefined}
      className={cn(
        "relative flex h-10 shrink-0 items-center gap-2 overflow-hidden",
        className,
      )}
    />
  );
}

export function WorkspaceHeaderColumns({
  document,
  chat,
  chatSide,
  chatWidth,
  documentWidth,
  chatInset,
}: {
  document: ReactNode;
  chat?: ReactNode;
  chatSide: "left" | "right";
  chatWidth?: number;
  documentWidth?: number;
  chatInset?: number;
}) {
  const chatVisible = chatWidth !== undefined;
  const chatColumn = (
    <div
      className="flex h-full min-w-0 items-center overflow-hidden"
      inert={!chatVisible}
      style={{ paddingLeft: chatInset }}
    >
      {chat}
    </div>
  );
  const chatTrack = chatVisible ? `${chatWidth}fr` : "0fr";
  const documentTrack = chatVisible
    ? `${documentWidth ?? 100 - chatWidth}fr`
    : "1fr";
  return (
    <div
      data-workspace-header="true"
      className="grid h-full min-w-0 flex-1 items-center overflow-hidden"
      style={{
        gridTemplateColumns:
          chatSide === "left"
            ? `${chatTrack} ${documentTrack}`
            : `${documentTrack} ${chatTrack}`,
        columnGap: chatVisible ? 8 : 0,
      }}
    >
      {chatSide === "left" && chatColumn}
      {document}
      {chatSide === "right" && chatColumn}
    </div>
  );
}

export function WorkspaceChatTitle({
  title,
  provider,
}: {
  title: string;
  provider?: ChatProvider | null;
}) {
  return (
    <span
      data-workspace-chat-title=""
      className="flex min-w-0 items-center gap-2 px-2 font-medium text-sm"
      title={title}
    >
      <MessagesSquareIcon
        aria-hidden="true"
        className={cn(
          "size-3.5 shrink-0",
          provider === "codex"
            ? "text-blue-500"
            : provider === "claude"
              ? "text-amber-500"
              : provider === "pi"
                ? "text-emerald-500"
                : "text-muted-foreground",
        )}
      />
      <span className="truncate">
        {title.charAt(0).toUpperCase() + title.slice(1)}
      </span>
    </span>
  );
}

export function WorkspacePanelGroup({
  animating,
  ...props
}: Omit<React.ComponentPropsWithRef<typeof PanelGroup>, "direction"> & {
  animating: boolean;
}) {
  return (
    <PanelGroup
      {...props}
      direction="horizontal"
      data-workspace-layout-animating={String(animating)}
    />
  );
}

export function WorkspaceComparisonColumn({
  showSeam,
  fixedGap = false,
  seamRef,
  resize,
  panel,
  surface,
  children,
}: {
  showSeam: boolean;
  fixedGap?: boolean;
  seamRef?: Ref<HTMLDivElement>;
  resize: ComponentProps<typeof PanelResizeHandle>;
  panel: ComponentProps<typeof Panel>;
  surface: ComponentProps<typeof WorkspacePanel>;
  children: ReactNode;
}) {
  return (
    <>
      <div
        ref={seamRef}
        className={showSeam ? "relative w-2 shrink-0" : "w-0 shrink-0"}
      >
        {!fixedGap && (
          <PanelResizeHandle
            {...resize}
            data-workspace-resize-seam="true"
            onDoubleClick={
              showSeam && !resize.disabled ? resize.onDoubleClick : undefined
            }
            disabled={!showSeam || resize.disabled}
            tabIndex={showSeam ? 0 : -1}
            className={
              showSeam
                ? `relative h-full w-2 bg-transparent ${resize.disabled ? "cursor-default" : ""}`
                : "pointer-events-none mx-0 w-0 bg-transparent"
            }
          />
        )}
      </div>

      <Panel {...panel}>
        <WorkspacePanel
          {...surface}
          data-workspace-column="incoming"
          className="h-full"
        >
          {children}
        </WorkspacePanel>
      </Panel>
    </>
  );
}

function getWorkspaceChatFileIcon(file: FileListEntry) {
  if (file.type === "image") return <ImageIcon className="size-4 shrink-0" />;
  if (file.type === "csv")
    return <FileSpreadsheetIcon className="size-4 shrink-0" />;
  if (file.type === "pdf")
    return <FileSpreadsheetIcon className="size-4 shrink-0" />;
  if (file.type === "style")
    return <FileCodeIcon className="size-4 shrink-0" />;
  if (isMarkdownFile(file)) return <FileTextIcon className="size-4 shrink-0" />;
  if (file.type === "other") return <FileIcon className="size-4 shrink-0" />;
  return <FileTextIcon className="size-4 shrink-0" />;
}

export interface WorkspaceFileGroup {
  label: string;
  files: readonly FileListEntry[];
}

/**
 * Recent files above the remaining files sorted by path. History is kept per
 * project and role, so Author and Reviewer on one folder stay independent.
 */
export function useWorkspaceFileGroups(
  files: readonly FileListEntry[],
): WorkspaceFileGroup[] {
  const key = useDocumentStore((s) =>
    s.projectRoot ? projectKey(s.projectRoot, s.projectRole) : null,
  );
  const recentFiles = useProjectStore((s) =>
    key ? s.recentFilesByProject[key] : undefined,
  );
  return useMemo(() => {
    const byId = new Map(files.map((file) => [file.id, file]));
    const recent = (recentFiles?.order ?? []).flatMap((id) => {
      const file = byId.get(id);
      return file ? [file] : [];
    });
    const recentIds = new Set(recent.map((file) => file.id));
    const remaining = files
      .filter((file) => !recentIds.has(file.id))
      .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return [
      { label: "Recent files", files: recent },
      { label: "Other files", files: remaining },
    ].filter((group) => group.files.length > 0);
  }, [files, recentFiles]);
}

function WorkspaceFileOption({
  file,
  marker,
}: {
  file: FileListEntry;
  marker?: string;
}) {
  return (
    // The text may shrink, so a long path is cut short at the list's width.
    <SelectItem value={file.id} className="*:[span]:last:min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        {getWorkspaceChatFileIcon(file)}
        <span className="truncate">{file.relativePath}</span>
        {marker && (
          <span className="shrink-0 text-muted-foreground text-xs">
            {marker}
          </span>
        )}
      </div>
    </SelectItem>
  );
}

/** Never a file ID: file IDs are project paths or generated identifiers. */
const FILE_SWITCHER_ACTION = "\0file-switcher-action";

export function WorkspaceFileSwitcher({
  fileId,
  files,
  groups,
  label,
  marker,
  action,
  onSelect,
}: {
  fileId?: string;
  files: readonly FileListEntry[];
  /** Labelled sections, such as recent files above the remaining files. */
  groups?: readonly WorkspaceFileGroup[];
  label?: string;
  marker?: (file: FileListEntry) => string;
  /** A command kept in view below the files, such as configuring the list. */
  action?: {
    label: string;
    icon: ComponentType<{ className?: string }>;
    disabled?: boolean;
    onSelect: () => void;
  };
  onSelect: (fileId: string) => void;
}) {
  const selectedPath = files.find((file) => file.id === fileId)?.relativePath;
  const ActionIcon = action?.icon;
  return (
    <Select
      value={fileId || undefined}
      onValueChange={(value) => {
        if (value === FILE_SWITCHER_ACTION) action?.onSelect();
        else onSelect(value);
      }}
    >
      <Hint content={selectedPath}>
        {/* 106px leaves 40px for text beside both icons and their spacing. */}
        <SelectTrigger
          size="sm"
          aria-label={label ?? "Choose file"}
          disabled={!!label && files.length === 0 && !action}
          className={WORKSPACE_FILE_SWITCHER_CLASS_NAME}
        >
          <SelectValue placeholder="Choose file" />
        </SelectTrigger>
      </Hint>
      <SelectContent
        position="popper"
        align="start"
        sideOffset={1}
        className="max-w-[min(22.5rem,calc(100vw-1rem))]"
        footer={
          action && ActionIcon
            ? [
                <SelectItem
                  key="configure"
                  value={FILE_SWITCHER_ACTION}
                  disabled={action.disabled}
                  data-file-switcher-action
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <ActionIcon className="size-4 shrink-0" />
                    <span className="truncate">{action.label}</span>
                  </div>
                </SelectItem>,
              ]
            : undefined
        }
      >
        {groups
          ? groups.map((group, index) => (
              <SelectGroup key={group.label} aria-label={group.label}>
                {index > 0 && <SelectSeparator />}
                {group.files.map((file) => (
                  <WorkspaceFileOption
                    key={file.id}
                    file={file}
                    marker={marker?.(file)}
                  />
                ))}
              </SelectGroup>
            ))
          : files.map((file) => (
              <WorkspaceFileOption
                key={file.id}
                file={file}
                marker={marker?.(file)}
              />
            ))}
      </SelectContent>
    </Select>
  );
}

export function getWorkspaceViewOptions({
  isMarkdownDocument,
  isCsvDocument,
}: {
  isMarkdownDocument: boolean;
  isCsvDocument: boolean;
}) {
  return [
    {
      value: "editor",
      label: isCsvDocument ? "Raw" : "Editor",
      icon: CodeXmlIcon,
    },
    { value: "split", label: "Split", icon: SplitSquareHorizontalIcon },
    {
      value: "pdf",
      label: isCsvDocument ? "Table" : isMarkdownDocument ? "Preview" : "PDF",
      icon: isCsvDocument
        ? FileSpreadsheetIcon
        : isMarkdownDocument
          ? FileTextIcon
          : PdfFileIcon,
    },
  ] as const;
}

export function WorkspaceContentSwitch<View extends string>({
  options,
  selected,
  onChange,
  workspaceView,
  label = workspaceView ? "Workspace view mode" : "Chat workspace content",
}: {
  options: readonly {
    value: View;
    label: string;
    icon: ComponentType<{ className?: string }>;
  }[];
  selected: View;
  label?: string;
  onChange: (view: View) => void;
  workspaceView?: { assistantMode: string; chatLayout: string };
}) {
  const tabs = options.map(({ value, label, icon: Icon }) => (
    <Hint content={label} key={value}>
      <button
        type="button"
        role="tab"
        aria-selected={selected === value}
        aria-label={label}
        className={cn(
          "flex h-6 w-7 items-center justify-center rounded-md transition-colors",
          workspaceView && "workspace-view-mode-tab",
          selected === value
            ? "bg-background text-foreground shadow-sm"
            : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
        )}
        onClick={() => onChange(value)}
      >
        <Icon className="size-4" />
        <span className="sr-only">{label}</span>
      </button>
    </Hint>
  ));

  return (
    <ButtonGroup
      role={workspaceView ? "tablist" : "group"}
      aria-label={label}
      data-comment-layout-control
      data-assistant-mode={workspaceView?.assistantMode}
      data-chat-layout={workspaceView?.chatLayout}
      style={
        { "--workspace-view-option-count": options.length } as CSSProperties
      }
      className={cn(
        "flex h-8 shrink-0 items-center",
        workspaceView ? "workspace-view-mode-switch" : "p-0",
      )}
    >
      {workspaceView
        ? tabs
        : options.length > 0 && (
            <div
              role="tablist"
              aria-label={label}
              className="flex items-center p-1"
            >
              {tabs}
            </div>
          )}
    </ButtonGroup>
  );
}
