import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { expect, test } from "vite-plus/test";

const extension = new URL("../../../../../chromium-extension/", import.meta.url);
const nativeHost = new URL("../../../../native/chromium/", import.meta.url);

test("uses the toolbar popup with temporary Chrome access", async () => {
  const manifest = JSON.parse(await readFile(new URL("manifest.json", extension), "utf8"));
  expect(manifest).toMatchObject({
    manifest_version: 3,
    default_locale: "zh_CN",
    permissions: ["activeTab", "scripting", "nativeMessaging", "debugger"],
    background: { service_worker: "worker.mjs", type: "module" },
  });
  expect(manifest).not.toHaveProperty("host_permissions");
  expect(manifest).not.toHaveProperty("content_scripts");
  expect(manifest.action.default_popup).toBe("popup.html");
  const hash = createHash("sha256")
    .update(Buffer.from(manifest.key, "base64"))
    .digest("hex")
    .slice(0, 32);
  expect(hash.replace(/./g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))).toBe(
    "hdnkhhgfkdnpclgahmifmjlccjcjfabe",
  );
});

test.skipIf(process.platform !== "win32")(
  "bridges Chrome frames over an exclusive Windows pipe and closes on revoke",
  { timeout: 15_000 },
  async () => {
    const bun = execFileSync("bun", ["-e", "process.stdout.write(process.execPath)"], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    const address = `\\\\.\\pipe\\CodexBun.ChromeTabTest.${randomUUID()}`;
    const statusAddress = `${address}.DesktopStatus`;
    const source = `import { runRelay } from './relay.mjs'; await runRelay(${JSON.stringify(address)}, ${JSON.stringify(statusAddress)});`;
    const peers: ChildProcessWithoutNullStreams[] = [];
    function chrome() {
      const child = spawn(bun, ["--no-env-file", "-e", source], {
        cwd: nativeHost,
        windowsHide: true,
      });
      peers.push(child);
      let buffer = Buffer.alloc(0);
      const frames: unknown[] = [];
      child.stdout.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4) {
          const length = buffer.readUInt32LE();
          if (buffer.length < length + 4) return;
          frames.push(JSON.parse(buffer.toString("utf8", 4, length + 4)));
          buffer = buffer.subarray(length + 4);
        }
      });
      child.stdin.on("error", () => {});
      const send = (message: object, split = false) => {
        const body = Buffer.from(JSON.stringify(message));
        const header = Buffer.alloc(4);
        header.writeUInt32LE(body.length);
        if (split) child.stdin.write(header.subarray(0, 2));
        child.stdin.write(Buffer.concat([split ? header.subarray(2) : header, body]));
      };
      const next = async () => {
        await expect.poll(() => frames.length, { timeout: 2500 }).toBeGreaterThan(0);
        return frames.shift();
      };
      return { child, send, next };
    }
    const request = (message: object) =>
      new Promise<unknown>((resolve, reject) => {
        const socket = createConnection(address);
        const timeout = setTimeout(() => socket.destroy(new Error("pipe timeout")), 2500);
        socket.once("connect", () => {
          const line = JSON.stringify(message) + "\n";
          socket.write(line.slice(0, 4));
          socket.write(line.slice(4));
        });
        socket.once("error", reject);
        socket.once("close", () => {
          clearTimeout(timeout);
          reject(new Error("pipe closed without a reply"));
        });
        let bytes = Buffer.alloc(0);
        socket.on("data", (chunk: Buffer) => {
          bytes = Buffer.concat([bytes, chunk]);
          if (bytes.at(-1) !== 10) return;
          resolve(JSON.parse(bytes.toString("utf8")));
          socket.destroy();
        });
      });
    let desktop: ChildProcessWithoutNullStreams | undefined;
    async function startDesktop() {
      const script = `import { listenDesktopStatus } from './bridge.mjs'; await listenDesktopStatus(${JSON.stringify(statusAddress)}); process.stdout.write('listening'); process.stdin.resume();`;
      const child = spawn(bun, ["--no-env-file", "-e", script], {
        cwd: nativeHost,
        windowsHide: true,
      });
      desktop = child;
      child.stdin.on("error", () => {});
      const listening = await Promise.race([
        once(child.stdout, "data"),
        once(child, "exit").then(([code]) => {
          throw new Error(`Desktop status fixture exited: ${code}`);
        }),
      ]);
      expect(listening[0].toString()).toBe("listening");
    }
    try {
      await expect(request({ id: "off", op: "identity" })).rejects.toHaveProperty("code", "ENOENT");
      const offline = chrome();
      const rejected = once(offline.child, "exit");
      offline.send({ type: "observe" });
      expect(await offline.next()).toEqual({ type: "offline" });
      expect(await rejected).toEqual([0, null]);
      const offlineShare = chrome();
      const shareRejected = once(offlineShare.child, "exit");
      offlineShare.send({ type: "open" });
      expect(await shareRejected).toEqual([1, null]);

      await startDesktop();
      const watching = chrome();
      watching.send({ type: "observe" });
      expect(await watching.next()).toEqual({ type: "online" });
      await expect(request({ id: "unshared", op: "identity" })).rejects.toHaveProperty(
        "code",
        "ENOENT",
      );
      const primary = chrome();
      primary.send({ type: "open" }, true);
      expect(await primary.next()).toEqual({ type: "ready" });
      const secondary = chrome();
      const exited = once(secondary.child, "exit");
      secondary.send({ type: "open" });
      expect(await exited).toEqual([1, null]);

      await expect(request({ id: "invalid", op: "evaluate", code: "fixture" })).resolves.toEqual({
        id: "invalid",
        ok: false,
        error: "unsupported",
      });
      const click = {
        id: "click",
        op: "click",
        shareId: "fixture",
        tabId: 44,
        documentId: "doc-first",
        generation: 0,
        url: "https://fixture.test/",
        selector: "#press",
        expectedLabel: "按下",
        expectedRole: "button",
      };
      const reply = request(click);
      expect(await primary.next()).toEqual({ type: "command", ...click });
      primary.send({ type: "result", id: click.id, ok: true, value: { dispatched: true } }, true);
      await expect(reply).resolves.toEqual({ id: click.id, ok: true, value: { dispatched: true } });

      await expect(request({ ...click, id: "bad-binding", tabId: undefined })).resolves.toEqual({
        id: "bad-binding",
        ok: false,
        error: "stale_share",
      });
      const fill = {
        ...click,
        id: "fill",
        op: "fill",
        selector: "#query",
        expectedLabel: "Search",
        expectedRole: "textbox",
        text: "synthetic",
      };
      const filled = request(fill);
      expect(await primary.next()).toEqual({ type: "command", ...fill });
      primary.send({
        type: "result",
        id: fill.id,
        ok: true,
        value: { dispatched: true, matched: true },
      });
      await expect(filled).resolves.toEqual({
        id: fill.id,
        ok: true,
        value: { dispatched: true, matched: true },
      });

      const shareId = randomUUID();
      await expect(request({ id: "partial-identity", op: "identity", shareId })).resolves.toEqual({
        id: "partial-identity",
        ok: false,
        error: "unsupported",
      });
      const status = { id: "group-status", op: "group_status", shareId };
      const checking = request({ ...status, tabId: 44, url: "https://never-forward.example/" });
      expect(await primary.next()).toEqual({ type: "command", ...status });
      primary.send({
        type: "result",
        id: status.id,
        ok: true,
        value: { active: true, tabs: [{ title: "Never forward" }] },
      });
      await expect(checking).resolves.toEqual({ id: status.id, ok: true, value: { active: true } });
      const list = { id: "list", op: "list_tabs", shareId };
      const listing = request(list);
      expect(await primary.next()).toEqual({ type: "command", ...list });
      const members = { tabs: [{ tabId: 44, title: "Title", origin: "https://fixture.test" }] };
      primary.send({ type: "result", id: list.id, ok: true, value: members });
      await expect(listing).resolves.toEqual({ id: list.id, ok: true, value: members });
      const selected = { id: "selected", op: "identity", shareId, tabId: 44 };
      const identifying = request(selected);
      expect(await primary.next()).toEqual({ type: "command", ...selected });
      primary.send({ type: "result", id: selected.id, ok: false, error: "paused", shareId });
      await expect(identifying).resolves.toEqual({
        id: selected.id,
        ok: false,
        error: "paused",
        shareId,
      });

      const open = {
        id: "open",
        op: "open_url",
        shareId,
        tabId: 44,
        documentId: "doc-first",
        generation: 0,
        url: "https://fixture.test/",
        targetUrl: "https://other.example/path",
      };
      await expect(
        request({ ...open, id: "invalid-open", targetUrl: "file:///C:/Windows/file" }),
      ).resolves.toEqual({ id: "invalid-open", ok: false, error: "unsupported" });
      const opening = request(open);
      expect(await primary.next()).toEqual({ type: "command", ...open });
      primary.send({ type: "result", id: open.id, ok: true, value: { dispatched: true } });
      await expect(opening).resolves.toEqual({
        id: open.id,
        ok: true,
        value: { dispatched: true },
      });

      const revoked = request({ id: "revoke", op: "revoke", shareId: "fixture" });
      const stopped = once(primary.child, "exit");
      expect(await primary.next()).toEqual({
        type: "command",
        id: "revoke",
        op: "revoke",
        shareId: "fixture",
      });
      primary.send({ type: "result", id: "revoke", ok: true, value: { revoked: true } });
      await expect(revoked).resolves.toEqual({ id: "revoke", ok: true, value: { revoked: true } });
      expect(await stopped).toEqual([0, null]);
      await expect(request({ id: "closed", op: "identity" })).rejects.toHaveProperty(
        "code",
        "ENOENT",
      );
      const shareBeforeExit = chrome();
      shareBeforeExit.send({ type: "open" });
      expect(await shareBeforeExit.next()).toEqual({ type: "ready" });
      const watchingClosed = once(watching.child, "exit");
      const sharingClosed = once(shareBeforeExit.child, "exit");
      const desktopClosed = once(desktop!, "exit");
      desktop!.kill();
      await desktopClosed;
      expect(await watchingClosed).toEqual([0, null]);
      expect(await sharingClosed).toEqual([0, null]);
      await expect(request({ id: "desktop-exit", op: "identity" })).rejects.toHaveProperty(
        "code",
        "ENOENT",
      );

      await startDesktop();
      const restarted = chrome();
      restarted.send({ type: "observe" });
      expect(await restarted.next()).toEqual({ type: "online" });
      await expect(request({ id: "no-restored-share", op: "identity" })).rejects.toHaveProperty(
        "code",
        "ENOENT",
      );
    } finally {
      if (desktop?.exitCode === null) desktop.kill();
      for (const peer of peers) if (peer.exitCode === null) peer.kill();
    }
  },
);
