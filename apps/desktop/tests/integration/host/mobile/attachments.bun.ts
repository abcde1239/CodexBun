import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isProgress,
  sendNotDispatched,
  sendRejectionHeader,
  type MobileFileLink,
  type ThreadTimeline,
} from "@codexbun/mobile-protocol/chats";
import type {
  DesktopConversationEvent,
  RestoredTurn,
  SubmitMessage,
} from "@shared/conversation/conversation.ts";
import { operationCommits } from "../../../../../mobile-server/src/desktop/operationCommits.ts";
import { localBridge } from "../../../../../mobile-server/src/desktop/loopback.ts";
import { sharedChats } from "../../../../../mobile-server/src/chats/shares.ts";
import { serveChats } from "../../../../../mobile-server/src/phone/socket.ts";
import { pairingApi } from "../../../../../mobile-server/src/phone/http.ts";
import { digest, pairing } from "../../../../../mobile-server/src/pairing/session.ts";
import { chatBridge } from "../../../../src/host/app/mobile/chatBridge.ts";
import { listenChatBridge } from "../../../../src/host/app/mobile/listenChatBridge.ts";
import { readHistory } from "../../../../src/host/codex/threads/history.ts";
import { stageComposerAttachments } from "../../../../src/host/codex/turns/composerAttachments.ts";

const workspacePath = "/private/workspace";
const threadId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const otherThread = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const turnId = "active-turn";
const bearer = "a".repeat(43);
const secondBearer = "b".repeat(43);
const key = "c".repeat(64);
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=";
const imageUrl = `data:image/png;base64,${png}`;
const image = { name: "sketch.png", mimeType: "image/png", base64: png };
const mixedText = "  原样🙂  \n\n  keep  these spaces  ";
const file = {
  name: "notes.md",
  mimeType: "text/markdown",
  base64: Buffer.alloc(24_000, "a").toString("base64"),
};
const textContents = "有界预览\nsecond line";
const textFile = {
  name: "preview.txt",
  mimeType: "text/plain",
  base64: Buffer.from(textContents).toString("base64"),
};
const mixedFileText = "\uFEFF混合消息的文件内容";
const mixedFile = { ...textFile, base64: Buffer.from(mixedFileText).toString("base64") };
const unknownFile = { ...textFile, name: "other.dat", mimeType: "application/octet-stream" };
const threads = [
  { id: threadId, title: "Main" },
  { id: otherThread, title: "Other" },
];
const artifact = {
  type: "generatedArtifact",
  threadId,
  turnId,
  itemId: "image-tool",
  filename: "generated.png",
  base64: png,
  width: 1,
  height: 1,
} as const;

let current: string | undefined = digest(bearer);
let saved = true;
let archived = false;
let historyReads = 0;
let beforeRead: (() => Promise<void>) | undefined;
let onRouteRead: (() => void) | undefined;
let newer: RestoredTurn[] = [];
let changedImageName: string | undefined;
let changedFileText: string | undefined;
const storage = await mkdtemp(join(tmpdir(), "codexbun-mobile-attachment-receipts-"));
const staged: { input: SubmitMessage; commit: () => Promise<void> }[] = [];
const notices: DesktopConversationEvent[] = [];
const commits = operationCommits();
const createBridge = () =>
  chatBridge(
    {
      getProjectThreads: async () => ({ threads }),
      submitMessage(input, origin, commit) {
        assert.equal(origin, "mobile");
        assert.ok(commit);
        staged.push({ input, commit });
      },
    },
    {
      savedPaths: () => {
        onRouteRead?.();
        return saved ? [workspacePath] : [];
      },
      projectThreads: () => ({
        activeThreadId: threadId,
        threads,
        ...(archived && { overrides: [{ id: threadId, archivedTitle: "Main" }] }),
      }),
    },
    (notice) => notices.push(notice),
    undefined,
    async (_workspace, _binary, signal, id) => {
      historyReads++;
      await beforeRead?.();
      signal.throwIfAborted();
      if (id !== threadId) return [];
      const directory = await mkdtemp(join(tmpdir(), "codexbun-mobile-attachments-"));
      try {
        const mixedInput = staged[0]?.input;
        assert.ok(mixedInput?.attachments?.length && mixedInput.images?.length);
        const mixed = await stageComposerAttachments(
          directory,
          workspacePath,
          threadId,
          mixedInput.attachments,
        );
        assert.ok(mixed);
        const mixedPrompt = mixed.append(mixedInput.text, []);
        const batch = await stageComposerAttachments(directory, workspacePath, threadId, [
          file,
          changedFileText === undefined
            ? textFile
            : { ...textFile, base64: Buffer.from(changedFileText).toString("base64") },
          unknownFile,
        ]);
        assert.ok(batch);
        const { text, textElements } = batch.append("second", []);
        const standalone = batch.append("", []);
        const [turn] = readHistory(id, [
          {
            id: turnId,
            status: "completed",
            items: [
              {
                id: "mixed-input",
                type: "userMessage",
                content: [
                  { type: "text", text: mixedPrompt.text, text_elements: mixedPrompt.textElements },
                  { type: "image", url: mixedInput.images[0] },
                ],
              },
              {
                id: "second-prompt",
                type: "userMessage",
                content: [
                  { type: "text", text, text_elements: textElements },
                  { type: "localImage", path: "/other/private/not-shared.png" },
                ],
              },
              {
                id: "only-files",
                type: "userMessage",
                content: [
                  { type: "text", text: standalone.text, text_elements: standalone.textElements },
                ],
              },
            ],
          },
        ]);
        turn.events.push(artifact);
        if (changedImageName && turn.imageAttachments?.[0])
          turn.imageAttachments[0].name = changedImageName;
        return [turn, ...newer];
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
    async () => [],
    undefined,
    undefined,
    join(storage, "operations.sqlite"),
  );
let bridge = createBridge();
const listen = (port: number) =>
  listenChatBridge(key, bridge, port, async (ticket) => {
    if (!commits.consume(ticket)) throw Error("rejected");
  })!;
let desktop = listen(0);
const chats = sharedChats(() => current, localBridge(key, desktop.port, commits));
const origin = "https://example.test";
const session = pairing("Test PC", origin, {
  get: () => current,
  set: (grant) => {
    current = grant;
  },
  clear: () => {
    current = undefined;
  },
});
const relay = serveChats(
  0,
  origin,
  chats,
  pairingApi(
    session,
    () => {},
    Date.now,
    (req, token) => chats.http(req, token),
  ),
);
const request = (path: string, body?: object, token = bearer) =>
  fetch(`${relay.url.origin}/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });

try {
  assert.equal(
    ((await (await request("catalog")).json()) as { attachments: boolean }).attachments,
    true,
  );
  const { projects } = (await (await request("projects")).json()) as { projects: { id: string }[] };
  const { threads: routes } = (await (
    await request(`projects/${projects[0].id}/threads`)
  ).json()) as { threads: { id: string }[] };
  const [route, other] = routes.map(({ id }) => `threads/${id}`);
  const send = (body: object) => request(`${route}/messages`, body);
  const op = crypto.randomUUID();
  const payload = { op, text: mixedText, options: { attachments: [image, mixedFile] } };

  const unauthorized = await fetch(`${desktop.url.origin}/chat`, {
    method: "POST",
    body: JSON.stringify({ action: "attachmentsAvailable" }),
  });
  assert.equal(unauthorized.status, 403);
  assert.equal((await request(`${route}/messages`, payload, secondBearer)).status, 403);
  assert.equal((await send(payload)).status, 200);
  assert.equal(staged.length, 1);
  assert.deepEqual(staged[0].input.images, [imageUrl]);
  assert.deepEqual(staged[0].input.attachments, [mixedFile]);
  assert.equal(staged[0].input.text, mixedText);
  assert.deepEqual(notices[0].event, {
    type: "mobileInput",
    threadId,
    text: mixedText,
    imageAttachments: [{ name: image.name, index: 0, url: imageUrl }],
    fileAttachments: [{ name: mixedFile.name, index: 0 }],
  });
  await staged[0].commit();
  assert.equal((await send(payload)).status, 200);
  assert.equal(
    (
      await send({
        ...payload,
        options: { attachments: [image, { ...mixedFile, base64: "Yg==" }] },
      })
    ).status,
    409,
  );
  assert.equal(staged.length, 1);

  const invalid = await send({
    ...payload,
    op: crypto.randomUUID(),
    options: { attachments: [{ ...image, base64: "Yg==" }] },
  });
  assert.equal(invalid.status, 200);
  assert.deepEqual(await invalid.json(), { status: "failed", reply: "", submissionRejected: true });
  assert.equal(staged.length, 1);

  const rejectedOp = crypto.randomUUID();
  assert.equal(
    (
      await send({
        ...payload,
        op: rejectedOp,
        text: "",
        options: { attachments: [file] },
      })
    ).status,
    200,
  );
  assert.equal(staged.length, 2);
  assert.deepEqual(staged[1].input.attachments, [file]);
  assert.equal(staged[1].input.images, undefined);
  current = undefined;
  await assert.rejects(staged[1].commit());
  current = digest(bearer);
  const rejected = await (await request(`${route}/operations/${rejectedOp}`)).json();
  assert.deepEqual(rejected, {
    status: "failed",
    reply: "",
    submissionRejected: true,
    failureReason: "permission-changed",
  });

  const active = { workspacePath, requestId: staged[0].input.requestId };
  bridge.observe({ ...active, event: { type: "turn", threadId, turnId } });
  bridge.observe({ ...active, event: artifact });
  const live = await (await request(`${route}/operations/${op}`)).json();
  assert.ok(isProgress(live));
  assert.equal(live.reply, "");
  assert.equal(live.timeline?.length, 1);
  assert.doesNotMatch(JSON.stringify(live), /base64|private\/workspace/);

  const history = (await (await request(`${route}/timeline`)).json()) as ThreadTimeline;
  assert.doesNotMatch(
    JSON.stringify(history),
    /base64|other\/private|codexbun-mobile-attachments-/,
  );
  assert.ok(!JSON.stringify(history).includes("有界预览"));
  const [first, second, standalone, reply] = history.lines;
  assert.ok(
    first?.role === "user" &&
      second?.role === "user" &&
      standalone?.role === "user" &&
      reply?.role === "assistant",
  );
  assert.equal(first.text, mixedText);
  assert.deepEqual(
    first.attachments?.map(({ mimeType }) => mimeType),
    ["image/png", "text/plain"],
  );
  const mixedFilePreview = first.attachments?.[1].preview;
  assert.ok(mixedFilePreview);
  assert.equal(first.attachments?.[1].name, mixedFile.name);
  assert.equal(first.attachments?.[1].bytes, Buffer.byteLength(mixedFileText));
  assert.equal(second.text, "second");
  assert.equal(standalone.text, "");
  assert.deepEqual(standalone.attachments, second.attachments?.slice(1));
  const textPreview = second.attachments?.[2].preview;
  assert.ok(textPreview);
  assert.deepEqual(second.attachments, [
    { name: "not-shared.png", mimeType: "application/octet-stream" },
    {
      name: "notes.md",
      mimeType: "application/octet-stream",
      preparation: { kind: "reference" },
    },
    {
      name: "preview.txt",
      mimeType: "text/plain",
      bytes: Buffer.byteLength(textContents),
      preview: textPreview,
      preparation: { kind: "body" },
    },
    { name: "other.dat", mimeType: "application/octet-stream", preparation: { kind: "body" } },
  ]);
  const preview = first.attachments?.[0].preview;
  const generated = reply.attachments?.[0].preview;
  assert.ok(preview && generated);
  assert.equal(first.attachments?.[0].bytes, Buffer.from(png, "base64").length);
  const previewRequest = (target: string, link: MobileFileLink, token?: string) =>
    request(`${target}/file-preview`, link, token);
  const cachedReads = historyReads;
  assert.equal((await previewRequest(other, preview)).status, 409);
  assert.equal((await previewRequest(other, textPreview)).status, 409);
  assert.equal((await previewRequest(route, { ...preview, href: `${preview.href}x` })).status, 409);
  assert.equal((await previewRequest(route, preview, secondBearer)).status, 403);
  assert.deepEqual(await (await previewRequest(route, preview)).json(), {
    imageUrl,
    relativePath: "附件 1",
  });
  assert.deepEqual(await (await previewRequest(route, generated)).json(), {
    imageUrl,
    relativePath: "generated.png",
  });
  assert.deepEqual(await (await previewRequest(route, textPreview)).json(), {
    text: textContents,
    relativePath: "preview.txt",
  });
  assert.deepEqual(await (await previewRequest(route, mixedFilePreview)).json(), {
    text: mixedFileText,
    relativePath: mixedFile.name,
  });
  assert.equal(historyReads, cachedReads);
  bridge.observe({ ...active, event: { type: "completed", threadId, turnId } });
  const receipt = await (await request(`${route}/operations/${op}`)).json();
  assert.ok(isProgress(receipt) && receipt.status === "completed");
  assert.deepEqual(await (await request(`${route}/timeline`)).json(), history);
  assert.equal(
    staged.length,
    2,
    "one accepted mixed submission and the separate revoked control case",
  );

  const emptyFile = { name: "empty.txt", mimeType: "text/plain", base64: "" };
  for (const entry of [
    { ...image, base64: "" },
    { name: "empty.jpg", mimeType: "image/jpeg", base64: "" },
    { name: "empty.gif", mimeType: "image/gif", base64: "" },
    { ...emptyFile, name: "../empty.txt" },
  ]) {
    const response = await send({
      op: crypto.randomUUID(),
      text: "",
      options: { attachments: [entry] },
    });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get(sendRejectionHeader), sendNotDispatched);
  }
  assert.equal(staged.length, 2);

  let pdf = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> >>",
  ].map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const pdfBytes = Buffer.from(
    pdf +
      `xref\n0 4\n0000000000 65535 f \n${offsets.join("")}trailer\n` +
      `<< /Size 4 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`,
    "latin1",
  );
  for (const [name, mimeType, bytes] of [
    [emptyFile.name, emptyFile.mimeType, Buffer.alloc(0)],
    ["sample.pdf", "application/pdf", pdfBytes],
  ] as const) {
    const attachment = { name, mimeType, base64: bytes.toString("base64") };
    const before: number = staged.length;
    const response = await send({
      op: crypto.randomUUID(),
      text: "",
      options: { attachments: [attachment] },
    });
    assert.equal(response.status, 200);
    assert.equal(staged.length, before + 1);
    const submission: (typeof staged)[number] = staged[before];
    const { input, commit } = submission;
    assert.equal(input.text, "");
    assert.equal(input.images, undefined);
    assert.deepEqual(input.attachments, [attachment]);
    assert.deepEqual(Buffer.from(input.attachments[0].base64, "base64"), bytes);
    assert.deepEqual(notices.at(-1)?.event, {
      type: "mobileInput",
      threadId,
      text: "",
      fileAttachments: [{ name, index: 0 }],
    });
    await commit();
  }

  assert.equal((await send({ op: crypto.randomUUID(), text: mixedText })).status, 200);
  assert.equal(staged.length, 5);
  assert.equal(staged[4].input.text, mixedText);
  assert.equal(staged[4].input.attachments, undefined);
  assert.equal(staged[4].input.images, undefined);
  await staged[4].commit();

  // Populate more than the cache's 256 entries through ordinary timeline reads.
  newer = Array.from({ length: 264 }, (_, index) => ({
    threadId,
    turnId: `newer-${index}`,
    prompt: "",
    events: [],
    status: "completed",
    imageAttachments: [{ name: `newer-${index}.png`, url: imageUrl, index: 0 }],
  }));
  let before: string | undefined;
  for (let page = 0; page < 11; page++) {
    const response = await request(`${route}/timeline${before ? `?before=${before}` : ""}`);
    assert.equal(response.status, 200);
    const timeline = (await response.json()) as ThreadTimeline;
    assert.equal(timeline.lines.length, 24);
    assert.ok(
      timeline.lines.every(
        (line) => line.role === "user" && line.attachments?.[0]?.name.startsWith("newer-"),
      ),
    );
    before = timeline.before;
    assert.ok(before);
  }
  const evictedReads = historyReads;
  assert.deepEqual(await (await previewRequest(route, preview)).json(), {
    relativePath: first.attachments?.[0]?.name,
    imageUrl,
  });
  assert.equal(historyReads, evictedReads + 1);
  assert.deepEqual(await (await previewRequest(route, generated)).json(), {
    relativePath: "generated.png",
    imageUrl,
  });
  assert.equal(historyReads, evictedReads + 2, "a miss must not bulk-warm old attachment bytes");

  const port = desktop.port;
  assert.ok(port);
  await desktop.stop(true);
  bridge.close();
  bridge = createBridge();
  desktop = listen(port);
  assert.equal((await request("projects")).status, 200);
  assert.equal((await request(`projects/${projects[0].id}/threads`)).status, 200);
  const restartedReads = historyReads;
  assert.equal((await previewRequest(other, preview)).status, 409);
  assert.equal(
    (await previewRequest(route, { ...preview, ticket: crypto.randomUUID() })).status,
    409,
  );
  assert.equal(historyReads, restartedReads);
  assert.deepEqual(await (await previewRequest(route, textPreview)).json(), {
    relativePath: "preview.txt",
    text: textContents,
  });
  changedImageName = "renamed.png";
  assert.equal((await previewRequest(route, preview)).status, 409);
  changedImageName = undefined;
  changedFileText = "updated contents of the same file";
  assert.equal((await previewRequest(route, textPreview)).status, 409);
  changedFileText = undefined;
  assert.equal((await previewRequest(route, preview)).status, 200);

  const waitForPreview = async () => {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    beforeRead = () => {
      started.resolve();
      return resume.promise;
    };
    const response = previewRequest(route, preview);
    await started.promise;
    beforeRead = undefined;
    return { response, resume: resume.resolve };
  };
  const parallelReads = historyReads;
  const imageRead = await waitForPreview();
  const textEnteredBridge = Promise.withResolvers<void>();
  onRouteRead = () => {
    onRouteRead = undefined;
    textEnteredBridge.resolve();
  };
  const textRead = previewRequest(route, textPreview);
  await textEnteredBridge.promise;
  imageRead.resume();
  const [parallelImage, parallelText] = await Promise.all([imageRead.response, textRead]);
  assert.equal(historyReads, parallelReads + 1);
  assert.deepEqual(await parallelImage.json(), {
    relativePath: first.attachments?.[0]?.name,
    imageUrl,
  });
  assert.deepEqual(await parallelText.json(), { relativePath: "preview.txt", text: textContents });

  const revocation = await waitForPreview();
  current = undefined;
  revocation.resume();
  assert.equal((await revocation.response).status, 403);
  current = digest(bearer);
  const archive = await waitForPreview();
  archived = true;
  archive.resume();
  assert.equal((await archive.response).status, 409);
  archived = false;
  current = digest(secondBearer);
  assert.equal((await previewRequest(route, preview, secondBearer)).status, 404);
  current = digest(bearer);
  saved = false;
  assert.equal((await previewRequest(route, preview)).status, 409);
} finally {
  await relay.stop(true);
  await desktop.stop(true);
  bridge.close();
  await rm(storage, { recursive: true, force: true });
}
