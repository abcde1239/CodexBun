import type { HostApproval, HostChoice } from "@shared/conversation/hostApproval.ts";

const waiting = new Map<string, (choice: HostChoice) => void>();
const listeners = new Set<() => void>();
let rows: HostApproval[] = [];
function publish(next: HostApproval[]) {
  rows = next;
  for (const listener of listeners) listener();
}
export function reviewHostApproval(request: HostApproval): Promise<HostChoice> {
  if (waiting.has(request.id) || waiting.size >= 32) return Promise.resolve("deny");
  return new Promise((resolve) => {
    waiting.set(request.id, resolve);
    publish([...rows, request]);
  });
}
export function answerHostApproval(request: HostApproval, choice: HostChoice) {
  const resolve = waiting.get(request.id);
  if (!resolve || !rows.includes(request) || (choice === "session" && !request.allowSession))
    return;
  waiting.delete(request.id);
  publish(rows.filter((row) => row !== request));
  resolve(choice);
}
export function dismissHostApproval({ id }: { id: string }) {
  const request = rows.find((row) => row.id === id);
  if (request) answerHostApproval(request, "deny");
}
export function subscribeHostApprovals(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const hostApprovalSnapshot = () => rows;

export async function confirmViewAction(title: string, details: string, signal: AbortSignal) {
  if (signal.aborted) return false;
  const id = crypto.randomUUID();
  const cancel = () => dismissHostApproval({ id });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return (
      (await reviewHostApproval({
        type: "hostApproval",
        id,
        title,
        details,
        allowSession: false,
      })) === "once" && !signal.aborted
    );
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
