import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { launchChrome } from "../../src/host/platform/windows/browser/chromeSurfaceLaunch.ts";
import { parseBrowserArguments } from "../../src/host/tools/browser/protocol.ts";
import { createBrowser } from "../../src/host/tools/browser/session.ts";

const run = promisify(execFile);
const local = process.argv[2];
assert(process.platform === "win32" && local && process.env.LOCALAPPDATA === local);
const userDataDir = join(local, "CodexBun", "ChromeAutomation");
const powershell = join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe");
const button = `Sign in to local fixture ${randomUUID()}`;
const account = `Synthetic account ${randomUUID()}`;
const signedOut = "No synthetic session";
const cookie = `fixture_session=${randomUUID()}`;
let signIns = 0;
let authenticatedReads = 0;
const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; form-action 'self'");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.method === "GET" && req.url === "/login") {
    res.end(
      `<title>Local login fixture</title><form action="/login" method="post"><button>${button}</button></form>`,
    );
  } else if (req.method === "POST" && req.url === "/login") {
    signIns++;
    res.writeHead(303, {
      Location: "/account",
      "Set-Cookie": `${cookie}; Max-Age=3600; Path=/; HttpOnly; SameSite=Strict`,
    });
    res.end();
  } else if (req.method === "GET" && req.url === "/account") {
    const authenticated = req.headers.cookie === cookie;
    if (authenticated) authenticatedReads++;
    res.end(
      `<title>Local account fixture</title><main>${authenticated ? account : signedOut}</main>`,
    );
  } else {
    res.writeHead(404).end();
  }
});

function bounded<T>(promise: Promise<T>, timeout: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeout);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function ownedChromeCommand(pid: number, startedAfter: number, script: string) {
  await run(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
    $ErrorActionPreference = 'Stop'
    $chrome = [Diagnostics.Process]::GetProcessById(${pid})
    if ($chrome.ProcessName -ne 'chrome' -or
        $chrome.StartTime.ToUniversalTime() -lt [DateTimeOffset]::FromUnixTimeMilliseconds(${startedAfter}).UtcDateTime) {
      throw 'Chrome process identity does not match the fixture launch'
    }
    ${script}
  `,
    ],
    { windowsHide: true, timeout: 15_000 },
  );
}

const browser = createBrowser();
let login: Awaited<ReturnType<typeof launchChrome>> | undefined;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Same launcher as the settings entry point, with a process handle for the fixture.
  const startedAfter = Date.now();
  login = await launchChrome("login", AbortSignal.timeout(5_000));
  const pid = login.child.pid;
  assert(pid);
  const profileFlag = `--user-data-dir=${userDataDir}`;
  assert(login.child.spawnargs.includes(profileFlag), "Login must use the fixture's profile");
  assert(!login.child.spawnargs.some((arg) => arg.startsWith("--remote-debugging")));

  // Wait for this instance to own the profile before handing it a URL.
  await ownedChromeCommand(
    pid,
    startedAfter,
    `
    $deadline = [DateTime]::UtcNow.AddSeconds(6)
    do {
      $chrome.Refresh()
      if ($chrome.MainWindowHandle -ne 0) { exit 0 }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Owned login window did not open'
  `,
  );

  // Chrome forwards this URL only to the existing instance with the same user-data-dir.
  const navigate = spawn(
    login.child.spawnfile,
    [profileFlag, "--profile-directory=Default", `${origin}/login`],
    {
      cwd: dirname(login.child.spawnfile),
      stdio: "ignore",
      windowsHide: true,
    },
  );
  try {
    const [exitCode] = await bounded(
      once(navigate, "close"),
      8_000,
      "Chrome URL forwarding did not exit",
    );
    assert.equal(exitCode, 0);
  } finally {
    if (navigate.exitCode === null && navigate.signalCode === null) navigate.kill();
  }
  assert.equal(login.child.exitCode, null);
  await ownedChromeCommand(
    pid,
    startedAfter,
    `
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, '${button}')
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
      $chrome.Refresh()
      if ($chrome.MainWindowHandle -ne 0) {
        $window = [Windows.Automation.AutomationElement]::FromHandle($chrome.MainWindowHandle)
        $control = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
        if ($null -ne $control) {
          $control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
          exit 0
        }
      }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Local fixture sign-in button was not available in the owned Chrome window'
  `,
  );
  for (let retry = 0; authenticatedReads === 0 && retry < 40; retry++) await delay(100);
  assert.equal(signIns, 1);
  assert(
    authenticatedReads > 0,
    "The login window must read the signed-in account before it closes",
  );

  assert.equal(login.child.exitCode, null);
  assert.equal(login.child.signalCode, null);
  await ownedChromeCommand(
    pid,
    startedAfter,
    `if (-not $chrome.CloseMainWindow()) { throw 'Owned login window did not close' }`,
  );
  await bounded(login.exited, 8_000, "Login Chrome did not exit and release its profile");
  assert.equal(login.child.exitCode, 0, "The login process must have exited normally");

  const readsBeforeRelaunch = authenticatedReads;
  const read = async (profile: "saved" | "fresh") => {
    const result = await browser.call(
      parseBrowserArguments({
        session: profile,
        profile,
        actions: [
          { action: "new_tab", url: `${origin}/account` },
          { action: "wait_for_load" },
          { action: "page_info" },
        ],
      }),
      AbortSignal.timeout(12_000),
      { launch: async () => {}, action: async () => {} },
    );
    const observation = JSON.parse(result.text);
    assert.equal(observation.success, true, JSON.stringify(observation));
    return observation.results.find((entry: { action: string }) => entry.action === "page_info")
      ?.value;
  };
  assert.equal((await read("saved"))?.text, account);
  assert(
    authenticatedReads > readsBeforeRelaunch,
    "Relaunch must send the same session cookie to the server",
  );
  assert.equal(
    (await read("fresh"))?.text,
    signedOut,
    "A fresh profile must not inherit this login",
  );
  assert.equal(signIns, 1, "The app-managed session must reuse, not repeat, sign-in");
} finally {
  browser.close();
  try {
    if (login && login.child.exitCode === null && login.child.signalCode === null)
      login.child.kill();
    await bounded(
      Promise.all([browser.whenClosed(), login?.exited]),
      8_000,
      "Fixture Chrome cleanup timed out",
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
console.log("saved-profile login reuse verified");
