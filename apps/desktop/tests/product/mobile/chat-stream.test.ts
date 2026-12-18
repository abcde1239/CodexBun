import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vite-plus/test";
it("streams partial text, resumes without submission and closes revoked sockets", () => {
  const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  execFileSync(
    "bun",
    [`--tsconfig=${file("../../../tsconfig.json")}`, file("./chat-stream.bun.ts")],
    { timeout: 10000 },
  );
}, 12000);

it("reconciles durable mobile receipts through authenticated GET and watch after a host restart", () => {
  const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  execFileSync(
    "bun",
    [`--tsconfig=${file("../../../tsconfig.json")}`, file("./chat-recovery.bun.ts")],
    { timeout: 12000, stdio: "inherit" },
  );
}, 15000);
