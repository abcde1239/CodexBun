import { createHash } from "node:crypto";
export function composerAttachmentOwner(cwd: string, threadId: string) {
  return createHash("sha256")
    .update(JSON.stringify([cwd, threadId]))
    .digest("hex");
}
