import type { SteerTurn } from "@shared/conversation/conversation.ts";
import { validateImageInputs } from "@shared/composer/imageInput.ts";
import { validateFileAttachments } from "@shared/composer/attachmentInput.ts";
import type { openAppServer } from "../client/appServer.ts";
import type { SendPolicy } from "../threads/threadPolicy.ts";
import { stageComposerAttachments } from "./composerAttachments.ts";
import { messageInput } from "./messageInput.ts";
import { assertFullAccessAvailable } from "./permissionAdapter.ts";

type SteeringTurn = {
  id?: string;
  nextFileAttachmentIndex?: number;
  interrupt?: Promise<void>;
  steering?: AbortController;
  hasImages: boolean;
  hasFiles: boolean;
};

export function createTurnSteering({
  request,
  currentTurn,
  disconnected,
  persistentReview,
  threadId,
  cwd,
  attachmentDirectory,
  mode,
  fullAccessAvailable,
  rememberImages,
}: {
  request: Awaited<ReturnType<typeof openAppServer>>["request"];
  currentTurn: () => SteeringTurn | undefined;
  disconnected: () => Error | undefined;
  persistentReview: boolean;
  threadId: string;
  cwd: string;
  attachmentDirectory?: string;
  mode: SendPolicy;
  fullAccessAvailable?: () => boolean;
  rememberImages?: (images: string[]) => void;
}) {
  return async function steerTurn(
    target: Pick<SteerTurn, "threadId" | "turnId" | "text" | "images" | "attachments">,
  ) {
    const turn = currentTurn();
    const turnId = turn?.id;
    if (
      persistentReview ||
      disconnected() ||
      !turn ||
      !turnId ||
      target?.threadId !== threadId ||
      target.turnId !== turnId ||
      turn.interrupt ||
      turn.steering
    )
      throw new Error("当前回合无法接收引导消息。");
    const images = validateImageInputs(target.images);
    const attachments = validateFileAttachments(target.attachments);
    if (
      typeof target.text !== "string" ||
      (!target.text.trim() && !images.length && !attachments.length)
    )
      throw new Error("引导消息必须包含文字、图片或文件。");
    assertFullAccessAvailable(mode, fullAccessAvailable);
    const steering = new AbortController();
    turn.steering = steering;
    try {
      const staged = attachments.length
        ? await stageComposerAttachments(attachmentDirectory, cwd, threadId, attachments)
        : undefined;
      try {
        if (steering.signal.aborted || currentTurn() !== turn || disconnected() || turn.interrupt)
          throw new Error("当前回合已结束，引导消息未发送。");
        // Another window can revoke full access while attachments are being prepared.
        if (staged) assertFullAccessAvailable(mode, fullAccessAvailable);
      } catch (error) {
        await staged?.discard();
        throw error;
      }
      const message = staged?.append(target.text, []) ?? { text: target.text, textElements: [] };
      turn.hasImages ||= images.length > 0;
      turn.hasFiles ||= attachments.length > 0;
      try {
        const result = await request(
          "turn/steer",
          {
            threadId,
            expectedTurnId: turnId,
            input: messageInput(message.text, images, message.textElements),
          },
          // Abandon only the local wait before the normal desktop RPC deadline.
          AbortSignal.any([steering.signal, AbortSignal.timeout(4_000)]),
        );
        if (result?.turnId !== turnId) throw new Error("Mismatched turn/steer receipt");
        if (currentTurn() === turn && images.length) rememberImages?.(images);
        if (!staged) return { turnId };
        // Like restored history, count all files across user messages in this turn.
        const firstIndex = turn.nextFileAttachmentIndex;
        if (firstIndex !== undefined)
          turn.nextFileAttachmentIndex = firstIndex + staged.preparedFiles.length;
        return {
          turnId,
          fileAttachments: staged.preparedFiles.map((file) =>
            firstIndex === undefined
              ? { ...file, historyIndexUnconfirmed: true as const }
              : { ...file, index: firstIndex + file.index },
          ),
        };
      } catch {
        // This batch might already be in history. Do not guess the offset of later files.
        if (staged) turn.nextFileAttachmentIndex = undefined;
        // The engine may include submitted input in an error. Do not forward it or retry.
        throw new Error("未能确认引导消息已送达，请先核对当前回复。");
      }
    } finally {
      if (turn.steering === steering) turn.steering = undefined;
    }
  };
}
