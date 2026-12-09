import { createContext, useCallback, useContext, useMemo } from "react";
import type { ReviewStep } from "../../../reviewer-guidance";
import { agentRuntimeProject } from "@/lib/agent-runtime-project";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";

export const ChatScope = createContext<ReviewStep | undefined>(undefined);

export function useChatScope<
  T extends { reviewStage?: ReviewStep; archived: boolean },
>(history: T[] = []) {
  const stage = useContext(ChatScope);
  const allTabs = useAgentChatStore((state) => state.tabs);
  const tabs = useMemo(
    () =>
      stage ? allTabs.filter((tab) => tab.reviewStage === stage) : allTabs,
    [allTabs, stage],
  );
  const newChat = useAgentChatStore((state) => state.requestNewChat);
  const requestNewChat = useCallback(() => newChat(stage), [newChat, stage]);
  const canArchive = useDocumentStore(
    (state) => agentRuntimeProject(state).canArchiveChats,
  );
  const sessions = history.filter(
    (chat) =>
      (!stage || chat.reviewStage === stage) && (canArchive || !chat.archived),
  );
  return { stage, tabs, requestNewChat, canArchive, sessions };
}
