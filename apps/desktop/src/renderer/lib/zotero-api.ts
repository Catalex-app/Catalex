import { invoke } from "@/lib/desktop/core";

export type ZoteroLocalStatus =
  | "available"
  | "not_running"
  | "local_api_disabled";

export type ZoteroTransport = "local" | "web" | "none";

export interface ZoteroAgentToolInfo {
  name: string;
  description: string;
}

export interface ZoteroStatus {
  extensionEnabled: boolean;
  connected: boolean;
  activeTransport: ZoteroTransport;
  localAvailable: boolean;
  localStatus: ZoteroLocalStatus;
  bbtAvailable: boolean;
  webConfigured: boolean;
  webUsername: string | null;
  webUserId: string | null;
  localEnabled: boolean;
  bbtEnabled: boolean;
  webEnabled: boolean;
  localPort: number;
  localEndpoint: string;
  bbtEndpoint: string;
  webEndpoint: string;
  mcpEnabled: boolean;
  availableTools: ZoteroAgentToolInfo[];
  enabledTools: string[];
}

export interface ZoteroConnectorSettingsPatch {
  extensionEnabled?: boolean;
  localEnabled?: boolean;
  bbtEnabled?: boolean;
  webEnabled?: boolean;
  localPort?: number | null;
  mcpEnabled?: boolean;
  enabledTools?: string[];
  toolToggle?: { name: string; enabled: boolean };
}

export type ZoteroLibraryKind = "user" | "group";

export interface ZoteroLibrary {
  id: string;
  kind: ZoteroLibraryKind;
  name: string;
  groupId: number | null;
}

export interface ZoteroCollection {
  key: string;
  libraryId: string;
  name: string;
  parentKey: string | null;
  itemCount: number;
}

export interface ZoteroTag {
  tag: string;
  libraryId: string;
  itemCount: number | null;
}

export type ZoteroScopeMode = "all" | "custom";

export interface ZoteroScopedCollection {
  libraryId: string;
  key: string;
}

export interface ZoteroProjectScope {
  mode: ZoteroScopeMode;
  libraries: string[];
  collections: ZoteroScopedCollection[];
  tags: string[];
}

export type ZoteroDuplicateBehavior = "skip" | "update";

export interface ZoteroProjectConfig {
  enabled: boolean;
  scope: ZoteroProjectScope;
  targetBibPath: string | null;
  duplicateBehavior?: ZoteroDuplicateBehavior;
  lastSyncedAt: string | null;
  itemKeyMap: Record<string, string>;
}

export interface ZoteroProjectConfigPatch {
  enabled?: boolean;
  scope?: ZoteroProjectScope;
  targetBibPath?: string | null;
  duplicateBehavior?: ZoteroDuplicateBehavior;
  lastSyncedAt?: string | null;
  itemKeyMap?: Record<string, string>;
}

export interface ZoteroBrowseOptions {
  projectRoot?: string;
  libraryId?: string;
  collectionKey?: string;
  tagPrefix?: string;
  localOnly?: boolean;
}

export interface ZoteroBrowseResult {
  status: ZoteroStatus;
  libraries: ZoteroLibrary[];
  collections: ZoteroCollection[];
  tags: ZoteroTag[];
  projectScope?: ZoteroProjectScope;
  targetBibPath?: string | null;
}

export interface ZoteroItemRef {
  libraryId: string;
  key: string;
}

export interface ZoteroItemSummary {
  key: string;
  libraryId: string;
  itemType: string;
  citekey: string;
  title: string;
  authors: string[];
  year: string | null;
  venue: string | null;
  doi: string | null;
  url: string | null;
  tags: string[];
  collections: string[];
  numChildren: number;
  hasNotes?: boolean;
  hasHighlights?: boolean;
  hasPdf: boolean;
  pdfAttachmentKey: string | null;
}

export interface ZoteroAnnotation {
  annotationKey: string;
  attachmentKey: string;
  text: string | null;
  comment: string | null;
  pageLabel: string | null;
  color: string | null;
}

export interface ZoteroAttachment {
  key: string;
  title: string;
  contentType: string | null;
  filename: string | null;
}

export interface ZoteroItemDetail extends ZoteroItemSummary {
  abstractText: string | null;
  notes: string[];
  annotations: ZoteroAnnotation[];
  attachments: ZoteroAttachment[];
  bibtex: string;
  fulltext: string | null;
  fulltextTruncated: boolean;
}

export type ZoteroSearchScopeMode = "project" | "all";

export interface ZoteroSearchRequest {
  projectRoot?: string;
  scopeMode?: ZoteroSearchScopeMode;
  query?: string;
  libraryId?: string;
  collectionKey?: string;
  tags?: string[];
  limit?: number;
  offset?: number;
  localOnly?: boolean;
}

export interface ZoteroSearchResult {
  items: ZoteroItemSummary[];
  totalResults: number;
  hasMore?: boolean;
  effectiveScope: ZoteroSearchScopeMode;
}

export type ZoteroBibMergeMode = "scope" | "items";

export interface ZoteroBibMergeResponse {
  mergedBibtex: string;
  citekeys: string[];
  addedCount: number;
  updatedCount: number;
  unchangedCount: number;
  totalItems: number;
  itemKeyMap: Record<string, string>;
}

export interface ZoteroLegacyCollectionInfo {
  collectionKey: string | null;
  name?: string;
  bibFileName?: string;
  keyMap?: Record<string, string>;
}

export interface ZoteroLegacyMigrationPayload {
  apiKey?: string | null;
  userID?: string | null;
  username?: string | null;
  syncedCollections?: Record<
    string,
    Record<string, ZoteroLegacyCollectionInfo>
  >;
}

export function getZoteroStatus(options?: {
  localOnly?: boolean;
}): Promise<ZoteroStatus> {
  return invoke<ZoteroStatus>("zotero_status", {
    localOnly: options?.localOnly ?? false,
  });
}

export function saveZoteroWebApiKey(apiKey: string): Promise<ZoteroStatus> {
  return invoke<ZoteroStatus>("zotero_save_web_api_key", { apiKey });
}

export function clearZoteroWebApiKey(): Promise<ZoteroStatus> {
  return invoke<ZoteroStatus>("zotero_clear_web_api_key", {});
}

export function setZoteroConnectorSettings(
  settings: ZoteroConnectorSettingsPatch,
): Promise<ZoteroStatus> {
  return invoke<ZoteroStatus>("zotero_set_connector_settings", { settings });
}

export function getZoteroProjectConfig(
  projectRoot: string,
): Promise<ZoteroProjectConfig> {
  return invoke<ZoteroProjectConfig>("zotero_get_project_config", {
    projectRoot,
  });
}

export function setZoteroProjectConfig(
  projectRoot: string,
  config: ZoteroProjectConfigPatch,
): Promise<ZoteroProjectConfig> {
  return invoke<ZoteroProjectConfig>("zotero_set_project_config", {
    projectRoot,
    config,
  });
}

export function migrateZoteroLegacy(
  payload: ZoteroLegacyMigrationPayload,
): Promise<{ migrated: boolean }> {
  return invoke<{ migrated: boolean }>("zotero_migrate_legacy", { payload });
}

export function browseZotero(
  options: ZoteroBrowseOptions = {},
): Promise<ZoteroBrowseResult> {
  return invoke<ZoteroBrowseResult>("zotero_browse", {
    projectRoot: options.projectRoot ?? null,
    libraryId: options.libraryId ?? null,
    collectionKey: options.collectionKey ?? null,
    tagPrefix: options.tagPrefix ?? null,
    localOnly: options.localOnly ?? false,
  });
}

export function searchZotero(
  request: ZoteroSearchRequest,
): Promise<ZoteroSearchResult> {
  return invoke<ZoteroSearchResult>("zotero_search", { request });
}

export function getZoteroItems(
  items: ZoteroItemRef[],
  options?: { includeFulltext?: boolean; localOnly?: boolean },
): Promise<ZoteroItemDetail[]> {
  return invoke<ZoteroItemDetail[]>("zotero_get_items", {
    items,
    includeFulltext: options?.includeFulltext ?? false,
    localOnly: options?.localOnly ?? false,
  });
}

export function prepareZoteroBibMerge(params: {
  projectRoot: string;
  existingContent: string;
  mode: ZoteroBibMergeMode;
  items?: ZoteroItemRef[];
}): Promise<ZoteroBibMergeResponse> {
  return invoke<ZoteroBibMergeResponse>("zotero_prepare_bib_merge", {
    projectRoot: params.projectRoot,
    existingContent: params.existingContent,
    mode: params.mode,
    items: params.items ?? null,
  });
}

export function recordZoteroSync(params: {
  projectRoot: string;
  targetBibPath?: string | null;
  itemKeyMap: Record<string, string>;
  lastSyncedAt?: string | null;
  expectedLastSyncedAt?: string | null;
  expectedTargetBibPath?: string | null;
}): Promise<ZoteroProjectConfig> {
  return invoke<ZoteroProjectConfig>("zotero_record_sync", {
    ...params,
    targetBibPath: params.targetBibPath ?? null,
    lastSyncedAt: params.lastSyncedAt ?? null,
  });
}
