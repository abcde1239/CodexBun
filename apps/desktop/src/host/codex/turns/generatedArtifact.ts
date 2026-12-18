import { createHash } from "node:crypto";
import { isAbsolute, normalize, sep } from "node:path";
import { crc32, inflateSync } from "node:zlib";
import type { GeneratedArtifactEvent } from "@shared/conversation/conversation.ts";
import type { createComputerApprovalReceipts } from "./computerApprovalReceipts.ts";
import type { AnsweredQuestionReceipts } from "./answeredQuestionReceipts.ts";

const maxBytes = 4 * 1024 * 1024;
const maxEncoded = 4 * Math.ceil(maxBytes / 3);
const maxBatchEncoded = 8 * 1024 * 1024;
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
const base64 = /^[A-Za-z0-9+/]+={0,2}$/;
const smallAncillary = new Set(["sRGB", "gAMA", "cHRM", "pHYs", "sBIT", "bKGD", "tIME", "tRNS"]);
const badPath = /[\p{Cc}\p{Cf}]/u;

export type GeneratedArtifact = { event: GeneratedArtifactEvent; digest: string };
export type ArtifactReceipts = {
  answeredQuestions?: AnsweredQuestionReceipts;
  computerApprovals?: ReturnType<typeof createComputerApprovalReceipts>;
  remember(workspace: string, artifact: GeneratedArtifact): boolean;
  matches(workspace: string, artifact: GeneratedArtifact): boolean;
};

/** Bounds the decoded media accepted for one live turn or one history response. */
export function artifactBudget() {
  let count = 0;
  let remaining = maxBatchEncoded;
  return {
    allows(length: number) {
      return count < 8 && length <= remaining;
    },
    consume(length: number) {
      count++;
      remaining -= length;
    },
  };
}

function pngDimensions(bytes: Buffer) {
  if (bytes.length < 57 || !bytes.subarray(0, 8).equals(pngSignature)) return;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width > 4096 || height > 4096 || width * height > 8_388_608) return;
  const imageData: Buffer[] = [];
  let seenData = false;
  let afterData = false;
  let palette = false;
  let color = -1;
  let rowBytes = 0;
  for (let offset = 8, chunks = 0; offset + 12 <= bytes.length && chunks < 2048; chunks++) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + 12 + size;
    if (end > bytes.length) return;
    const kind = bytes.toString("latin1", offset + 4, offset + 8);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(kind)) return;
    if (bytes.readUInt32BE(end - 4) !== crc32(bytes.subarray(offset + 4, end - 4))) return;
    if (offset === 8) {
      if (kind !== "IHDR" || size !== 13) return;
      const depth = bytes[24];
      color = bytes[25];
      const validDepths: Record<number, number[]> = {
        0: [1, 2, 4, 8],
        2: [8],
        3: [1, 2, 4, 8],
        4: [8],
        6: [8],
      };
      // Accept a static, non-interlaced raster of up to eight bits per channel.
      if (!validDepths[color]?.includes(depth) || bytes[26] || bytes[27] || bytes[28]) return;
      const channels = [1, 0, 3, 1, 2, 0, 4][color];
      rowBytes = 1 + Math.ceil((width * channels * depth) / 8);
    } else if (kind === "PLTE") {
      if (seenData || palette || color === 0 || color === 4 || !size || size > 768 || size % 3)
        return;
      palette = true;
    } else if (kind === "IDAT") {
      if (afterData || (color === 3 && !palette)) return;
      if (size) {
        seenData = true;
        imageData.push(bytes.subarray(offset + 8, end - 4));
      }
    } else if (kind === "IEND") {
      if (!seenData || size !== 0 || end !== bytes.length) return;
      try {
        const expected = rowBytes * height;
        const raster = inflateSync(Buffer.concat(imageData), { maxOutputLength: expected });
        if (raster.length !== expected) return;
        for (let row = 0; row < raster.length; row += rowBytes) if (raster[row] > 4) return;
      } catch {
        return;
      }
      return { width, height };
    } else {
      // Exclude animated PNG, compressed metadata and arbitrary attachment chunks.
      if (!smallAncillary.has(kind) || size > 256) return;
      if (seenData) afterData = true;
    }
    offset = end;
  }
}

const validId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 256 &&
  value === value.trim() &&
  !badPath.test(value);
const producerSegment = (id: string) => id.replace(/[^a-zA-Z0-9_-]/gu, "_");

/** Interpret only the pinned built-in producer's inline variant. Its save path is metadata, never dereferenced. */
export function readGeneratedArtifact(
  raw: unknown,
  threadId: string,
  turnId: string,
  budget: ReturnType<typeof artifactBudget>,
): GeneratedArtifact | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const { type, status, id, savedPath, result, failure } = raw as Record<string, unknown>;
  if (
    type !== "imageGeneration" ||
    status !== "completed" ||
    !validId(id) ||
    !validId(threadId) ||
    !validId(turnId) ||
    (failure !== null && failure !== undefined) ||
    "fileId" in raw ||
    typeof result !== "string" ||
    result.length < 4 ||
    result.length > maxEncoded ||
    result.length % 4 ||
    !budget.allows(result.length) ||
    typeof savedPath !== "string" ||
    savedPath.length > 4096 ||
    badPath.test(savedPath) ||
    !isAbsolute(savedPath) ||
    normalize(savedPath) !== savedPath
  )
    return;
  const filename = `${producerSegment(id)}.png`;
  if (
    !savedPath.endsWith(`${sep}generated_images${sep}${producerSegment(threadId)}${sep}${filename}`)
  )
    return;
  // Charge the batch before base64 decoding and chunk validation, including rejected candidates.
  budget.consume(result.length);
  if (!base64.test(result)) return;
  const bytes = Buffer.from(result, "base64");
  if (bytes.length > maxBytes || bytes.toString("base64") !== result) return;
  const dimensions = pngDimensions(bytes);
  if (!dimensions) return;
  return {
    event: {
      type: "generatedArtifact",
      threadId,
      turnId,
      itemId: id,
      filename,
      base64: result,
      ...dimensions,
    },
    digest: createHash("sha256").update(bytes).digest("hex"),
  };
}
