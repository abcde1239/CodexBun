import {
  attachmentChunkChars,
  mobileChatRequestMaxBytes,
  isOp,
  isMobileChatAttachments,
} from "@codexbun/mobile-protocol/chats";

// Transient, share-scoped staging. Only /messages can consume a completed upload.
export function attachmentChunks() {
  type Upload = {
    owner: object;
    op: string;
    parts: string[];
    length: number;
    timer: ReturnType<typeof setTimeout>;
  };
  const active = new Map<string, Upload>();
  function remove(id: string) {
    const item = active.get(id);
    if (item) {
      clearTimeout(item.timer);
      active.delete(id);
    }
  }
  return {
    release(owner: object) {
      for (const [id, item] of active) if (item.owner === owner) remove(id);
    },
    clear() {
      for (const id of active.keys()) remove(id);
    },
    append(owner: object, value: unknown) {
      if (!value || typeof value !== "object") return;
      const { op, offset, chunk, id, cancel } = value as Record<string, unknown>;
      if (cancel === true && typeof id === "string") {
        const item = active.get(id);
        if (!item || item.owner !== owner || item.op !== op) return;
        remove(id);
        return { id, offset: 0 };
      }
      if (
        !isOp(op) ||
        typeof chunk !== "string" ||
        !chunk.length ||
        chunk.length > attachmentChunkChars ||
        !Number.isSafeInteger(offset)
      )
        return;
      const key = id === undefined ? crypto.randomUUID() : id;
      if (typeof key !== "string") return;
      if (id === undefined) {
        if (offset !== 0) return;
        for (const [priorId, prior] of active)
          if (prior.owner === owner && prior.op === op) remove(priorId);
        if (active.size >= 2) return;
        const timer = setTimeout(() => remove(key), 120000);
        timer.unref?.();
        active.set(key, { owner, op, parts: [], length: 0, timer });
      }
      const item = active.get(key);
      if (
        !item ||
        item.owner !== owner ||
        item.op !== op ||
        item.length !== offset ||
        item.length + chunk.length > mobileChatRequestMaxBytes ||
        item.parts.length >= Math.ceil(mobileChatRequestMaxBytes / attachmentChunkChars) + 2
      )
        return;
      item.timer.refresh?.();
      item.parts.push(chunk);
      item.length += chunk.length;
      return { id: key, offset: item.length };
    },
    take(owner: object, op: string, id: unknown) {
      if (typeof id !== "string") return;
      const item = active.get(id);
      if (!item || item.owner !== owner || item.op !== op) return;
      remove(id);
      try {
        const files: unknown = JSON.parse(item.parts.join(""));
        return isMobileChatAttachments(files) ? files : undefined;
      } catch {
        return;
      }
    },
  };
}
