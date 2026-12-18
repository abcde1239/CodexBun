import { randomUUID } from "node:crypto";
import {
  sameComposerResource,
  type ComposerResourceInput,
} from "../resources/composerResources.ts";

const entries = new Map<
  string,
  { workspace: string; input: ComposerResourceInput; expires: number }
>();
function prune(now: number) {
  for (const [handle, entry] of entries) if (entry.expires <= now) entries.delete(handle);
}

export function exposeHistoryBrowse(workspace: string, input: ComposerResourceInput) {
  const now = performance.now();
  prune(now);
  const previous = [...entries].find(
    ([, entry]) => entry.workspace === workspace && sameComposerResource(entry.input, input),
  );
  if (previous) return previous[0];
  const handle = randomUUID();
  entries.set(handle, { workspace, input, expires: now + 15 * 60_000 });
  while (entries.size > 2048) entries.delete(entries.keys().next().value!);
  return handle;
}

export function resolveHistoryBrowse(workspace: string, handle: string) {
  prune(performance.now());
  const entry = entries.get(handle);
  if (!entry || entry.workspace !== workspace) throw new Error("资源引用已失效。");
  return entry.input;
}
