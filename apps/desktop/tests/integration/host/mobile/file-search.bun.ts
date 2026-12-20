import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatEntry } from "@codexbun/mobile-protocol/chats";
import { chatBridge } from "@host/app/mobile/chatBridge.ts";
import { listenChatBridge } from "@host/app/mobile/listenChatBridge.ts";

const root = await mkdtemp(join(await realpath(tmpdir()), "codexbun-mobile-file-search-"));
const path = join(root, "phone-project");
const selected = join(root, "desktop-project");
const id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const threads = [{ id, title: "Main" }];
const bridge = chatBridge(
  {
    fileIndexDirectory: join(root, "index"),
    getProjectThreads: async () => ({ threads }),
    submitMessage: () => assert.fail("Search must not submit a message"),
  },
  { savedPaths: () => [selected, path], projectThreads: () => ({ activeThreadId: id, threads }) },
  () => {},
);
const key = "c".repeat(64);
let commits = 0;
const listener = listenChatBridge(key, bridge, 0, async () => {
  commits++;
});
try {
  assert.ok(listener);
  const src = join(path, "src");
  await Promise.all([mkdir(src, { recursive: true }), mkdir(selected)]);
  await Promise.all([
    writeFile(join(src, "needle.ts"), "must stay on the host"),
    writeFile(join(src, "unmatched.ts"), "needle"),
    writeFile(join(src, "needle.env"), "excluded"),
    writeFile(join(selected, "desktop-needle.ts"), "wrong project"),
  ]);
  const post = (body: object, token = key) =>
    fetch(new URL("/chat", listener.url), {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const projects = (await (await post({ action: "projects" })).json()) as ChatEntry[];
  const project = projects.find(({ name }) => name === "phone-project");
  assert.ok(project);
  const [thread] = (await (
    await post({ action: "threads", route: project.id })
  ).json()) as ChatEntry[];
  const input = { action: "fileSearch", route: thread.id, text: " needle " };
  assert.equal((await post(input, "wrong-key")).status, 403);
  const response = await post(input);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { paths: ["src/needle.ts"] });
  assert.equal(commits, 0);
} finally {
  await listener?.stop(true);
  await bridge.close();
  await rm(root, { recursive: true, force: true });
}
