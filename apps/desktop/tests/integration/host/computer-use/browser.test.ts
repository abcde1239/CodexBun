import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, vi } from "vite-plus/test";
import { DesktopToolError } from "@host/platform/toolContract.ts";
import * as cdp from "@host/tools/browser/cdp.ts";
import { createComputerTurn } from "@host/workspace/turns/computerTurn.ts";
import {
  createBrowser,
  parseBrowserArguments,
  type BrowserApprovals,
} from "@host/tools/browser/createBrowserAutomation.ts";

function createTestBrowser() {
  const browser = createBrowser();
  return {
    ...browser,
    async call(args: Record<string, unknown>, signal: AbortSignal, approvals: BrowserApprovals) {
      return browser.call(parseBrowserArguments(args), signal, approvals);
    },
  };
}

const approve = { launch: async () => {}, action: async () => {} };

const realBrowserEnabled =
  process.platform === "win32" && process.env.CODEXBUN_TEST_BROWSER === "1";

test.skipIf(!realBrowserEnabled)(
  "relaunches the saved Chrome profile with the account signed in through its login window",
  { timeout: 130_000 },
  async () => {
    const run = promisify(execFile);
    // A PATH entry may be a Vite+ wrapper, not the runtime to execute in isolation.
    const bun = execFileSync("bun", ["-e", "process.stdout.write(process.execPath)"], {
      encoding: "utf8",
      timeout: 5_000,
      windowsHide: true,
    }).trim();
    const fixture = fileURLToPath(
      new URL("../../../fixtures/chrome-saved-profile-login.ts", import.meta.url),
    );
    const root = await mkdtemp(join(await realpath(tmpdir()), "codexbun-login-fixture-"));
    try {
      const local = join(root, "Local");
      const roaming = join(root, "Roaming");
      const temp = join(root, "Temp");
      await Promise.all([local, roaming, temp].map((path) => mkdir(path)));
      const { stdout } = await run(bun, [fixture, local], {
        windowsHide: true,
        // Outer watchdog leaves time for the fixture's own stage deadlines and cleanup.
        timeout: 115_000,
        env: {
          SystemRoot: process.env.SystemRoot,
          WINDIR: process.env.WINDIR,
          SystemDrive: process.env.SystemDrive,
          ProgramFiles: process.env.ProgramFiles,
          "ProgramFiles(x86)": process.env["ProgramFiles(x86)"],
          ProgramData: process.env.ProgramData,
          // Redirect Chrome app data only. A fabricated USERPROFILE makes Chrome
          // reject the debugging pipe as if the explicit profile were the default.
          LOCALAPPDATA: local,
          APPDATA: roaming,
          TEMP: temp,
          TMP: temp,
        },
      });
      expect(stdout).toContain("saved-profile login reuse verified");
    } finally {
      expect(await realpath(root)).toBe(root);
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    }
  },
);

const page = `<title>Browser fixture α</title><script>window.fixturePageGlobal = 17;</script>
<label>Search <input id="query" value="original"></label>
<input id="password" type="password" autocomplete="current-password">
<button id="confirm" onclick="document.querySelector('output').textContent=document.querySelector('#query').value">Confirm</button>
<output>Waiting</output>`;

test("validates every action and rejects system scripts, unknown commands and unsupported URLs before launch", async () => {
  const browser = createTestBrowser();
  const signal = new AbortController().signal;
  expect(parseBrowserArguments({ actions: [{ action: "page_info" }] })).toMatchObject({
    session: "default",
  });
  expect(parseBrowserArguments({ actions: [{ action: "extract" }] }).actions).toEqual([
    { action: "extract", offset: 0, limit: 2000 },
  ]);
  const tabId = "A".repeat(32);
  const assertedActions = [
    { action: "page_info" },
    { action: "wait_for_load" },
    { action: "extract", offset: 0, limit: 2 },
    { action: "capture_screenshot" },
    { action: "goto_url", url: "https://example.test" },
    { action: "click", selector: "button" },
    { action: "fill_input", selector: "input", text: "fixture" },
    { action: "click_at_xy", x: 1, y: 2 },
    { action: "js", expression: "document.title" },
    { action: "dialog_info" },
  ].map((entry) => ({ ...entry, tab_id: tabId }));
  for (const entry of assertedActions)
    expect(parseBrowserArguments({ actions: [entry] }).actions).toEqual([entry]);
  const launch = vi.fn(approve.launch);
  await expect(
    browser.call({ actions: [assertedActions[4]] }, signal, { ...approve, launch }),
  ).rejects.toMatchObject({ code: "changed" });
  expect(launch).not.toHaveBeenCalled();
  const rejected: [Record<string, unknown>, string][] = [
    [{ actions: [{ action: "dialog_info" }, { action: "page_info" }] }, "invalid_arguments"],
    [{ actions: [{ action: "handle_dialog", accept: true }] }, "invalid_arguments"],
    [{ actions: [{ action: "extract", offset: -1 }] }, "invalid_arguments"],
    [{ actions: [{ action: "extract", offset: 50000 }] }, "invalid_arguments"],
    [{ actions: [{ action: "extract", limit: null }] }, "invalid_arguments"],
    [{ actions: [{ action: "extract", limit: 2001 }] }, "invalid_arguments"],
    [{ actions: [{ action: "extract", expression: "document.cookie" }] }, "invalid_arguments"],
    [{ actions: [{ action: "page_info", tab_id: "invalid" }] }, "invalid_arguments"],
    [{ actions: [{ action: "list_tabs", tab_id: tabId }] }, "invalid_arguments"],
    [{ actions: [{ action: "new_tab", url: "about:blank", tab_id: tabId }] }, "invalid_arguments"],
    [{ code: "print(1)" }, "invalid_arguments"],
    [{ session: "../daily", actions: [{ action: "list_tabs" }] }, "invalid_arguments"],
    [
      { actions: [{ action: "list_tabs" }, { action: "cdp", method: "Browser.close" }] },
      "invalid_arguments",
    ],
    [{ actions: [{ action: "click_at_xy", x: -1, y: 1 }] }, "invalid_arguments"],
    [
      { actions: [{ action: "capture_screenshot" }, { action: "capture_screenshot" }] },
      "invalid_arguments",
    ],
    [{ actions: [{ action: "goto_url", url: "file:///C:/Windows" }] }, "not_allowed"],
    [{ actions: [{ action: "new_tab", url: "https://name:secret@example.test/" }] }, "not_allowed"],
  ];
  for (const [args, code] of rejected)
    await expect(browser.call(args, signal, { ...approve, launch })).rejects.toMatchObject({
      code,
    });
  for (const profile of ["fresh", "saved"]) {
    for (const effect of assertedActions.slice(5, 9)) {
      for (const actions of [
        [assertedActions[4], effect],
        [effect, assertedActions[0]],
      ]) {
        await expect(
          browser.call({ profile, actions }, signal, { ...approve, launch }),
        ).rejects.toMatchObject({ code: "invalid_arguments" });
      }
    }
  }
  expect(launch).not.toHaveBeenCalled();
  browser.close();
  await browser.whenClosed();
  await expect(
    browser.call({ actions: [{ action: "list_tabs" }] }, signal, approve),
  ).rejects.toMatchObject({
    code: "computer_stopped",
  });
});

type Observation = { success: boolean; results: { action: string; value: unknown }[] };
const parse = (text: string) => JSON.parse(text) as Observation;

test.skipIf(!realBrowserEnabled)(
  "uses a fresh viewport for trusted managed pointer paths and exposes fixed page diagnostics",
  { timeout: 25_000 },
  async () => {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(`<style>body{margin:0}#pad{width:400px;height:250px;display:block;background:#eee}</style>
      <div id="pad"></div><output>ready</output><script>
      const pad=document.querySelector('#pad'); const output=document.querySelector('output');
      const events=[]; for (const name of ['pointerdown','pointermove','pointerup']) pad.addEventListener(name,event=>{
        events.push([event.type,event.isTrusted,event.buttons].join(':')); output.textContent=events.join(' ');
      });</script>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const browser = createTestBrowser();
    const signal = new AbortController().signal;
    const call = async (actions: object[]) => {
      const observation = await browser.call(
        { profile: "fresh", headed: false, actions },
        signal,
        approve,
      );
      return { ...parse(observation.text), image: observation.image };
    };
    try {
      const start = await call([
        { action: "goto_url", url },
        { action: "wait_for_element", selector: "#pad" },
        { action: "diagnostics" },
        { action: "inspect_styles", selector: "#pad" },
        { action: "capture_screenshot" },
      ]);
      expect(start).toMatchObject({
        success: true,
        image: expect.stringMatching(/^data:image\/png;base64,/),
      });
      expect(start.results[2]).toMatchObject({
        action: "diagnostics",
        value: { resourceCount: expect.any(Number), statusCounts: expect.any(Object) },
      });
      expect(start.results[3]).toMatchObject({
        action: "inspect_styles",
        value: { styles: { display: "block" } },
      });
      const { viewport } = start.results[4]!.value as { viewport: { id: string } };
      const drag = {
        action: "drag",
        viewport_id: viewport.id,
        path: [
          { x: 30, y: 30 },
          { x: 60, y: 40 },
          { x: 90, y: 50 },
        ],
      };
      expect(await call([drag])).toMatchObject({
        success: true,
        results: [{ action: "drag", value: { dispatched: true } }],
      });
      expect(await call([{ action: "extract" }])).toMatchObject({
        results: [
          {
            value: {
              text: "pointerdown:true:1 pointermove:true:1 pointermove:true:1 pointerup:true:0",
            },
          },
        ],
      });
      await expect(call([drag])).rejects.toMatchObject({ code: "changed" });
    } finally {
      browser.close();
      await browser.whenClosed();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test.skipIf(!realBrowserEnabled)(
  "operates a real dedicated Chrome: ordered actions, isolation, PNG, cancellation and profile cleanup",
  { timeout: 60_000 },
  async () => {
    const local = createServer((_request, result) => {
      result.setHeader("content-type", "text/html; charset=utf-8");
      result.end(page);
    });
    await new Promise<void>((resolve, reject) => {
      local.once("error", reject);
      local.listen(0, "127.0.0.1", resolve);
    });
    const url = `http://127.0.0.1:${(local.address() as AddressInfo).port}/`;
    const browser = createTestBrowser();
    const signal = new AbortController().signal;
    try {
      const run = (actions: Record<string, unknown>[]) =>
        browser.call({ session: "primary", actions }, signal, approve);
      const first = await run([{ action: "new_tab", url }, { action: "wait_for_load" }]);
      expect(parse(first.text).success, first.text).toBe(true);
      const filled = await run([
        { action: "fill_input", selector: "#query", text: "Fixture text 文" },
      ]);
      expect(parse(filled.text).results[0].value).toEqual({ dispatched: true, verified: true });
      await run([{ action: "click", selector: "#confirm" }]);
      const captured = await run([{ action: "capture_screenshot" }]);
      expect(captured.image).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
      const inspected = await run([
        {
          action: "js",
          expression:
            "[document.querySelector('output').textContent, typeof fixturePageGlobal, typeof process, typeof require, devicePixelRatio, outerWidth, outerHeight]",
        },
      ]);
      expect(parse(inspected.text).results[0].value).toEqual([
        "Fixture text 文",
        "undefined",
        "undefined",
        "undefined",
        1,
        1080,
        800,
      ]);

      const second = parse(
        (
          await browser.call(
            { session: "primary", actions: [{ action: "page_info" }, { action: "list_tabs" }] },
            signal,
            approve,
          )
        ).text,
      );
      expect(second.results[0].value).toMatchObject({
        title: "Browser fixture α",
        url,
        ready: "complete",
      });
      const current = second.results[1].value as { tab_id: string }[];
      expect(current).toHaveLength(1);
      expect(current[0]).toMatchObject({ selected: true });
      const switched = parse(
        (
          await browser.call(
            {
              session: "primary",
              actions: [
                { action: "new_tab", url: "about:blank" },
                { action: "select_tab", tab_id: current[0].tab_id },
                { action: "page_info" },
              ],
            },
            signal,
            approve,
          )
        ).text,
      );
      expect(switched.results[2].value).toMatchObject({ url });
      const selectedTab = current[0]!.tab_id;
      const otherTab = (switched.results[0]!.value as { tab_id: string }).tab_id;
      expect(otherTab).not.toBe(selectedTab);
      const read = await browser.call(
        {
          session: "primary",
          actions: [
            { action: "page_info", tab_id: selectedTab },
            { action: "extract", tab_id: selectedTab },
            { action: "wait_for_load", tab_id: selectedTab },
          ],
        },
        signal,
        approve,
      );
      expect(parse(read.text)).toMatchObject({
        success: true,
        results: [
          { action: "page_info", value: { url } },
          { action: "extract" },
          { action: "wait_for_load", value: { ready: true } },
        ],
      });
      const actionApproval = vi.fn(approve.action);
      for (const actions of [
        [{ action: "page_info", tab_id: "0".repeat(32) }],
        [
          { action: "page_info", tab_id: selectedTab },
          { action: "extract", tab_id: otherTab },
        ],
        [{ action: "goto_url", url: "about:blank", tab_id: otherTab }],
      ]) {
        await expect(
          browser.call({ session: "primary", actions }, signal, {
            ...approve,
            action: actionApproval,
          }),
        ).rejects.toMatchObject({ code: "changed" });
      }
      expect(actionApproval).not.toHaveBeenCalled();
      const after = await browser.call(
        { session: "primary", actions: [{ action: "list_tabs" }] },
        signal,
        approve,
      );
      expect(parse(after.text).results[0]!.value).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tab_id: selectedTab, selected: true, url }),
          expect.objectContaining({ tab_id: otherTab, selected: false, url: "about:blank" }),
        ]),
      );
      await expect(
        browser.call(
          { session: "primary", headed: true, actions: [{ action: "list_tabs" }] },
          signal,
          approve,
        ),
      ).rejects.toMatchObject({ code: "invalid_arguments" });
      await expect(
        browser.call(
          { session: "primary", profile: "saved", actions: [{ action: "list_tabs" }] },
          signal,
          approve,
        ),
      ).rejects.toMatchObject({ code: "invalid_arguments" });
      await expect(
        browser.call(
          {
            session: "primary",
            actions: [{ action: "fill_input", selector: "#password", text: "fixture" }],
          },
          signal,
          approve,
        ),
      ).rejects.toMatchObject({ code: "not_allowed" });

      const isolated = parse(
        (
          await browser.call(
            { session: "another", headed: true, actions: [{ action: "list_tabs" }] },
            signal,
            approve,
          )
        ).text,
      );
      expect(isolated.results[0].value).toEqual([expect.objectContaining({ url: "about:blank" })]);
      const navigated = await browser.call(
        {
          session: "another",
          actions: [
            { action: "goto_url", url },
            { action: "wait_for_load" },
            { action: "list_tabs" },
          ],
        },
        signal,
        approve,
      );
      expect(parse(navigated.text).results[2].value).toEqual([
        expect.objectContaining({ url, selected: true }),
      ]);
      const aborted = new AbortController();
      const pending = browser.call(
        { session: "primary", actions: [{ action: "js", expression: "new Promise(() => {})" }] },
        aborted.signal,
        approve,
      );
      setTimeout(() => aborted.abort(), 300).unref();
      await expect(pending).rejects.toMatchObject({ code: "computer_stopped" });
      const stale = await browser.call(
        { session: "primary", actions: [{ action: "list_tabs" }] },
        signal,
        approve,
      );
      expect(JSON.parse(stale.text)).toMatchObject({
        status: "session_expired",
        do_not_replay: true,
      });
      await expect(
        browser.call({ session: "another", actions: [{ action: "list_tabs" }] }, signal, approve),
      ).resolves.toMatchObject({ text: expect.stringContaining(url) });
    } finally {
      browser.close();
      await browser.whenClosed();
      local.closeAllConnections();
      await new Promise<void>((resolve) => local.close(() => resolve()));
    }
  },
);

test.skipIf(!realBrowserEnabled)(
  "extracts a bounded page of visible text without reading forms or following links",
  { timeout: 30_000 },
  async () => {
    const requests: (string | undefined)[] = [];
    const body = "文".repeat(1993);
    const local = createServer((request, response) => {
      requests.push(request.url);
      response.setHeader("content-type", "text/html; charset=utf-8");
      if (request.url === "/masked") {
        response.end(
          '<main style="-webkit-text-security:disc">masked main secret</main><p>Fallback text</p>',
        );
        return;
      }
      if (request.url === "/scan-limit") {
        response.end("<main><p>" + "\u200b".repeat(250_001) + "</p><p>Unscanned text</p></main>");
        return;
      }
      response.end(`<title>Extract fixture</title>
        <nav>unrelated navigation</nav><main hidden>hidden main</main>
        <form><main>main inside a form</main></form><article>unrelated article</article>
        <main><h1>Intro</h1><p>${body}🙂尾</p><p id="next-paragraph">Next paragraph</p>
        <p style="display:none">display-secret</p><p style="visibility:hidden">visibility-secret</p>
        <p style="opacity:0">opacity-secret</p><p style="-webkit-text-security:disc">masked-secret</p>
        <form><p>form-secret</p><input type="password" value="password-secret"></form>
        <textarea>textarea-secret</textarea><div contenteditable>editable-secret</div>
        <iframe srcdoc="&lt;p&gt;iframe-secret&lt;/p&gt;"></iframe>
        <p style="margin-top: 200vh"><a href="/not-followed">End</a></p></main><footer>unrelated footer</footer>`);
    });
    await new Promise<void>((resolve, reject) => {
      local.once("error", reject);
      local.listen(0, "127.0.0.1", resolve);
    });
    const url = `http://127.0.0.1:${(local.address() as AddressInfo).port}/`;
    const requestsSent: { method: string; expression?: unknown }[] = [];
    let invalidateNextContextId = false;
    const openPipe = cdp.openPipe;
    const exited: Promise<unknown>[] = [];
    const instrument = vi.spyOn(cdp, "openPipe").mockImplementation(async (...args) => {
      const pipe = await openPipe(...args);
      exited.push(pipe.exited);
      return {
        ...pipe,
        send: (method, params, sessionId) => {
          requestsSent.push({ method, expression: params?.expression });
          // Ask the real Chrome pipe to resolve a nonexistent context once.
          // This keeps the actual protocol error and recovery path under test.
          if (invalidateNextContextId && method === "Runtime.evaluate") {
            invalidateNextContextId = false;
            return pipe.send(method, { ...params, contextId: 2_147_483_647 }, sessionId);
          }
          return pipe.send(method, params, sessionId);
        },
      };
    });
    const browser = createComputerTurn({
      runtime: {
        async exclusive(lifetime, execute) {
          await execute(lifetime);
        },
        async resolveDriver() {
          throw new Error("Dedicated Chrome does not use a native driver");
        },
      },
      direct: async (_request, signal, execute) => execute(async () => {}, signal),
    });
    const signal = new AbortController().signal;
    let callId = 0;
    const call = async (actions: Record<string, unknown>[]) =>
      parse(
        (
          await browser.step(
            {
              name: "browser_exec",
              arguments: { headed: false, profile: "fresh", actions },
              threadId: "extract-fixture",
              turnId: "extract-fixture",
              callId: String(++callId),
            },
            signal,
          )
        ).text,
      );
    try {
      await call([{ action: "new_tab", url }]);
      await call([
        {
          action: "js",
          expression: "document.createTreeWalker = () => { throw new Error('poisoned'); }",
        },
      ]);
      requestsSent.length = 0;
      const first = await call([{ action: "extract" }]);
      expect(first.success, JSON.stringify(first)).toBe(true);
      expect(first.results[0].value).toEqual({
        title: "Extract fixture",
        text: `Intro\n${body}🙂`,
        next_offset: 2000,
        truncated: false,
      });
      expect(
        requestsSent.filter(({ method }) => method === "Page.createIsolatedWorld"),
      ).toHaveLength(1);
      expect(
        requestsSent.find(({ method }) => method === "Runtime.evaluate")?.expression,
      ).toContain("globalThis.codexbunExtract =");
      await call([
        {
          action: "js",
          expression: `document.querySelector("#next-paragraph").textContent = "Updated live paragraph"`,
        },
      ]);
      requestsSent.length = 0;
      const second = await call([{ action: "extract", offset: 2000 }, { action: "list_tabs" }]);
      expect(second.results[0].value).toEqual({
        title: "Extract fixture",
        text: "尾\nUpdated live paragraph\nEnd",
        next_offset: null,
        truncated: false,
      });
      expect(
        requestsSent.filter(({ method }) => method === "Page.createIsolatedWorld"),
      ).toHaveLength(0);
      expect(requestsSent.find(({ method }) => method === "Runtime.evaluate")?.expression).toBe(
        "globalThis.codexbunExtract(2000, 2000, 50000)",
      );
      expect(second.results[1].value).toEqual([expect.objectContaining({ url, selected: true })]);
      requestsSent.length = 0;
      invalidateNextContextId = true;
      const recovered = await call([{ action: "extract", offset: 2000 }]);
      expect(recovered.success, JSON.stringify(recovered)).toBe(true);
      expect(recovered.results[0].value).toEqual(second.results[0].value);
      expect(
        requestsSent.filter(({ method }) => method === "Page.createIsolatedWorld"),
      ).toHaveLength(1);
      expect(requestsSent.filter(({ method }) => method === "Runtime.evaluate")).toHaveLength(2);
      expect(requests).not.toContain("/not-followed");
      const extractFrom = async (pathname: string) => {
        const result = await call([
          { action: "goto_url", url: new URL(pathname, url).href },
          { action: "wait_for_load" },
          { action: "extract" },
        ]);
        expect(result.success, JSON.stringify(result)).toBe(true);
        return result.results[2].value;
      };
      expect(await extractFrom("/masked")).toEqual({
        title: "",
        text: "Fallback text",
        next_offset: null,
        truncated: false,
      });
      expect(await extractFrom("/scan-limit")).toEqual({
        title: "",
        text: "",
        next_offset: null,
        truncated: true,
      });
    } finally {
      instrument.mockRestore();
      browser.close();
      await Promise.all(exited);
      local.closeAllConnections();
      await new Promise<void>((resolve) => local.close(() => resolve()));
    }
  },
);

test.skipIf(!realBrowserEnabled)(
  "pauses for native dialogs and resolves only the approved dialog in its original tab",
  { timeout: 45_000 },
  async () => {
    const local = createServer((_request, response) => {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(
        `<title>Dialog fixture</title><main>ready</main>
        <button id="confirm" onclick="document.querySelector('main').textContent=String(confirm('Proceed?'))">Confirm</button>
        <button id="activate">Keep page</button>`,
      );
    });
    await new Promise<void>((resolve, reject) => {
      local.once("error", reject);
      local.listen(0, "127.0.0.1", resolve);
    });
    const url = `http://127.0.0.1:${(local.address() as AddressInfo).port}/`;
    const browser = createTestBrowser();
    const signal = new AbortController().signal;
    const launch = vi.fn<BrowserApprovals["launch"]>(async () => {});
    const action = vi.fn<BrowserApprovals["action"]>(async () => {});
    type DialogRef = { dialog_id: string; tab_id: string };
    const call = async (actions: Record<string, unknown>[]) =>
      JSON.parse(
        (await browser.call({ actions }, signal, { launch, action })).text,
      ) as Observation & { paused?: boolean; dialog?: DialogRef | null };
    const trigger = async (expression: string) => {
      const paused = await call([{ action: "js", expression }]);
      expect(paused).toMatchObject({
        success: false,
        paused: true,
        results: [],
        interrupted_action: "js",
        do_not_replay: true,
      });
      expect(paused.dialog).toMatchObject({
        dialog_id: expect.any(String),
        tab_id: expect.any(String),
      });
      return paused.dialog!;
    };
    try {
      await expect(call([{ action: "dialog_info" }])).rejects.toMatchObject({
        code: "not_allowed",
      });
      expect(launch).not.toHaveBeenCalled();
      await call([{ action: "new_tab", url }, { action: "wait_for_load" }]);
      const clicked = await call([{ action: "click", selector: "#confirm" }]);
      expect(clicked).toMatchObject({ success: false, paused: true, do_not_replay: true });
      const confirmation = clicked.dialog!;
      await expect(
        call([{ action: "select_tab", tab_id: confirmation.tab_id }]),
      ).rejects.toMatchObject({ code: "not_allowed" });
      action.mockRejectedValueOnce(new DesktopToolError("declined"));
      await expect(call([{ action: "dialog_info" }])).rejects.toMatchObject({ code: "declined" });
      const info = await call([{ action: "dialog_info" }]);
      expect(info.results[0].value).toEqual({
        ...confirmation,
        type: "confirm",
        origin: new URL(url).origin,
        message: "Proceed?",
        supported: true,
      });
      expect(action.mock.lastCall?.[2]?.target).toMatchObject({
        id: confirmation.tab_id,
        label: new URL(url).origin,
      });
      const dismiss = { action: "handle_dialog", ...confirmation, accept: false };
      await expect(call([{ ...dismiss, tab_id: "0".repeat(32) }])).rejects.toMatchObject({
        code: "changed",
      });
      action.mockRejectedValueOnce(new DesktopToolError("declined"));
      await expect(call([dismiss])).rejects.toMatchObject({ code: "declined" });
      expect((await call([{ action: "dialog_info" }])).results[0].value).toMatchObject(
        confirmation,
      );
      expect((await call([dismiss])).results[0].value).toEqual({
        ...confirmation,
        accepted: false,
      });
      await expect(call([dismiss])).rejects.toMatchObject({ code: "changed" });
      const after = await call([{ action: "page_info" }]);
      expect(after.results[0].value).toMatchObject({
        title: "Dialog fixture",
        text: expect.stringContaining("false"),
      });

      const alert = await trigger("alert('Alert message')");
      expect(alert.dialog_id).not.toBe(confirmation.dialog_id);
      await expect(call([dismiss])).rejects.toMatchObject({ code: "changed" });
      expect((await call([{ action: "dialog_info" }])).results[0].value).toMatchObject({
        ...alert,
        type: "alert",
        message: "Alert message",
      });
      expect(
        (await call([{ action: "handle_dialog", ...alert, accept: true }])).results[0].value,
      ).toMatchObject({ accepted: true });

      await call([{ action: "page_info" }]);
      const prompt = await trigger(
        "document.querySelector('main').textContent = prompt('Which option?', 'secret-default') ?? 'cancelled'",
      );
      const promptInfo = await call([{ action: "dialog_info" }]);
      expect(promptInfo.results[0].value).toMatchObject({
        ...prompt,
        type: "prompt",
        message: "Which option?",
      });
      expect(JSON.stringify(promptInfo)).not.toContain("secret-default");
      await expect(
        call([{ action: "handle_dialog", ...prompt, accept: true }]),
      ).rejects.toMatchObject({ code: "invalid_arguments" });
      expect(
        (await call([{ action: "handle_dialog", ...prompt, accept: true, text: "first option" }]))
          .results[0].value,
      ).toMatchObject({ accepted: true });
      expect((await call([{ action: "page_info" }])).results[0].value).toMatchObject({
        text: expect.stringContaining("first option"),
      });
      await call([{ action: "click", selector: "#activate" }]);
      await call([{ action: "page_info" }]);
      await call([
        {
          action: "js",
          expression:
            "window.addEventListener('beforeunload', event => { event.preventDefault(); event.returnValue = true; });",
        },
      ]);
      const leaving = await call([{ action: "goto_url", url: url + "other" }]);
      expect(leaving).toMatchObject({
        success: false,
        paused: true,
        interrupted_action: "goto_url",
        do_not_replay: true,
      });
      const beforeUnload = leaving.dialog!;
      expect((await call([{ action: "dialog_info" }])).results[0].value).toMatchObject({
        type: "beforeunload",
        can_accept: false,
      });
      await expect(
        call([{ action: "handle_dialog", ...beforeUnload, accept: true }]),
      ).rejects.toMatchObject({ code: "not_allowed" });
      expect(
        (await call([{ action: "handle_dialog", ...beforeUnload, accept: false }])).results[0]
          .value,
      ).toMatchObject({ accepted: false });
      expect((await call([{ action: "page_info" }])).results[0].value).toMatchObject({ url });
    } finally {
      browser.close();
      await browser.whenClosed();
      local.closeAllConnections();
      await new Promise<void>((resolve) => local.close(() => resolve()));
    }
  },
);

test.skipIf(!realBrowserEnabled)(
  "frees expired Chrome slots without silently relaunching or discarding a live browser during approval",
  { timeout: 55_000 },
  async () => {
    const browser = createTestBrowser();
    const signal = new AbortController().signal;
    const launch = vi.fn<BrowserApprovals["launch"]>(async () => {});
    const action = vi.fn<BrowserApprovals["action"]>(async () => {});
    const approvals = { launch, action };
    const sessions = ["first", "second", "third", "fourth"];
    const list = (session: string) =>
      browser.call({ session, actions: [{ action: "list_tabs" }] }, signal, approvals);
    try {
      for (const session of sessions)
        await browser.call(
          { session, actions: [{ action: "new_tab", url: "about:blank" }] },
          signal,
          approvals,
        );
      const cancelled = new AbortController();
      action.mockImplementationOnce(async () => {
        cancelled.abort();
      });
      await expect(
        browser.call(
          { session: "first", actions: [{ action: "page_info" }] },
          cancelled.signal,
          approvals,
        ),
      ).rejects.toMatchObject({ code: "computer_stopped" });
      expect(parse((await list("first")).text).success).toBe(true);
      await expect(list("replacement")).rejects.toMatchObject({ code: "busy" });
      const abort = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      action.mockImplementationOnce(async () => {
        timer = setTimeout(() => abort.abort(), 450);
      });
      try {
        await expect(
          browser.call(
            { session: "first", actions: [{ action: "js", expression: "new Promise(() => {})" }] },
            abort.signal,
            approvals,
          ),
        ).rejects.toMatchObject({ code: "computer_stopped" });
      } finally {
        clearTimeout(timer);
      }
      expect(JSON.parse((await list("first")).text)).toMatchObject({
        status: "session_expired",
        do_not_replay: true,
      });
      expect(launch).toHaveBeenCalledTimes(4);
      await vi.waitFor(
        async () => {
          expect(parse((await list("replacement")).text).success).toBe(true);
        },
        { timeout: 7500, interval: 100 },
      );
      expect(launch).toHaveBeenCalledTimes(5);
      expect(parse((await list("second")).text).success).toBe(true);
    } finally {
      browser.close();
      await browser.whenClosed();
    }
  },
);

test.skipIf(!realBrowserEnabled)(
  "one initial approval covers navigation, element wait and extraction; a redirect asks again before reading",
  { timeout: 60_000 },
  async () => {
    const destination = createServer((_request, response) =>
      response.end("Private test destination"),
    );
    const source = createServer((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(302, { location: origin(destination) });
        response.end();
      } else if (request.url === "/replacement") {
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end('<main id="next">Replacement page</main>');
      } else response.end("Approved local page");
    });
    const listen = (server: typeof source) =>
      new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
    const origin = (server: typeof source) =>
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await Promise.all([listen(destination), listen(source)]);
    const browser = createTestBrowser();
    const signal = new AbortController().signal;
    const launch = vi.fn<BrowserApprovals["launch"]>(async () => {});
    const samePage = [
      { action: "wait_for_element", selector: "body", timeout_ms: 2000 },
      { action: "extract" },
    ];
    const approvedReads = [samePage[0], { action: "extract", offset: 0, limit: 2000 }];
    const action = vi.fn<BrowserApprovals["action"]>(async (_settings, actions, binding) => {
      expect(binding?.target.label).toBe(origin(destination));
      expect(actions).toEqual(approvedReads);
      throw new DesktopToolError("declined");
    });
    const call = (session: string, path: string) =>
      browser.call(
        {
          session,
          actions: [{ action: "new_tab", url: origin(source) + path }, ...samePage],
        },
        signal,
        { launch, action },
      );
    try {
      const read = parse((await call("direct", "/")).text);
      expect(read.results[1]).toMatchObject({
        action: "wait_for_element",
        value: { status: "ready" },
      });
      expect(JSON.stringify(read)).toContain("Approved local page");
      expect(launch).toHaveBeenCalledOnce();
      expect(launch.mock.calls[0]?.[1]).toEqual([
        { action: "new_tab", url: origin(source) + "/" },
        ...approvedReads,
      ]);
      expect(action).not.toHaveBeenCalled();
      await expect(call("redirect", "/redirect")).rejects.toMatchObject({ code: "declined" });
      expect(launch).toHaveBeenCalledTimes(2);
      expect(action).toHaveBeenCalledOnce();
      const { tab_id } = read.results[0]!.value as { tab_id: string };
      const probe = (selector: string) => ({
        action: "wait_for_element",
        selector,
        tab_id,
        timeout_ms: 2000,
      });
      const direct = (actions: unknown[]) =>
        browser.call({ session: "direct", actions }, signal, approve);
      const warm = parse((await direct([probe("pre"), { action: "page_info", tab_id }])).text);
      expect(warm.results[0]).toMatchObject({ value: { status: "ready" } });
      expect(JSON.stringify(warm)).toContain("Approved local page");
      const replaced = parse(
        (
          await direct([
            { action: "goto_url", url: origin(source) + "/replacement", tab_id },
            probe("#next"),
          ])
        ).text,
      );
      expect(replaced.results[1]).toMatchObject({ value: { status: "ready" } });
    } finally {
      browser.close();
      await browser.whenClosed();
      source.close();
      destination.close();
    }
  },
);

test.skipIf(!realBrowserEnabled)(
  "runs a read-only workflow across slices and scopes script state to the selected document",
  { timeout: 35_000 },
  async () => {
    const local = createServer((request, response) => {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(
        request.url === "/wide"
          ? `<title>Long workflow fixture</title><main>${"文".repeat(2500)}</main>`
          : '<title>Workflow fixture</title><main id="fixture">Bounded read</main>',
      );
    });
    await new Promise<void>((resolve, reject) => {
      local.once("error", reject);
      local.listen(0, "127.0.0.1", resolve);
    });
    const url = `http://127.0.0.1:${(local.address() as AddressInfo).port}/`;
    const browser = createTestBrowser();
    const signal = new AbortController().signal;
    try {
      const run = async (action: Record<string, unknown>) => {
        const reply = await browser.call({ actions: [action] }, signal, approve);
        const receipt = parse(reply.text);
        expect(receipt.success, reply.text).toBe(true);
        return receipt.results[0]!.value;
      };
      const { tab_id } = (await run({ action: "goto_url", url })) as { tab_id: string };
      const workflow = (operation: string, details: Record<string, unknown> = {}) =>
        run({ action: "workflow", tab_id, operation, name: "read-fixture", ...details });
      const js = (expression: string) => run({ action: "js", tab_id, expression });
      await run({ action: "wait_for_load", tab_id });
      expect(await js("globalThis.workflowMarker = 41")).toBe(41);
      expect(
        await workflow("define", {
          max_steps: 1,
          steps: [
            {
              step: "if",
              when: { test: "exists", selector: "#absent" },
              on_true: [{ step: "page_info", save_as: "wrong" }],
              on_false: [{ step: "extract", save_as: "body", limit: 40 }],
            },
            {
              step: "repeat",
              while: { test: "result_set", name: "body" },
              max_iterations: 2,
              interval_ms: 200,
              steps: [{ step: "page_info", save_as: "page" }],
            },
          ],
        }),
      ).toMatchObject({ status: "paused", executed_steps: 1, results: {} });
      expect(await workflow("run", { max_steps: 1 })).toMatchObject({
        status: "paused",
        executed_steps: 2,
        results: { body: { text: "Bounded read" } },
      });
      const start = performance.now();
      const done = await workflow("run");
      expect(performance.now() - start).toBeGreaterThanOrEqual(199);
      expect(done).toEqual({
        name: "read-fixture",
        status: "completed",
        executed_steps: 6,
        results: {
          body: expect.objectContaining({ text: "Bounded read" }),
          page: expect.objectContaining({ title: "Workflow fixture" }),
        },
      });
      expect(await workflow("status")).toEqual(done);
      expect(await workflow("run")).toEqual(done);
      expect(
        await js("[globalThis.workflowMarker + 1, typeof globalThis.codexbunExtract]"),
      ).toEqual([42, "undefined"]);
      expect(await workflow("restart", { max_steps: 1 })).toMatchObject({
        status: "paused",
        executed_steps: 1,
        results: {},
      });
      expect(await workflow("clear")).toMatchObject({ status: "cleared" });
      expect(await workflow("status")).toMatchObject({ status: "missing" });
      await workflow("define", { steps: [{ step: "page_info", save_as: "page" }] });
      await run({ action: "new_tab", url: "about:blank" });
      await run({ action: "select_tab", tab_id });
      expect(await workflow("status")).toMatchObject({ status: "missing" });
      expect(await js("typeof globalThis.workflowMarker")).toBe("undefined");
      await js("globalThis.workflowMarker = 'old document'");
      await workflow("define", { steps: [{ step: "page_info", save_as: "page" }] });
      await run({ action: "goto_url", tab_id, url });
      expect(await workflow("status")).toMatchObject({ status: "missing" });
      expect(await js("typeof globalThis.workflowMarker")).toBe("undefined");
      await run({ action: "goto_url", tab_id, url: `${url}wide` });
      await run({ action: "wait_for_load", tab_id });
      const names = ["one", "two", "three", "four"];
      const aggregate = await workflow("define", {
        max_steps: 4,
        steps: names.map((save_as) => ({ step: "extract", save_as })),
      });
      expect(aggregate).toMatchObject({
        status: "completed",
        results: {
          one: {
            text: expect.stringMatching(/^文{1000,1999}$/),
            text_truncated: true,
            next_offset: 2000,
          },
        },
      });
      expect(await workflow("status", { result: "one" })).toMatchObject({
        result_found: true,
        results: {
          one: { text: "文".repeat(2000), next_offset: 2000 },
        },
      });
    } finally {
      browser.close();
      await browser.whenClosed();
      await new Promise<void>((resolve) => local.close(() => resolve()));
    }
  },
);
