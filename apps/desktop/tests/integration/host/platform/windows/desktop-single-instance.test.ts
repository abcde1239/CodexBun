import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vite-plus/test";

const workspace = fileURLToPath(new URL("../../../../../", import.meta.url));
const fixture = fileURLToPath(
  new URL("./fixtures/desktop-single-instance-child.ts", import.meta.url),
);
const timeout = 5_000;
const windowsTest = test.skipIf(process.platform !== "win32");

type Observation = {
  event: "ready" | "started" | "acquired" | "activated" | "closing";
  at: number;
  pid: number;
  acquired?: boolean;
};

function spawnContender(bunExecutable: string, identity: string) {
  const child = spawn(bunExecutable, [fixture, identity], {
    cwd: workspace,
    stdio: "pipe",
    windowsHide: true,
  });
  const observations: Observation[] = [];
  let stderr = "";
  let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  child.on("error", (error) => (stderr += error.message));
  child.stdin.on("error", (error) => (stderr += error.message));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const prefix = "single-instance-qa ";
    if (line.startsWith(prefix))
      observations.push(JSON.parse(line.slice(prefix.length)) as Observation);
  });
  child.once("close", (code, signal) => {
    exit = { code, signal };
  });

  function waitFor(event: Observation["event"], count = 1) {
    return vi.waitFor(
      () => {
        const observation = observations.filter((current) => current.event === event)[count - 1];
        expect(observation, stderr || `child ${child.pid} did not emit ${event}`).toBeDefined();
        return observation!;
      },
      { timeout },
    );
  }

  return {
    child,
    waitForExit: () =>
      vi.waitFor(
        () => {
          expect(exit, stderr || `child ${child.pid} did not exit`).toBeDefined();
          return exit!;
        },
        { timeout },
      ),
    waitFor,
    trace: () => ({ pid: child.pid, observations, exit, stderr }),
  };
}

type Contender = ReturnType<typeof spawnContender>;

async function runIsolated(
  scenario: string,
  exercise: (start: (count: number) => Promise<Contender[]>) => Promise<void>,
) {
  const identity = `codexbun-single-instance-qa-${randomUUID()}`;
  // A PATH entry can be a launcher that spawns a separate Bun process on Windows.
  const bunExecutable = execFileSync("bun", ["-e", "process.stdout.write(process.execPath)"], {
    cwd: workspace,
    encoding: "utf8",
    timeout,
    windowsHide: true,
  }).trim();
  const children: Contender[] = [];
  async function start(count: number) {
    const contenders = Array.from({ length: count }, () => spawnContender(bunExecutable, identity));
    children.push(...contenders);
    await Promise.all(
      contenders.map(async (contender) => {
        expect((await contender.waitFor("ready")).pid).toBe(contender.child.pid);
      }),
    );
    const startAt = Date.now() + 75;
    for (const { child } of contenders) child.stdin.write(`start ${startAt}\n`);
    return contenders;
  }

  try {
    await exercise(start);
  } finally {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    try {
      await Promise.all(children.map((contender) => contender.waitForExit()));
    } finally {
      if (process.env.CODEXBUN_SINGLE_INSTANCE_QA_TRACE === "1") {
        console.info(
          JSON.stringify({ scenario, identity, children: children.map((child) => child.trace()) }),
        );
      }
    }
  }
}

async function closeNormally(contender: Contender) {
  contender.child.stdin.write("close\n");
  await contender.waitFor("closing");
  expect(await contender.waitForExit()).toEqual({ code: 0, signal: null });
}

windowsTest(
  "elects one owner, delivers repeated activations and reacquires after a normal exit",
  async () => {
    await runIsolated("race, repeated activation, normal exit", async (start) => {
      const initial = await start(2);
      const results = await Promise.all(initial.map((contender) => contender.waitFor("acquired")));
      expect(
        results.map(({ acquired }) => acquired),
        JSON.stringify(results),
      ).toEqual(expect.arrayContaining([false, true]));
      expect(new Set(results.map(({ pid }) => pid)).size).toBe(2);
      const owner = initial[results.findIndex(({ acquired }) => acquired === true)];
      const secondary = initial[results.findIndex(({ acquired }) => acquired === false)];
      expect(await secondary.waitForExit()).toEqual({ code: 0, signal: null });
      await owner.waitFor("activated");

      const burst = await start(3);
      for (const contender of burst) {
        expect((await contender.waitFor("acquired")).acquired).toBe(false);
        expect(await contender.waitForExit()).toEqual({ code: 0, signal: null });
      }
      await owner.waitFor("activated", 4);
      await closeNormally(owner);
      expect(owner.trace().observations.filter(({ event }) => event === "activated")).toHaveLength(
        4,
      );
      for (const contender of [secondary, ...burst]) {
        expect(contender.trace().observations.some(({ event }) => event === "activated")).toBe(
          false,
        );
      }

      const [replacement] = await start(1);
      expect((await replacement.waitFor("acquired")).acquired).toBe(true);
      await closeNormally(replacement);
    });
  },
  35_000,
);

windowsTest(
  "reacquires after forced termination and activates the replacement",
  async () => {
    await runIsolated("forced termination and recovery", async (start) => {
      const [owner] = await start(1);
      expect((await owner.waitFor("acquired")).acquired).toBe(true);
      expect(owner.child.kill("SIGKILL")).toBe(true);
      expect((await owner.waitForExit()).signal).toBe("SIGKILL");
      expect(owner.trace().observations.some(({ event }) => event === "closing")).toBe(false);

      const [replacement] = await start(1);
      expect((await replacement.waitFor("acquired")).acquired).toBe(true);
      const [secondary] = await start(1);
      expect((await secondary.waitFor("acquired")).acquired).toBe(false);
      expect(await secondary.waitForExit()).toEqual({ code: 0, signal: null });
      await replacement.waitFor("activated");
      await closeNormally(replacement);
      expect(
        replacement.trace().observations.filter(({ event }) => event === "activated"),
      ).toHaveLength(1);
      expect(secondary.trace().observations.some(({ event }) => event === "activated")).toBe(false);
    });
  },
  35_000,
);
