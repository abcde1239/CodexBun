import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listenDesktopStatus } from "../../../../../native/chromium/bridge.mjs";
import { createExtensionRelay, type ExtensionRelay } from "@host/tools/browser/extension/relay.ts";
import {
  createBrowserRouter,
  parseBrowserToolArguments,
  type ComputerPermission,
} from "@host/tools/browser/router.ts";

const lease = {
  shareId: "43ef72e1-d94b-4bd9-bd04-d5ef555ca348",
  tabId: 7,
  generation: 0,
  documentId: "99821ADB6BF459FAA21913789F530855",
  url: "https://browser-fixture.example/media",
  title: "Browser fixture",
};
const control = { selector: "#play", label: "Play clip", role: "button" };

function client(
  relay: ExtensionRelay,
  permission: ComputerPermission,
  signal = new AbortController().signal,
) {
  const native = { calls: 0 };
  const router = createBrowserRouter({
    extensionRelay: relay,
    async resolveDriver() {
      native.calls++;
      throw new Error("Must not use native driver for extension requests");
    },
  });
  const call = (action: string, fields: Record<string, unknown> = {}) => {
    const request = parseBrowserToolArguments({
      profile: "user",
      target: "extension",
      actions: [{ action, ...fields }],
    });
    if (request.kind !== "extension") throw new Error("Expected extension route");
    return router.call(request, signal, permission);
  };
  const page = async () => JSON.parse((await call("page_info")).text) as { page_id: string };
  return { call, page, close: () => router.close(), native };
}

async function exerciseRelay(profile: string, pipe: string) {
  const relay = Bun.spawn({
    cmd: [
      process.execPath,
      fileURLToPath(new URL("../../../../../native/chromium/relay.mjs", import.meta.url)),
    ],
    env: { ...process.env, USERPROFILE: profile },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const controller = new AbortController();
    const reader = relay.stdout.getReader();
    const frames: { [key: string]: unknown }[] = [];
    let ready!: () => void;
    let fail!: (error: unknown) => void;
    const started = new Promise<void>((resolve, reject) => {
      ready = resolve;
      fail = reject;
    });
    const send = async (value: unknown) => {
      const body = Buffer.from(JSON.stringify(value));
      const frame = Buffer.alloc(4 + body.length);
      frame.writeUInt32LE(body.length);
      body.copy(frame, 4);
      await relay.stdin.write(frame);
      await relay.stdin.flush();
    };
    const loop = (async () => {
      let pending = Buffer.alloc(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending = Buffer.concat([pending, value]);
        while (pending.length >= 4 && pending.length >= pending.readUInt32LE(0) + 4) {
          const end = 4 + pending.readUInt32LE(0);
          const message = JSON.parse(pending.toString("utf8", 4, end));
          pending = pending.subarray(end);
          if (message.type === "ready") ready();
          else if (message.type === "command") {
            frames.push(message);
            if (message.op === "click") {
              // Chrome/native messaging disconnects after receiving one real relay command.
              await relay.stdin.end();
            } else {
              const value =
                message.op === "identity"
                  ? lease
                  : message.controlOffset === 300
                    ? { controls: [control], next_offset: null }
                    : { controls: [], next_offset: 300 };
              await send({ type: "result", id: message.id, ok: true, value });
            }
          }
        }
      }
      fail(new Error(`Real native relay ended: ${await new Response(relay.stderr).text()}`));
    })().catch(fail);
    const desktop = client(createExtensionRelay(pipe, 1500), async () => {}, controller.signal);
    try {
      await Promise.race([
        Promise.all([started, send({ type: "open" })]),
        Bun.sleep(1500).then(() => {
          throw new Error("Real native relay startup timed out");
        }),
      ]);
      const { page_id } = await desktop.page();
      assert.equal(typeof page_id, "string");
      const first = JSON.parse((await desktop.call("list_controls", { page_id })).text);
      assert.equal(first.next_offset, 300);
      const second = JSON.parse(
        (await desktop.call("list_controls", { page_id, offset: first.next_offset })).text,
      );
      assert.deepEqual(second.controls, [control]);
      assert.equal(second.next_offset, null);
      assert.deepEqual(
        frames.filter(({ op }) => op === "controls").map(({ controlOffset }) => controlOffset),
        [undefined, 300],
      );
      await assert.rejects(() => desktop.call("click", { page_id, selector: "#play" }), {
        code: "computer_stopped",
      });
      await assert.rejects(() => desktop.call("click", { page_id, selector: "#play" }), {
        code: "computer_stopped",
      });
      await relay.exited;
      await assert.rejects(desktop.page, { code: "extension_share_lost" });
      assert.equal(frames.filter(({ op }) => op === "click").length, 1);
      const click = frames.find(({ op }) => op === "click");
      assert.equal(click?.selector, "#play");
      assert.equal(click?.shareId, lease.shareId);
      assert.equal(click?.documentId, lease.documentId);
      assert.equal(click?.generation, lease.generation);
      assert.equal(click?.url, lease.url);
      assert.equal(click?.expectedLabel, control.label);
      assert.equal(click?.expectedRole, control.role);
    } finally {
      controller.abort();
      desktop.close();
      if (relay.exitCode === null) relay.kill();
      await loop;
    }
  } finally {
    if (relay.exitCode === null) relay.kill();
    await relay.exited;
  }
}

async function removeFixtureProfile(profile: string, tempRoot: string, prefix: string) {
  // Only remove this fixture's allocated directory, even if setup failed.
  const target = await realpath(profile);
  if (dirname(target) !== tempRoot || !basename(target).startsWith(prefix) || target !== profile)
    throw new Error("Unexpected relay fixture profile directory");
  await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

const tempRoot = await realpath(tmpdir());
const prefix = "CodexBun.Relay.Test.";
const profile = await mkdtemp(join(tempRoot, prefix));
try {
  const pipeKey = createHash("sha256").update(profile.toLowerCase()).digest("hex").slice(0, 32);
  const pipe = `\\\\.\\pipe\\CodexBun.ChromeSharedTab.${pipeKey}`;
  const stopDesktopStatus = await listenDesktopStatus(`${pipe}.DesktopStatus`);
  try {
    await exerciseRelay(profile, pipe);
  } finally {
    stopDesktopStatus();
  }
} finally {
  await removeFixtureProfile(profile, tempRoot, prefix);
}
