import { sameBinding } from "../../infrastructure/relay/relayBinding";
import {
  isComputerApprovalRequest,
  type ComputerApprovalAnswer,
} from "@codexbun/mobile-protocol/computerApproval";
import type { MobileApproval, MobileApprovalDecision } from "@codexbun/mobile-protocol/chats";
import { isMobileCommandReview } from "@codexbun/mobile-protocol/chats";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import { request, RequestError } from "../../infrastructure/relay/request";
import { approvalsMessages } from "./approvals";

type Access = "checking" | "ready" | "unverified" | "routeMissing" | "revoked";
type Submission = {
  id: string;
  decision: MobileApprovalDecision;
  phase: "submitting" | "uncertain" | "confirmed";
};

export type ApprovalView = {
  row?: MobileApproval;
  disabled: boolean;
  submitting?: MobileApprovalDecision;
  notice: string;
};

// Projects keeps one binding object across thread changes, backgrounding and permission refreshes.
// Keep only the decision and request ID across those remounts. Never retain approval details here.
const submissions = new WeakMap<
  Binding,
  { origin: string; token: string; journal: Map<string, Submission> }
>();

export function approvalDecisionLabel(decision: MobileApprovalDecision) {
  return {
    accept: approvalsMessages.accept,
    acceptForSession: approvalsMessages.acceptForSession,
    allowSimilar: approvalsMessages.allowSimilar,
    decline: approvalsMessages.decline,
  }[decision];
}

function unavailable(error: unknown) {
  if (!(error instanceof RequestError)) return;
  if (error.status === 401 || error.status === 403) return "revoked";
  // A relay restart forgets thread shares. Listing the project's threads restores the same ID.
  if (error.status === 404) return "routeMissing";
}

function validApproval(row: MobileApproval) {
  return (
    typeof row?.id === "string" &&
    typeof row.title === "string" &&
    typeof row.details === "string" &&
    (row.kind === undefined || ["command", "file", "plugin"].includes(row.kind)) &&
    (row.commandReview === undefined ||
      (row.kind === "command" && !row.desktopOnly && isMobileCommandReview(row.commandReview))) &&
    (row.desktopOnly === undefined || typeof row.desktopOnly === "boolean") &&
    (row.allowSession === undefined || typeof row.allowSession === "boolean") &&
    (row.computerApproval === undefined ||
      (row.kind === "command" &&
        !row.desktopOnly &&
        isComputerApprovalRequest(row.computerApproval))) &&
    (row.similarCommandPrefix === undefined ||
      (Array.isArray(row.similarCommandPrefix) &&
        row.similarCommandPrefix.every((token) => typeof token === "string")))
  );
}

export function watchApprovals(
  binding: Binding,
  thread: string,
  publish: (view: ApprovalView) => void,
) {
  const path = "/v1/threads/" + thread + "/approvals";
  const credentials = { ...binding };
  const saved = submissions.get(binding);
  const journal =
    saved && sameBinding(saved, credentials) ? saved.journal : new Map<string, Submission>();
  submissions.set(binding, { ...credentials, journal });
  let live = true;
  let tracking = false;
  let access: Access = "checking";
  let rows: MobileApproval[] = [];
  let previousId: string | undefined;
  let settled = false;
  let reading = false;
  let backoff = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function visibleRow() {
    const current = journal.get(thread);
    if (!current) return rows[0];
    return current.phase === "confirmed"
      ? rows.find((row) => row.id !== current.id)
      : (rows.find((row) => row.id === current.id) ?? rows[0]);
  }

  function update() {
    const current = journal.get(thread);
    const row = visibleRow();
    let notice = "";
    if (access === "revoked") notice = approvalsMessages.accessRevoked;
    else if (access === "routeMissing") notice = approvalsMessages.routeMissing;
    else if (current?.phase === "uncertain")
      notice = approvalsMessages.unverifiedSubmission(approvalDecisionLabel(current.decision));
    else if (access === "unverified" && row) notice = approvalsMessages.unverified;
    else if (settled) notice = approvalsMessages.settled;
    publish({
      row,
      disabled: access !== "ready" || !!current,
      submitting:
        current?.phase === "submitting" && current.id === row?.id ? current.decision : undefined,
      notice,
    });
  }

  const revoked = () => access === "revoked";
  const canRead = () => live && !revoked();

  function schedule(delay: number) {
    clearTimeout(timer);
    if (canRead()) timer = setTimeout(() => void poll(), delay);
  }

  async function poll() {
    if (!canRead() || reading) return;
    const before = journal.get(thread);
    reading = true;
    let delay = 0;
    try {
      const next = await request<MobileApproval[]>(credentials, path);
      if (!canRead() || journal.get(thread) !== before) return;
      if (!Array.isArray(next) || !next.every(validApproval)) throw new Error("Invalid approvals");
      const pending = (id: string) => next.some((row) => row.id === id);
      const reconciled = before && before.phase !== "submitting" && !pending(before.id);
      settled =
        (!!previousId && !pending(previousId)) || (!!reconciled && before.phase === "uncertain");
      if (reconciled) journal.delete(thread);
      rows = next;
      previousId = visibleRow()?.id;
      access = "ready";
      backoff = 0;
      delay = tracking || next.length ? 4000 : 20000;
      update();
    } catch (error) {
      const blocked = unavailable(error);
      if (!canRead() || (!blocked && journal.get(thread) !== before)) return;
      if (blocked) {
        access = blocked;
        rows = [];
        settled = false;
      } else if (access !== "routeMissing") {
        access = "unverified";
      }
      backoff = delay = Math.min(60000, Math.max(5000, backoff * 2));
      update();
    } finally {
      reading = false;
      schedule(delay);
    }
  }

  async function decide(
    row: MobileApproval,
    decision: MobileApprovalDecision,
    announce: () => void,
    computerApproval?: ComputerApprovalAnswer,
  ) {
    if (!live || access !== "ready" || visibleRow() !== row || journal.has(thread)) return;
    journal.set(thread, { id: row.id, decision, phase: "submitting" });
    settled = false;
    update();
    announce();
    try {
      const receipt = await request<{ answered: true }>(credentials, path, {
        id: row.id,
        decision: computerApproval ? "computerApproval" : decision,
        ...(computerApproval && { computerApproval }),
      });
      if (receipt?.answered !== true) throw new Error("Invalid approval receipt");
      journal.set(thread, { id: row.id, decision, phase: "confirmed" });
      rows = rows.filter((entry) => entry.id !== row.id);
      if (previousId === row.id) previousId = undefined;
      settled = false;
    } catch (error) {
      journal.set(thread, { id: row.id, decision, phase: "uncertain" });
      const blocked = unavailable(error);
      if (blocked && !revoked()) {
        access = blocked;
        rows = [];
        settled = false;
      }
      // A listed request can still have a write in transit. Only its absence or a receipt can
      // settle this submission. Even a 409 supplies no outcome for the original decision.
    }
    if (!live) return;
    update();
    if (!reading) schedule(0);
  }

  void poll();
  return {
    decide,
    setTracking(next: boolean) {
      if (next && !tracking && !reading) schedule(0);
      tracking = next;
    },
    stop() {
      live = false;
      rows = [];
      clearTimeout(timer);
    },
  };
}
