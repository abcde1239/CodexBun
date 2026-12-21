import { utimes, mkdir } from "node:fs/promises";
import { createQueueJournal } from "@host/workspace/turns/queueJournal";
import { test, expect } from "vite-plus/test";
import { mkdtemp, readFile, rm, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAttachmentWriter, copyUpload } from "@host/platform/files/attachmentSpool";
import { chunkBytes, validateFileAttachments } from "@shared/composer/attachmentInput";

test("chunk ownership, cancellation and verified recovery from a compact snapshot", async () => {
  const root = await mkdtemp(join(tmpdir(), "attachment-test-"));
  try {
    const write = createAttachmentWriter(root);
    const size = chunkBytes * 12 + 1;
    const bytes = Buffer.alloc(size, 33);
    const first = { size, offset: 0, chunk: bytes.subarray(0, chunkBytes).toString("base64") };
    const partial = await write(first);
    await expect(write({ ...first, id: partial.id })).rejects.toThrow();
    await expect(createAttachmentWriter(root)({ ...first, ...partial })).rejects.toThrow();
    await write({ ...first, ...partial, cancel: true });
    expect(await readdir(root)).toEqual([]);
    let ack = await write(first);
    while (ack.offset < size) {
      ack = await write({
        id: ack.id,
        size,
        offset: ack.offset,
        chunk: bytes.subarray(ack.offset, ack.offset + chunkBytes).toString("base64"),
      });
    }
    const wire = JSON.stringify([
      {
        name: "file.bin",
        mimeType: "application/octet-stream",
        base64: "",
        upload: { id: ack.id, size, digest: ack.digest },
      },
    ]);
    expect(wire.length).toBeLessThan(300);
    const ref = validateFileAttachments(JSON.parse(wire))[0].upload!;
    await copyUpload(ref, join(root, "out"), root);
    expect((await readFile(join(root, "out"))).equals(bytes)).toBe(true);
    await writeFile(join(root, ref.id), Buffer.alloc(size));
    await expect(copyUpload(ref, join(root, "bad"), root)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("expiry skips live queue references until the journal releases them", async () => {
  const home = await mkdtemp(join(tmpdir(), "staged-queue-"));
  try {
    const root = join(home, "attachment-spool");
    await mkdir(root);
    const id = "a".repeat(32);
    const file = join(root, id);
    await writeFile(file, "old");
    await utimes(file, 1, 1);
    const journal = createQueueJournal(join(home, "queue-journal"));
    const origin = {
      workspacePath: home,
      threadId: "thread",
      turnId: "turn",
      requestId: "request",
    };
    journal.put({
      id: "row",
      origin,
      text: "file",
      images: [],
      attachments: [
        {
          name: "file.bin",
          mimeType: "application/octet-stream",
          base64: "",
          upload: { id, size: chunkBytes + 1, digest: "b".repeat(64) },
        },
      ],
    });
    const write = createAttachmentWriter(root);
    const first = {
      offset: 0,
      size: chunkBytes + 1,
      chunk: Buffer.alloc(chunkBytes).toString("base64"),
    };
    for (const pinned of [true, false]) {
      if (!pinned) journal.remove(home, "thread", "row");
      const ack = await write(first);
      await write({ ...first, ...ack, cancel: true });
      expect(await readdir(root)).toEqual(pinned ? [id] : []);
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
test("a cancelled draft cannot unlink an upload owned by a queued message", async () => {
  const home = await mkdtemp(join(tmpdir(), "draft-pins-"));
  try {
    const root = join(home, "attachment-spool");
    const write = createAttachmentWriter(root);
    const size = chunkBytes + 1;
    const first = await write({
      size,
      offset: 0,
      chunk: Buffer.alloc(chunkBytes).toString("base64"),
    });
    const ack = await write({ ...first, size, chunk: "YQ==" });
    const upload = { id: ack.id, size, digest: ack.digest! };
    const journal = createQueueJournal(join(home, "queue-journal"));
    journal.put({
      id: "row",
      origin: { workspacePath: home, threadId: "thread", turnId: "turn", requestId: "request" },
      text: "file",
      images: [],
      attachments: [{ name: "data.bin", mimeType: "application/octet-stream", base64: "", upload }],
    });
    const cancel = { id: ack.id, offset: size, size, chunk: "", cancel: true };
    await write(cancel);
    await createAttachmentWriter(root)(cancel);
    await copyUpload(upload, join(home, "copy"), root);
    expect((await readFile(join(home, "copy"))).length).toBe(size);
    journal.remove(home, "thread", "row");
    await write(cancel);
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
