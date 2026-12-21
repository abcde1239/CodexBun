import {
  computerApprovalWireVersion,
  legacyComputerApprovalWireVersion,
  type ComputerApprovalAnswer,
  type ComputerApprovalWireVersion,
} from "@codexbun/mobile-protocol/computerApproval";
import {
  isProgress,
  type TurnControl,
  type ResourceBrowseRequest,
  type ResourceBrowseResult,
  type MobileApprovalDecision,
  type MobileFileSearchResult,
  type MobileQuestion,
  type QuestionAnswers,
  MobileCreationError,
  type ChatOptions,
  type MobileModel,
  type ResourceKind,
  type ResourceCatalog,
  type ThreadTimeline,
  type ChatEntry,
  type ProjectEntry,
  type Progress,
  type Line,
} from "@codexbun/mobile-protocol/chats";
import type { ResponseFeed } from "@codexbun/mobile-protocol/notifications";
import type { operationCommits } from "./operationCommits.ts";
export type DesktopChatBridge = {
  withCommit?<T>(
    allowed: () => boolean,
    send: (bridge: DesktopChatBridge) => Promise<T>,
  ): Promise<T>;
  control?(route: string, op: string, command: TurnControl): Promise<{ accepted: true }>;
  approvals?(
    route: string,
    computerApprovalVersion?: ComputerApprovalWireVersion,
  ): Promise<import("@codexbun/mobile-protocol/chats").MobileApproval[]>;
  decideApproval?(
    route: string,
    id: string,
    decision: MobileApprovalDecision | ComputerApprovalAnswer,
    computerApprovalVersion?: ComputerApprovalWireVersion,
  ): Promise<{ answered: true }>;
  questions?(route: string, version?: string): Promise<MobileQuestion[]>;
  answerQuestion?(route: string, id: string, answers: QuestionAnswers): Promise<{ answered: true }>;
  stream(
    route: string,
    op: string,
    signal: AbortSignal,
    emit: (value: Progress) => void | Promise<void>,
    version?: ComputerApprovalWireVersion,
  ): Promise<void>;
  createProject?(name: string, op: string): Promise<ChatEntry>;
  createThread?(project: string, name: string, op: string): Promise<ChatEntry | void>;
  models?(): Promise<MobileModel[]>;
  fullAccessAvailable?(): Promise<boolean>;
  attachmentsAvailable?(): Promise<boolean>;
  resources?(route: string | undefined, kind: ResourceKind): Promise<ResourceCatalog>;
  notifications?(extended: boolean): Promise<ResponseFeed>;
  timeline?(
    route: string,
    before?: string,
    version?: ComputerApprovalWireVersion,
  ): Promise<ThreadTimeline>;
  projects(): Promise<ProjectEntry[]>;
  threads(project: string): Promise<ChatEntry[]>;
  history(route: string): Promise<{ lines: Line[] }>;
  resourceBrowse?(route: string, request: ResourceBrowseRequest): Promise<ResourceBrowseResult>;
  fileSearch?(route: string, query: string): Promise<MobileFileSearchResult>;
  filePreview?(
    route: string,
    ticket: string,
    href: string,
  ): Promise<import("@codexbun/mobile-protocol/chats").MobileFilePreview>;
  send(
    route: string,
    op: string,
    text: string,
    options?: ChatOptions,
    version?: ComputerApprovalWireVersion,
  ): Promise<Progress>;
  progress(route: string, op: string, version?: ComputerApprovalWireVersion): Promise<Progress>;
};
function approvalVersions(version: ComputerApprovalWireVersion | undefined) {
  if (version === computerApprovalWireVersion)
    return {
      computerApprovalVersion: legacyComputerApprovalWireVersion,
      computerApprovalSessionVersion: version,
    };
  return { computerApprovalVersion: version };
}
export function localBridge(
  key: string | undefined,
  port = 8791,
  commits?: ReturnType<typeof operationCommits>,
): DesktopChatBridge {
  function scoped(ticket?: string): DesktopChatBridge {
    async function call<T>(
      action: string,
      route?: string,
      op?: string,
      text?:
        | string
        | TurnControl
        | ResourceBrowseRequest
        | QuestionAnswers
        | ComputerApprovalAnswer,
      options?: ChatOptions,
      computerApprovalVersion?: ComputerApprovalWireVersion,
    ): Promise<T> {
      if (!key || !/^[a-f\d]{64}$/i.test(key)) throw Error();
      const res = await fetch(`http://127.0.0.1:${port}/chat`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          action,
          route,
          op,
          text,
          options,
          ...approvalVersions(computerApprovalVersion),
          ticket,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(
          action === "notifications"
            ? 3000
            : ["models", "resources", "resourceBrowse"].includes(action)
              ? 35000
              : 15000,
        ),
      });
      if (!res.ok)
        throw (
          MobileCreationError.fromResponse(res) ??
          new Error(res.status === 409 ? "rejected" : "unavailable")
        );
      const value = (await res.json()) as T;
      // Only a freshly reserved send can still call commit after the HTTP response.
      if (
        ticket &&
        (action !== "send" ||
          res.headers.get("x-codexbun-replayed") === "1" ||
          (isProgress(value) && value.status !== "pending"))
      )
        commits?.release(ticket);
      return value;
    }
    return {
      ...(commits &&
        !ticket && {
          withCommit: <T>(
            allowed: () => boolean,
            send: (bridge: DesktopChatBridge) => Promise<T>,
          ) => commits.forward(allowed, (id) => send(scoped(id))),
        }),
      async stream(route, op, signal, emit, version) {
        if (!key || !/^[a-f\d]{64}$/i.test(key)) throw Error();
        const res = await fetch(`http://127.0.0.1:${port}/chat`, {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({ action: "stream", route, op, ...approvalVersions(version) }),
          redirect: "error",
          signal,
        });
        if (!res.ok || !res.body) throw Error(res.status === 409 ? "rejected" : "unavailable");
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let end: number;
          while ((end = buffer.indexOf("\n")) !== -1) {
            const v: unknown = JSON.parse(buffer.slice(0, end));
            buffer = buffer.slice(end + 1);
            if (!isProgress(v)) throw Error();
            await emit(v);
            if (v.status !== "pending") return;
          }
          // A bounded snapshot also contains legacy fields and JSON-escaped terminal output.
          if (buffer.length > 384 * 1024) throw Error();
        }
        throw Error("stream ended");
      },
      createProject: (name, op) => call("createProject", undefined, op, name),
      createThread: (project, name, op) => call("createThread", project, op, name),
      models: () => call("models"),
      fullAccessAvailable: () => call("fullAccessAvailable"),
      attachmentsAvailable: () => call("attachmentsAvailable"),
      approvals: (route, version) =>
        call("approvals", route, undefined, undefined, undefined, version),
      decideApproval: (route, id, decision, version) =>
        call("decideApproval", route, id, decision, undefined, version),
      questions: (route, version) => call("questions", route, undefined, version),
      answerQuestion: (route, id, answers) => call("answerQuestion", route, id, answers),
      resources: (id, kind) => call("resources", id, undefined, kind),
      notifications: (extended) =>
        call("notifications", undefined, undefined, extended ? "events" : undefined),
      timeline: (id, before, version) =>
        call("timeline", id, undefined, before, undefined, version),
      projects: () => call("projects"),
      threads: (id) => call("threads", id),
      history: (r) => call("history", r),
      resourceBrowse: (route, request) => call("resourceBrowse", route, undefined, request),
      fileSearch: (route, query) => call("fileSearch", route, undefined, query),
      filePreview: (route, ticket, href) => call("filePreview", route, ticket, href),
      send: (r, o, t, options, version) => call("send", r, o, t, options, version),
      control: (r, o, command) => call("control", r, o, command),
      progress: (r, o, version) => call("progress", r, o, undefined, undefined, version),
    };
  }
  return scoped();
}
