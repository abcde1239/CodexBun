import { attachmentChunks } from "./attachmentChunks.ts";
import {
  computerApprovalVersionFromHeaders,
  isWireComputerApprovalAnswer,
  projectComputerApproval,
  type ComputerApprovalWireVersion,
} from "@codexbun/mobile-protocol/computerApproval";
import {
  isTurnControl,
  isMobileFileLink,
  isFileSearchQuery,
  type MobileFileSearchResult,
  isResourceBrowseRequest,
  type ResourceCatalog,
  isMobileApprovalDecision,
  isMobileQuestion,
  questionPlaceholderVersion,
  questionAnswerVersion,
  matchesQuestionAnswers,
  projectMobileQuestion,
  type MobileQuestionSubmission,
  isMobileQuestionAnswer,
  type MobileQuestion,
  isChatOptions,
  isChatSubmission,
  MobileCreationError,
  type ChatOptions,
  type ResourceKind,
  isOp,
  isPrompt,
  type ChatEntry,
  type Progress,
  projectComputerApprovalProgress,
  projectComputerApprovalTimeline,
  sendNotDispatched,
  sendRejectionHeader,
} from "@codexbun/mobile-protocol/chats";
import type { DevicePermissions } from "@codexbun/mobile-protocol/pairing";
import { digest } from "../pairing/session.ts";
import { isResponseFeed, notificationFormatHeader } from "@codexbun/mobile-protocol/notifications";
import type { DesktopChatBridge } from "../desktop/loopback.ts";

function rejectMessage(status: 400 | 403 | 415) {
  return Response.json(
    {},
    {
      status,
      headers: { "Cache-Control": "no-store", [sendRejectionHeader]: sendNotDispatched },
    },
  );
}

export function sharedChats(
  current: () => string | undefined,
  bridge: DesktopChatBridge,
  allowsFull: (hash: string) => boolean = () => false,
  permissions?: (hash: string) => DevicePermissions | undefined,
  notificationBaseline?: (device: string, instance: string) => number | undefined,
) {
  function commit<T>(allowed: () => boolean, send: (target: DesktopChatBridge) => Promise<T>) {
    return bridge.withCommit ? bridge.withCommit(allowed, send) : send(bridge);
  }
  function canSend(device: string, mode: ChatOptions["permissionMode"]) {
    if (mode === "full-access") return allowsFull(device);
    if (mode === "auto-review" || mode === "request-approval")
      return permissions?.(device)?.otherModes === true;
    return true;
  }
  async function attachmentsAvailable() {
    return (await bridge.attachmentsAvailable?.().catch(() => false)) === true;
  }
  type Share = { device: string; route: string; key: string; project: string };
  const uploads = attachmentChunks();
  const shares = new Map<string, Share>();
  function revokeShare(s: Share) {
    if (shares.get(s.key) !== s) return;
    uploads.release(s);
    shares.delete(s.key);
  }
  async function fileSearch(s: Share, query: string): Promise<MobileFileSearchResult> {
    const result = await bridge.fileSearch?.(s.route, query.trim());
    if (!Array.isArray(result?.paths)) throw new Error("unavailable");
    const paths: string[] = [];
    for (const path of result.paths) {
      if (
        typeof path !== "string" ||
        !path.trim() ||
        /^(?:[/\\]|[a-z][a-z\d+.-]*:)/iu.test(path) ||
        /\p{Cc}/u.test(path) ||
        path.split(/[/\\]/u).includes("..")
      )
        continue;
      paths.push(path);
      if (paths.length === 12) break;
    }
    return { paths };
  }
  function projectShares(project: string, device: string) {
    return new Map(
      [...shares.values()]
        .filter((s) => s.project === project && s.device === device)
        .map((s) => [s.route, s]),
    );
  }
  function shareKey(project: string, device: string, route: string) {
    const hash = digest(JSON.stringify([device, project, route]));
    return [
      hash.slice(0, 8),
      hash.slice(8, 12),
      hash.slice(12, 16),
      hash.slice(16, 20),
      hash.slice(20, 32),
    ].join("-");
  }
  function shareThread(project: string, device: string, row: ChatEntry, existing?: Share) {
    const key = shareKey(project, device, row.id);
    const share = existing ?? { project, device, route: row.id, key };
    shares.set(share.key, share);
    return { id: share.key, name: row.name };
  }
  const resourceGrants = new Map<string, number>();
  function rememberResources(data: ResourceCatalog, device: string, scope: string) {
    const now = Date.now();
    for (const [key, expiry] of resourceGrants) if (expiry <= now) resourceGrants.delete(key);
    for (const reference of data.references ?? []) {
      if (reference.kind === "apps" || !/^[a-f0-9]{48}$/.test(reference.handle)) continue;
      const key = device + ":" + scope + ":" + reference.handle;
      if (!resourceGrants.has(key)) resourceGrants.set(key, now + 15 * 60_000);
    }
    while (resourceGrants.size > 2048) resourceGrants.delete(resourceGrants.keys().next().value!);
  }
  const directoryReads = new Map<string, object>();
  const stops = new Map<() => void, Share>();
  function stopRemovedStreams() {
    // A quiet desktop stream may never emit another frame to trigger the normal recheck.
    for (const [stop, share] of stops) {
      if (shares.get(share.key) === share) continue;
      stops.delete(stop);
      stop();
    }
  }
  let generation = 0;
  let floor: { device: string; instance: string; sequence: number } | undefined;
  const reply = (code: number, body: unknown = {}) =>
    Response.json(body, { status: code, headers: { "Cache-Control": "no-store" } });
  return {
    clear(this: void) {
      generation++;
      floor = undefined;
      uploads.clear();
      shares.clear();
      resourceGrants.clear();
      directoryReads.clear();
      stopRemovedStreams();
    },
    live(bearer: string, key: string, version?: ComputerApprovalWireVersion) {
      const device = digest(bearer),
        s = shares.get(key);
      if (
        !s ||
        s.device !== device ||
        current() !== device ||
        permissions?.(device)?.readProjects === false
      )
        return;
      const authorized = () =>
        shares.get(key) === s &&
        current() === device &&
        permissions?.(device)?.readProjects !== false;
      return {
        authorized,
        attach(stop: () => void) {
          stops.set(stop, s);
          return () => stops.delete(stop);
        },
        async run(
          op: string,
          text: string | undefined,
          signal: AbortSignal,
          emit: (p: Progress) => void | Promise<void>,
          options?: ChatOptions,
        ) {
          if (
            options !== undefined &&
            (!isChatOptions(options) ||
              options.attachments ||
              !canSend(device, options.permissionMode))
          )
            throw new Error("rejected");
          if (
            !authorized() ||
            signal.aborted ||
            !isOp(op) ||
            (text !== undefined && !isPrompt(text))
          )
            throw Error();
          const internal = digest(key + ":" + op);
          const sent =
            text === undefined
              ? undefined
              : await commit(
                  () => authorized() && canSend(device, options?.permissionMode),
                  (target) => target.send(s.route, internal, text, options),
                );
          if (!authorized() || signal.aborted) return;
          if (sent?.status === "failed" && sent.submissionRejected === true) {
            await emit(projectComputerApprovalProgress(sent, version));
            return;
          }
          await bridge.stream(
            s.route,
            internal,
            signal,
            (p) => {
              if (!authorized() || signal.aborted) throw Error();
              return emit(projectComputerApprovalProgress(p, version));
            },
            ...(version === undefined ? [] : [version]),
          );
        },
      };
    },
    async http(req: Request, bearer: string) {
      const device = digest(bearer);
      const path = new URL(req.url).pathname;
      const version = computerApprovalVersionFromHeaders(req.headers);
      if (current() !== device)
        return req.method === "POST" && /^\/v1\/threads\/[\da-f-]{36}\/messages$/.test(path)
          ? rejectMessage(403)
          : reply(403);
      if (path === "/v1/notifications") {
        if (req.method !== "GET") return reply(405);
        const epoch = generation;
        try {
          const feed = await bridge.notifications?.(
            req.headers.get(notificationFormatHeader) === "events",
          );
          if (epoch !== generation || current() !== device) return reply(403);
          if (!isResponseFeed(feed)) return reply(503);
          if (!floor || floor.device !== device)
            floor = {
              device,
              instance: feed.instance,
              sequence: notificationBaseline?.(device, feed.instance) ?? feed.latest,
            };
          else if (floor.instance !== feed.instance)
            floor = { device, instance: feed.instance, sequence: 0 };
          const baseline = floor.sequence;
          return reply(200, { ...feed, events: feed.events.filter((e) => e.sequence > baseline) });
        } catch {
          return reply(503);
        }
      }
      const resource = /^\/v1\/resources\/(plugins|skills|apps)$/.exec(path);
      if (resource) {
        if (req.method !== "GET") return reply(405);
        if (!bridge.resources) return reply(404);
        const epoch = generation;
        const allowed = () =>
          epoch === generation &&
          current() === device &&
          permissions?.(device)?.readProjects !== false;
        if (!allowed()) return reply(403);
        try {
          const data = await bridge.resources(undefined, resource[1] as ResourceKind);
          if (!allowed()) return reply(403);
          rememberResources(data, device, "global");
          return reply(200, data);
        } catch (error) {
          return reply(
            !allowed() ? 403 : error instanceof Error && error.message === "rejected" ? 404 : 503,
          );
        }
      }
      if (path === "/v1/catalog") {
        if (req.method !== "GET") return reply(405);
        const epoch = generation;
        try {
          if (!bridge.models) return reply(503);
          const [models, attachments] = await Promise.all([
            bridge.models(),
            attachmentsAvailable(),
          ]);
          const hostAllowsFull =
            !bridge.fullAccessAvailable ||
            (allowsFull(device) && (await bridge.fullAccessAvailable()) === true);
          return epoch === generation && current() === device
            ? reply(200, {
                models,
                allowFull: hostAllowsFull && allowsFull(device),
                ...(permissions && { otherModes: !!permissions(device)?.otherModes }),
                ...(attachments && { attachments: true, attachmentChunks: true }),
              })
            : reply(403);
        } catch {
          return reply(503);
        }
      }
      const match = /^\/v1\/projects\/([\da-f-]{36})\/threads$/.exec(path);
      if ((match || path === "/v1/projects") && req.method === "POST") {
        const capability = match ? "createThread" : "createProject";
        const epoch = generation;
        const allowed = () =>
          epoch === generation &&
          current() === device &&
          permissions?.(device)?.[capability] === true;
        if (!allowed()) return reply(403);
        if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
          return reply(415);
        const body = (await req.json().catch(() => null)) as {
          name?: unknown;
          op?: unknown;
        } | null;
        if (
          !body ||
          Object.keys(body).length !== 2 ||
          !isOp(body.op) ||
          typeof body.name !== "string" ||
          !body.name.trim() ||
          body.name.length > 48
        )
          return reply(400);
        if (!allowed()) return reply(403);
        try {
          if (match) {
            if (!bridge.createThread) return reply(503);
            const project = match[1];
            const name = body.name.trim();
            const row = await commit(allowed, (target) =>
              target.createThread!(project, name, digest(device + ":" + body.op)),
            );
            if (!allowed()) return bridge.withCommit ? reply(201) : reply(403);
            // Older desktop bridges acknowledge a create with an empty object.
            if (!row?.id) return reply(201, {});
            return reply(201, {
              thread: shareThread(project, device, row, projectShares(project, device).get(row.id)),
            });
          }
          if (!bridge.createProject) return reply(503);
          const name = body.name.trim();
          const project = await commit(allowed, (target) =>
            target.createProject!(name, digest(device + ":" + body.op)),
          );
          return allowed() ? reply(201, { project }) : reply(bridge.withCommit ? 201 : 403);
        } catch (e) {
          if (!allowed()) return reply(403);
          if (e instanceof MobileCreationError)
            return new Response(null, {
              status: e.status,
              headers: { "Cache-Control": "no-store", "x-codexbun-create-error": e.reason },
            });
          return reply(e instanceof Error && e.message === "rejected" ? 409 : 503);
        }
      }
      if (match || path === "/v1/projects") {
        if (req.method !== "GET") return reply(405);
        const epoch = generation;
        const valid = () =>
          epoch === generation &&
          current() === device &&
          permissions?.(device)?.readProjects !== false;
        if (!valid()) return reply(403);
        const scope = match?.[1] ?? "projects";
        const read = {};
        directoryReads.set(scope, read);
        try {
          if (!match) {
            const before = [...shares.values()];
            const rows = await bridge.projects();
            if (!valid()) return reply(403);
            if (directoryReads.get(scope) !== read) return reply(503);
            const ids = new Set(rows.map((p) => p.id));
            for (const project of directoryReads.keys())
              if (project !== "projects" && !ids.has(project)) directoryReads.delete(project);
            for (const s of before) if (!ids.has(s.project)) revokeShare(s);
            stopRemovedStreams();
            return reply(200, {
              // A preview must not register a share. Only a fresh thread listing grants access.
              projects: rows.map(({ id, name, activities }) => ({
                id,
                name,
                threads: [],
                ...(activities?.length && {
                  activities: activities.map((row) => ({
                    id: shareKey(id, device, row.id),
                    name: row.name,
                    status: row.status,
                    at: row.at,
                  })),
                }),
              })),
              ...(permissions && { permissions: permissions(device) }),
            });
          }
          const project = match[1];
          const before = projectShares(project, device);
          const rows = await bridge.threads(project);
          if (!valid()) return reply(403);
          if (directoryReads.get(scope) !== read) return reply(503);
          const existing = projectShares(project, device);
          const threads = rows.map((t) => {
            before.delete(t.id);
            return shareThread(project, device, t, existing.get(t.id));
          });
          for (const s of before.values()) revokeShare(s);
          stopRemovedStreams();
          return reply(200, { threads });
        } catch (e) {
          if (!valid()) return reply(403);
          if (directoryReads.get(scope) !== read) return reply(503);
          return reply(match && e instanceof Error && e.message === "rejected" ? 404 : 503);
        } finally {
          if (directoryReads.get(scope) === read) directoryReads.delete(scope);
        }
      }
      const m =
        /^\/v1\/threads\/([\da-f-]{36})\/(timeline|history|messages|attachment-chunks|approvals|questions|file-preview|file-search|resource-browse|operations\/([A-Za-z0-9_-]{16,64})|resources\/(apps|skills|plugins))$/.exec(
          path,
        );
      const s = m && shares.get(m[1]);
      if (!m || !s || s.device !== device) return reply(404);
      const authorized = () => {
        if (shares.get(s.key) !== s || current() !== device) return false;
        const read = permissions?.(device)?.readProjects;
        return m[2] === "file-search" ? read === true : read !== false;
      };
      if (!authorized())
        return m[2] === "messages" && req.method === "POST" ? rejectMessage(403) : reply(403);
      try {
        let data: unknown;
        if (m[2] === "attachment-chunks" && req.method === "POST") {
          if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
            return reply(415);
          const part: unknown = await req.json().catch(() => null);
          if (!authorized()) return reply(403);
          const result = uploads.append(s, part);
          return result ? reply(200, result) : reply(400);
        }
        if (m[3] && req.method === "POST") {
          if (!bridge.control) return reply(405);
          if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
            return reply(415);
          const command: unknown = await req.json().catch(() => null);
          if (!isTurnControl(command)) return reply(400);
          const allowed = () =>
            authorized() && (command.action !== "steer" || canSend(device, command.mode));
          if (!allowed()) return reply(403);
          const value = await commit(allowed, (target) =>
            target.control!(s.route, digest(s.key + ":" + m[3]), command),
          );
          if (!bridge.withCommit && !allowed()) return reply(403);
          return value?.accepted === true ? reply(200, value) : reply(409);
        }
        if (m[2] === "questions") {
          if (!bridge.questions) return reply(405);
          const query = new URL(req.url).searchParams;
          const supportsAnswers = query.get("questionVersion") === questionAnswerVersion;
          let answer: MobileQuestionSubmission | undefined;
          if (req.method === "POST") {
            if (!bridge.answerQuestion || !bridge.withCommit) return reply(405);
            if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
              return reply(415);
            const input: unknown = await req.json().catch(() => null);
            if (
              !isMobileQuestionAnswer(input) ||
              (!supportsAnswers &&
                Object.values(input.answers).some((value) => typeof value !== "string"))
            )
              return reply(400);
            answer = input;
          } else if (req.method !== "GET") return reply(405);

          if (!authorized()) return reply(403);
          // Both discovery and submission recheck must use the same negotiated question shape.
          const version = supportsAnswers
            ? questionAnswerVersion
            : query.get("placeholderVersion") === questionPlaceholderVersion
              ? questionPlaceholderVersion
              : undefined;
          const rows: unknown = version
            ? await bridge.questions(s.route, version)
            : await bridge.questions(s.route);
          if (!authorized()) return reply(403);
          if (!Array.isArray(rows)) return reply(503);
          const questions = new Map<string, MobileQuestion>();
          const ids = new Set<string>();
          for (const row of rows) {
            if (!isMobileQuestion(row) || ids.has(row.id)) return reply(503);
            ids.add(row.id);
            const projected = projectMobileQuestion(row, version);
            if (projected) questions.set(row.id, projected);
          }
          if (!answer) {
            return reply(
              200,
              [...questions.values()].filter((q) => canSend(device, q.permissionMode)),
            );
          }

          const { id, answers } = answer;
          const question = questions.get(id);
          if (!question) return reply(409);
          // The mode is bound to this question by the desktop, never supplied by the phone.
          const allowed = () => authorized() && canSend(device, question.permissionMode);
          if (!allowed()) return reply(403);
          if (!matchesQuestionAnswers(question.questions, answers)) return reply(400);
          try {
            // The desktop still rechecks the live question at the point of consumption.
            const result = await bridge.withCommit!(allowed, (target) =>
              target.answerQuestion!(s.route, id, answers),
            );
            return result?.answered === true ? reply(200, { answered: true }) : reply(409);
          } catch (error) {
            if (!allowed()) return reply(403);
            throw error;
          }
        }
        if (m[2] === "approvals") {
          const allowed = () => authorized() && permissions?.(device)?.approveRequests === true;
          if (!allowed()) return reply(403);
          if (req.method === "GET" && bridge.approvals) {
            const rows = await bridge.approvals(s.route, version);
            return allowed()
              ? reply(
                  200,
                  version === undefined
                    ? rows
                    : rows.map((row) =>
                        row.computerApproval
                          ? {
                              ...row,
                              computerApproval: projectComputerApproval(
                                row.computerApproval,
                                version,
                              ),
                            }
                          : row,
                      ),
                )
              : reply(403);
          }
          if (req.method !== "POST" || !bridge.decideApproval) return reply(405);
          if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
            return reply(415);
          const body = (await req.json().catch(() => null)) as {
            id?: unknown;
            decision?: unknown;
            computerApproval?: unknown;
          } | null;
          if (!body || typeof body.id !== "string" || !isOp(body.id)) return reply(400);
          const { id } = body;
          const decision =
            body.decision === "computerApproval"
              ? isWireComputerApprovalAnswer(body.computerApproval, version)
                ? body.computerApproval
                : undefined
              : body.computerApproval === undefined && isMobileApprovalDecision(body.decision)
                ? body.decision
                : undefined;
          if (!decision) return reply(400);
          if (!allowed()) return reply(403);
          const result = await commit(allowed, (target) =>
            target.decideApproval!(s.route, id, decision, version),
          );
          return bridge.withCommit || allowed() ? reply(200, result) : reply(403);
        }
        if (m[2] === "resource-browse" && req.method === "POST" && bridge.resourceBrowse) {
          const epoch = generation;
          const allowed = () =>
            authorized() && epoch === generation && permissions?.(device)?.readProjects !== false;
          if (!allowed()) return reply(403);
          if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
            return reply(415);
          const input: unknown = await req.json().catch(() => null);
          if (!isResourceBrowseRequest(input)) return reply(400);
          if (
            input.handle.length === 48 &&
            ![s.key, "global"].some(
              (scope) =>
                (resourceGrants.get(device + ":" + scope + ":" + input.handle) ?? 0) > Date.now(),
            )
          )
            return reply(404);
          if (!allowed()) return reply(403);
          try {
            const value = await bridge.resourceBrowse(s.route, input);
            return allowed() ? reply(200, value) : reply(403);
          } catch (error) {
            return !allowed()
              ? reply(403)
              : reply(error instanceof Error && error.message === "rejected" ? 409 : 503);
          }
        } else if (m[2] === "file-search" && req.method === "POST" && bridge.fileSearch) {
          if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
            return reply(415);
          const input: unknown = await req.json().catch(() => null);
          const query = input && typeof input === "object" && "query" in input ? input.query : null;
          if (!isFileSearchQuery(query)) return reply(400);
          if (!authorized()) return reply(403);
          data = await fileSearch(s, query);
        } else if (m[2] === "file-preview" && req.method === "POST" && bridge.filePreview) {
          if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
            return reply(415);
          const input = await req.json().catch(() => null);
          if (!isMobileFileLink(input)) return reply(400);
          if (!authorized()) return reply(403);
          data = await bridge.filePreview(s.route, input.ticket, input.href);
        } else if (m[4] && req.method === "GET" && bridge.resources) {
          const allowed = () => authorized() && permissions?.(device)?.readProjects !== false;
          if (!allowed()) return reply(403);
          const catalog = await bridge.resources(s.route, m[4] as ResourceKind);
          if (!allowed()) return reply(403);
          rememberResources(catalog, device, s.key);
          data = catalog;
        } else if (m[2] === "timeline" && req.method === "GET" && bridge.timeline) {
          const before = new URL(req.url).searchParams.get("before") ?? undefined;
          const timeline = await bridge.timeline(
            s.route,
            before,
            ...(version === undefined ? [] : [version]),
          );
          data = { ...timeline, lines: projectComputerApprovalTimeline(timeline.lines, version) };
        } else if (m[2] === "history" && req.method === "GET") data = await bridge.history(s.route);
        else if (m[3] && req.method === "GET")
          data = projectComputerApprovalProgress(
            await bridge.progress(
              s.route,
              digest(s.key + ":" + m[3]),
              ...(version === undefined ? [] : [version]),
            ),
            version,
          );
        else if (m[2] === "messages" && req.method === "POST") {
          if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
            return rejectMessage(415);
          const b = (await req.json().catch(() => null)) as {
            op?: unknown;
            text?: unknown;
            options?: unknown;
            uploadId?: unknown;
          } | null;
          if (b && b.uploadId !== undefined) {
            if (
              !isOp(b.op) ||
              !isChatOptions(b.options) ||
              b.options.attachments !== undefined ||
              !authorized()
            )
              return rejectMessage(400);
            const attachments = uploads.take(s, b.op, b.uploadId);
            if (!attachments) return rejectMessage(400);
            b.options = { ...b.options, attachments };
            delete b.uploadId;
          }
          if (
            !isOp(b?.op) ||
            Object.keys(b).some((k) => !["op", "text", "options"].includes(k)) ||
            (b.options !== undefined && !isChatOptions(b.options)) ||
            !isChatSubmission(b.text, b.options)
          )
            return rejectMessage(400);
          if (!canSend(device, b.options?.permissionMode) || !authorized())
            return rejectMessage(403);
          if (b.options?.attachments && !(await attachmentsAvailable())) return rejectMessage(400);
          if (!canSend(device, b.options?.permissionMode) || !authorized())
            return rejectMessage(403);
          const op = digest(s.key + ":" + b.op);
          const { text, options } = b;
          const progress = await commit(
            () => authorized() && canSend(device, options?.permissionMode),
            (target) =>
              version !== undefined
                ? target.send(s.route, op, text, options, version)
                : options
                  ? target.send(s.route, op, text, options)
                  : target.send(s.route, op, text),
          );
          data = projectComputerApprovalProgress(progress, version);
          if (bridge.withCommit && !authorized())
            return reply(202, { status: "pending", reply: "" });
        } else return reply(405);
        return authorized() ? reply(200, data) : reply(403);
      } catch (e) {
        return authorized()
          ? reply(e instanceof Error && e.message === "rejected" ? 409 : 503)
          : reply(403);
      }
    },
  };
}
