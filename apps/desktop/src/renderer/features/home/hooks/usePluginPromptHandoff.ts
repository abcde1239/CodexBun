import { useEffect, useLayoutEffect, useState } from "react";
import type { ChatDraftHandoff } from "@renderer/features/threads/hooks/useChatRouteState";
import {
  verifyPluginReference,
  type ComposerResourceReference,
} from "@renderer/services/composer/composerResources";

export type NewChatPromptDraft = ChatDraftHandoff & {
  pluginId?: string;
  destination: { path: string; version: number } | { previousPath?: string };
  consume: () => void;
};

type Destination = {
  path?: string;
  projectless: boolean;
  selectionVersion: number;
  chatVisible: boolean;
  selecting: boolean;
  switching: boolean;
  loading: boolean;
  navigationError?: string;
  confirmedThreadId?: string | null;
  activeRoute?: { id: number; threadId?: string; pendingText?: string };
};

export function usePluginPromptHandoff(
  newChatPrompt: NewChatPromptDraft | undefined,
  {
    path,
    projectless,
    selectionVersion,
    chatVisible,
    selecting,
    switching,
    loading,
    navigationError,
    confirmedThreadId,
    activeRoute,
  }: Destination,
) {
  const promptDestination = newChatPrompt?.destination;
  const [promptRoute, setPromptRoute] = useState<{
    id: ChatDraftHandoff["id"];
    path: string;
    version: number;
  }>();
  if (
    newChatPrompt &&
    promptDestination &&
    "previousPath" in promptDestination &&
    projectless &&
    path !== undefined &&
    path !== promptDestination.previousPath &&
    promptRoute?.id !== newChatPrompt.id
  ) {
    setPromptRoute({ id: newChatPrompt.id, path, version: selectionVersion });
  }
  const destination = promptRoute?.id === newChatPrompt?.id ? promptRoute : promptDestination;
  const promptMatchesRoute =
    destination &&
    "path" in destination &&
    path === destination.path &&
    selectionVersion === destination.version;
  const readyPrompt =
    chatVisible &&
    !selecting &&
    !switching &&
    activeRoute &&
    !activeRoute.threadId &&
    activeRoute.pendingText === undefined &&
    confirmedThreadId === null &&
    promptMatchesRoute
      ? newChatPrompt
      : undefined;
  const [pluginVerification, setPluginVerification] = useState<{
    id: ChatDraftHandoff["id"];
    reference?: ComposerResourceReference;
  }>();
  const [unattachedRoute, setUnattachedRoute] = useState<number>();
  useEffect(() => {
    if (!readyPrompt?.pluginId || path === undefined) return;
    let active = true;
    const { id, pluginId } = readyPrompt;
    const finish = (reference?: ComposerResourceReference) => {
      if (active) setPluginVerification({ id, reference });
    };
    void verifyPluginReference(path, pluginId).then(finish, () => finish());
    return () => {
      active = false;
    };
  }, [path, readyPrompt]);
  const verification = pluginVerification?.id === readyPrompt?.id ? pluginVerification : undefined;
  const promptHandoff =
    readyPrompt && (!readyPrompt.pluginId || verification)
      ? {
          ...readyPrompt,
          reference: verification?.reference,
          onApplied: (attached: boolean) =>
            setUnattachedRoute(readyPrompt.pluginId && !attached ? activeRoute?.id : undefined),
        }
      : undefined;
  useLayoutEffect(() => {
    if (!newChatPrompt || loading || selecting || switching) return;
    if (promptHandoff) {
      setPluginVerification(undefined);
      newChatPrompt.consume();
    } else if (!promptMatchesRoute || navigationError || (confirmedThreadId ?? null) !== null) {
      newChatPrompt.consume();
    }
  }, [
    confirmedThreadId,
    loading,
    navigationError,
    newChatPrompt,
    promptHandoff,
    promptMatchesRoute,
    selecting,
    switching,
  ]);
  return {
    promptHandoff,
    verifyingPluginReference: Boolean(readyPrompt?.pluginId && !verification),
    unattachedRoute,
  };
}
