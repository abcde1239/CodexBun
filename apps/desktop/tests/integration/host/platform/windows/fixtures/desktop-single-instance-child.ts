import { writeSync } from "node:fs";
import { createInterface } from "node:readline";

const identity = process.argv[2] ?? "";
if (!/^codexbun-single-instance-qa-[a-f0-9-]{36}$/u.test(identity)) {
  throw new Error("The single-instance fixture requires an isolated QA identity");
}

function report(event: string, details: { acquired?: boolean } = {}) {
  writeSync(
    1,
    `single-instance-qa ${JSON.stringify({ event, pid: process.pid, at: Date.now(), ...details })}\n`,
  );
}

const { acquireDesktopInstance } = await import("@host/platform/windows/singleInstance.ts");
const commands = createInterface({ input: process.stdin, crlfDelay: Infinity });
report("ready");
for await (const command of commands) {
  if (command === "close") {
    report("closing");
    process.exit(0);
  }
  const start = /^start (\d+)$/u.exec(command);
  if (!start) throw new Error(`Unexpected fixture command: ${command}`);
  await Bun.sleep(Math.max(0, Number(start[1]) - Date.now()));
  report("started");
  const acquired = await acquireDesktopInstance(identity, () => report("activated"));
  report("acquired", { acquired });
  if (!acquired) process.exit(0);
}
