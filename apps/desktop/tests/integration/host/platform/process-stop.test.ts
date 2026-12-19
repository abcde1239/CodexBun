import { EventEmitter } from "node:events";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { runCommand } from "@host/platform/process/commandProcess.ts";
import { watchProcessClose } from "@host/platform/process/processStop.ts";
import { runGit } from "@host/tools/git/process.ts";
import { managedPairingModes } from "@host/app/mobile/managedPairingModes.ts";
import { startManagedMobileService } from "@host/app/mobile/managedService.ts";

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn, execFile }));

function childProcess(pid?: number) {
  const child = Object.assign(new EventEmitter(), {
    pid,
    exitCode: null as number | null,
    signalCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true), // Acknowledges dispatch but does not produce close.
    unref: vi.fn(),
  });
  spawn.mockReturnValue(child);
  return child;
}

beforeEach(() => {
  spawn.mockReset();
  execFile.mockReset();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("a code-zero close after the command deadline still reports a timeout", async () => {
  const child = childProcess();
  const output = vi.fn();
  const result = runCommand("fake", [], {
    cwd: process.cwd(),
    output,
    signal: new AbortController().signal,
    timeoutMs: 100,
  });
  child.stdout.write("partial");
  await vi.advanceTimersByTimeAsync(100);
  child.stdout.write("late stdout");
  child.stderr.write("late stderr");
  child.emit("close", 0);
  expect(output).toHaveBeenCalledExactlyOnceWith("partial");
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  await expect(result).resolves.toMatchObject({
    stdout: "partial",
    exitCode: null,
    stop: { reason: "timed-out", termination: "confirmed" },
  });
});

test("an aborted command returns after bounded cleanup even when the child never closes", async () => {
  const child = childProcess();
  const controller = new AbortController();
  const result = runCommand("fake", [], { cwd: process.cwd(), signal: controller.signal });
  controller.abort();
  await vi.runAllTimersAsync();
  await expect(result).resolves.toMatchObject({
    exitCode: null,
    stop: { reason: "cancelled", termination: "unconfirmed" },
  });
  expect(child.unref).toHaveBeenCalledOnce();
  expect(child.stdout.destroyed).toBe(true);
});

test("a long-lived owner can still observe close after its stop deadline", async () => {
  const child = childProcess();
  const owner = watchProcessClose(child as unknown as Parameters<typeof watchProcessClose>[0]);
  const stop = owner.stop({ graceMs: 100, forceWaitMs: 100 });
  await vi.advanceTimersByTimeAsync(99);
  expect(child.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(101);
  await expect(stop).resolves.toBe("unconfirmed");
  expect(child.kill).toHaveBeenCalledOnce();
  child.emit("close", null);
  await expect(owner.closed).resolves.toBeNull();
  await expect(owner.stop()).resolves.toBe("confirmed");
  expect(child.kill).toHaveBeenCalledOnce();
});

test.skipIf(process.platform !== "win32")(
  "a Windows taskkill failure falls back to direct termination and still waits for close",
  async () => {
    const systemRoot = String.raw`C:\Windows`;
    vi.stubEnv("SystemRoot", systemRoot);
    const child = childProcess(4321);
    const owner = watchProcessClose(child as unknown as Parameters<typeof watchProcessClose>[0]);
    const stop = owner.stop({ forceWaitMs: 100 });
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      join(systemRoot, "System32", "taskkill.exe"),
      ["/PID", "4321", "/T", "/F"],
      { windowsHide: true, timeout: 100 },
      expect.any(Function),
    );
    expect(child.kill).not.toHaveBeenCalled();
    const finishTaskkill = execFile.mock.calls[0][3] as (error: Error) => void;
    finishTaskkill(new Error("taskkill failed"));
    expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    await vi.advanceTimersByTimeAsync(100);
    await expect(stop).resolves.toBe("unconfirmed");
    child.emit("close", null);
    await expect(owner.closed).resolves.toBeNull();
  },
);

test("Git times out even if the kill is accepted but no close arrives", async () => {
  const child = childProcess();
  const result = expect(runGit("fake", [], 20)).rejects.toMatchObject({
    reason: "timed-out",
    termination: "unconfirmed",
  });
  await vi.runAllTimersAsync();
  await result;
  expect(child.kill).toHaveBeenCalledOnce();
});

test("Git only returns the bounded output after a confirmed close", async () => {
  const child = childProcess();
  const pending = runGit("fake", [], 3);
  child.stdout.write("abcdef");
  child.emit("close", null);
  await expect(pending).resolves.toEqual({
    bytes: Buffer.from("abc"),
    truncated: true,
    code: null,
  });

  const stuck = childProcess();
  const result = expect(runGit("fake", [], 3)).rejects.toMatchObject({
    reason: "output-limit",
    termination: "unconfirmed",
  });
  stuck.stdout.write("abcdef");
  await vi.runAllTimersAsync();
  await result;
});

test("managed mobile shutdown shares its receipt and waits for EOF to lead to close", async () => {
  const child = childProcess();
  const service = startManagedMobileService({});
  const stop = service.close();
  let settled = false;
  void stop.then(() => {
    settled = true;
  });
  expect(service.close()).toBe(stop);
  await vi.advanceTimersByTimeAsync(1000);
  expect(child.stdin.writableEnded).toBe(true);
  expect(settled).toBe(false);
  expect(child.kill).not.toHaveBeenCalled();
  child.emit("close", 0);
  await expect(stop).resolves.toBe("confirmed");
  expect(child.kill).not.toHaveBeenCalled();
});

test("managed mobile shutdown cancels a delayed retry without starting another process", async () => {
  const child = childProcess();
  const service = startManagedMobileService({ MOBILE_QUICK_TUNNEL: "1" });
  child.emit("close", 73);
  await vi.advanceTimersByTimeAsync(1000);
  expect(service.status()).toContain("429");
  await expect(service.close()).resolves.toBe("confirmed");
  await vi.runAllTimersAsync();
  expect(spawn).toHaveBeenCalledOnce();
  expect(child.kill).not.toHaveBeenCalled();
});

test("managed mobile shutdown attempts termination when EOF is ignored", async () => {
  const child = childProcess();
  const service = startManagedMobileService({});
  const stop = service.close();
  await vi.runAllTimersAsync();
  expect(child.stdin.writableEnded).toBe(true);
  expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  expect(child.unref).toHaveBeenCalledOnce();
  await expect(stop).resolves.toBe("unconfirmed");
  expect(service.close()).toBe(stop);
  expect(service.status()).toContain("未确认");
  child.emit("close", 0);
  await vi.runAllTimersAsync();
  await expect(service.close()).resolves.toBe("confirmed");
  expect(spawn).toHaveBeenCalledOnce();
});

const startLan = { action: "start", address: "192.168.42.7" } as const;

async function timeOutFixedToLan() {
  const env = { MOBILE_PAIR_PORT: "8790", MOBILE_PUBLIC_ORIGIN: "https://fixed.example.test" };
  const fixed = childProcess();
  const verify = vi.fn(async () => true);
  const modes = managedPairingModes(env, undefined, { addresses: () => [startLan.address] });
  modes.start();
  fixed.stdout.write("CODEXBUN_MOBILE_READY\n");
  const rejection = expect(modes.changeLan(startLan, verify)).rejects.toThrow(/未确认/);
  await vi.runAllTimersAsync();
  await rejection;
  expect(spawn).toHaveBeenCalledOnce();
  expect(verify).not.toHaveBeenCalled();
  return { env, fixed, modes, verify };
}

test("a timed-out fixed-to-LAN switch restores only fixed on late close and permits a fresh switch", async () => {
  const { env, fixed, modes, verify } = await timeOutFixedToLan();
  fixed.exitCode = 0;
  fixed.emit("exit", 0);
  await expect(modes.changeLan(startLan, verify)).rejects.toThrow();
  expect(spawn).toHaveBeenCalledOnce();

  const restored = childProcess();
  fixed.emit("close", 0);
  await vi.advanceTimersByTimeAsync(120000);
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(spawn.mock.calls[1][2].env).toEqual(env);
  expect(modes.lanAddress()).toBeUndefined();
  expect(verify).not.toHaveBeenCalled();

  restored.stdout.write("CODEXBUN_MOBILE_READY\n");
  const lan = childProcess();
  const changed = modes.changeLan(startLan, verify);
  restored.emit("close", 0);
  await vi.advanceTimersByTimeAsync(0);
  lan.stdout.write("CODEXBUN_MOBILE_READY\n");
  await changed;
  expect(spawn).toHaveBeenCalledTimes(3);
  expect(spawn.mock.calls[2][2].env.MOBILE_LAN_ADDRESS).toBe(startLan.address);
  expect(verify).toHaveBeenCalledExactlyOnceWith(startLan.address);
  const shutdown = modes.close();
  lan.emit("close", 0);
  await expect(shutdown).resolves.toBe("confirmed");
  expect(spawn).toHaveBeenCalledTimes(3);
});

test("desktop shutdown suppresses fixed recovery from a timed-out switch", async () => {
  const { fixed, modes, verify } = await timeOutFixedToLan();
  await expect(modes.close()).resolves.toBe("unconfirmed");
  fixed.emit("close", 0);
  await vi.runAllTimersAsync();
  expect(spawn).toHaveBeenCalledOnce();
  expect(verify).not.toHaveBeenCalled();
});

test("managed LAN readiness is bounded and closed LAN children never retry", async () => {
  const child = childProcess();
  const service = startManagedMobileService({
    MOBILE_LAN_ADDRESS: "192.168.42.7",
    MOBILE_PAIR_PORT: "0",
  });
  const ready = service.ready();
  await vi.advanceTimersByTimeAsync(8000);
  await expect(ready).resolves.toBe(false);
  child.emit("close", 76);
  await expect(service.lanExit).resolves.toBe(76);
  await vi.advanceTimersByTimeAsync(120000);
  expect(spawn).toHaveBeenCalledOnce();
  await expect(service.close()).resolves.toBe("confirmed");
});

test("LAN readiness follows the mobile child's readiness marker, not tunnel output", async () => {
  const child = childProcess();
  const service = startManagedMobileService({ MOBILE_LAN_ADDRESS: "192.168.42.7" });
  child.stdout.write("CODEXBUN_TUNNEL_ALLOCATED\n");
  expect(service.status()).toContain("正在启动临时局域网");
  child.stdout.write("CODEXBUN_MOBILE_READY\n");
  await expect(service.ready()).resolves.toBe(true);
  child.emit("close", 1);
  await expect(service.lanExit).resolves.toBe(1);
  expect(service.status()).toContain("已停止");
});
