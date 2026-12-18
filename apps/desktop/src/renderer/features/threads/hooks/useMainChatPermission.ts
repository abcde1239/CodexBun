import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MainChatPermissionMode } from "@shared/settings/permissions";

import {
  readThreadPermission,
  save,
  subscribe,
  threadPermissionKey,
  unsaved,
} from "../../../services/permissions/threadPermission";

type Binding = { requestId: string; threadId?: string; turnId?: string; status: string };

export function useMainChatPermission({
  workspacePath,
  routeId,
  savedThreadId,
  confirmedBlank,
  foreground,
  turns,
}: {
  workspacePath: string;
  routeId?: number;
  savedThreadId?: string;
  confirmedBlank: boolean;
  foreground: boolean;
  turns: readonly Binding[];
}) {
  const visit = JSON.stringify([workspacePath, routeId]);
  const scope = JSON.stringify([visit, savedThreadId]);
  const key = savedThreadId ? threadPermissionKey(workspacePath, savedThreadId) : undefined;
  const saved = useSyncExternalStore(
    subscribe,
    () => (savedThreadId ? readThreadPermission(workspacePath, savedThreadId) : null),
    () => null,
  );
  const saveError = useSyncExternalStore(
    subscribe,
    () => Boolean(key && unsaved.has(key)),
    () => false,
  );
  const [choice, setChoice] = useState<{ scope: string; mode: MainChatPermissionMode }>();
  const blankSend = useRef<{
    visit: string;
    requestId: string;
    mode: MainChatPermissionMode;
    boundId?: string;
  }>(undefined);
  const local = choice?.scope === scope ? choice.mode : undefined;

  useLayoutEffect(() => {
    if (choice && choice.scope !== scope) setChoice(undefined);
    const submission = blankSend.current;
    if (!submission) return;
    const turn = turns.find((entry) => entry.requestId === submission.requestId);
    if (
      !foreground ||
      submission.visit !== visit ||
      (submission.boundId && submission.boundId !== savedThreadId) ||
      !turn ||
      (!turn.turnId && turn.status !== "pending") ||
      (savedThreadId && turn.threadId && turn.threadId !== savedThreadId)
    ) {
      blankSend.current = undefined;
      return;
    }
    if (!key) return;
    // Catalog identity and the first turn receipt may arrive in either order.
    submission.boundId = savedThreadId;
    if (turn.turnId && turn.threadId === savedThreadId) {
      blankSend.current = undefined;
      if (savedThreadId && readThreadPermission(workspacePath, savedThreadId) === null)
        save(key, submission.mode);
    }
  }, [choice, foreground, key, savedThreadId, scope, turns, visit]);

  return {
    scope,
    saveError,
    chosen: saved ?? local,
    isCurrent: () => !savedThreadId || readThreadPermission(workspacePath, savedThreadId) === saved,
    select(mode: MainChatPermissionMode) {
      if (key) {
        save(key, mode);
        setChoice(undefined);
      } else {
        setChoice({ scope, mode });
        if (blankSend.current?.visit === visit) blankSend.current.mode = mode;
      }
    },
    noteSend(requestId: string, initial?: MainChatPermissionMode) {
      const mode = local ?? initial;
      if (!key && confirmedBlank && mode) {
        blankSend.current = { visit, requestId, mode };
        if (!local) setChoice({ scope, mode });
      }
    },
  };
}
