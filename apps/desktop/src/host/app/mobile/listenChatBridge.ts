import { preferredComputerApprovalVersion } from "@codexbun/mobile-protocol/computerApproval";
import { timingSafeEqual } from "node:crypto";
import {
  MobileCreationError,
  mobileChatRequestMaxBytes,
  projectComputerApprovalProgress,
  projectComputerApprovalTimeline,
  type Progress,
  type ThreadTimeline,
} from "@codexbun/mobile-protocol/chats";
import { IncompleteDirectory, type MobileChatBridge } from "./chatBridge.ts";

export function listenChatBridge(
  key: string | undefined,
  bridge: MobileChatBridge,
  port = 8791,
  consumeCommit?: (ticket: string) => Promise<void>,
) {
  if (!key || !/^[a-f\d]{64}$/i.test(key)) return;
  try {
    return Bun.serve({
      hostname: "127.0.0.1",
      port,
      maxRequestBodySize: mobileChatRequestMaxBytes,
      async fetch(req, srv) {
        const auth = Buffer.from(req.headers.get("authorization") ?? ""),
          wanted = Buffer.from("Bearer " + key);
        if (
          req.method !== "POST" ||
          new URL(req.url).pathname !== "/chat" ||
          req.headers.has("origin") ||
          auth.length !== wanted.length ||
          !timingSafeEqual(auth, wanted)
        )
          return new Response(null, { status: 403 });
        try {
          const body: unknown = await req.json();
          if (
            !body ||
            typeof body !== "object" ||
            !("action" in body) ||
            typeof body.action !== "string"
          )
            return new Response(null, { status: 409 });
          const input = body as Record<string, unknown> & { action: string };
          const version = preferredComputerApprovalVersion(
            input.computerApprovalVersion,
            input.computerApprovalSessionVersion,
          );
          if (input.action === "stream") {
            srv.timeout(req, 0);
            return bridge.stream(input.route, input.op, req.signal, version);
          }
          if (["models", "resources", "resourceBrowse"].includes(input.action))
            srv.timeout(req, 35);
          else if (["history", "timeline", "threads", "createThread"].includes(input.action))
            srv.timeout(req, 15);
          if (input.action === "resources" && input.route === undefined) {
            return bridge.dispatch(input).then(
              (value) => Response.json(value),
              () => new Response(null, { status: 503 }),
            );
          }
          let commit: (() => Promise<void>) | undefined;
          if (
            consumeCommit &&
            [
              "send",
              "control",
              "decideApproval",
              "answerQuestion",
              "createProject",
              "createThread",
            ].includes(input.action)
          ) {
            const ticket: unknown = input.ticket;
            if (typeof ticket !== "string" || !/^[\da-f-]{36}$/.test(ticket))
              return new Response(null, { status: 409 });
            commit = () => consumeCommit(ticket);
          }
          const headers = new Headers({ "Cache-Control": "no-store" });
          let value = await bridge.dispatch(input, commit, () =>
            headers.set("x-codexbun-replayed", "1"),
          );
          if (input.action === "timeline") {
            const timeline = value as ThreadTimeline;
            value = {
              ...timeline,
              lines: projectComputerApprovalTimeline(timeline.lines, version),
            };
          } else if (input.action === "progress" || input.action === "send") {
            value = projectComputerApprovalProgress(value as Progress, version);
          }
          return Response.json(value, { headers });
        } catch (error) {
          if (error instanceof IncompleteDirectory) return new Response(null, { status: 503 });
          if (error instanceof MobileCreationError)
            return new Response(null, {
              status: error.status,
              headers: { "x-codexbun-create-error": error.reason },
            });
          return new Response(null, { status: 409 });
        }
      },
    });
  } catch {
    console.warn("Mobile chat bridge unavailable; continuing without mobile chat.");
  }
}
