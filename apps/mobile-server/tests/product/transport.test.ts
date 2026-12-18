import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vite-plus/test";
it("routes authorized notification wakes to an Expo-compatible HTTP receiver", () => {
  execFileSync(
    "bun",
    ["--no-env-file", fileURLToPath(new URL("../support/notificationPush.ts", import.meta.url))],
    { timeout: 8000 },
  );
}, 10000);
it("authenticates each transport role and preserves the snapshot after socket close", () => {
  execFileSync("bun", [fileURLToPath(new URL("../support/transport.ts", import.meta.url))], {
    timeout: 5000,
  });
});

it("reconnects to mobile submissions without redispatch after a lost response or an unknown receipt", () => {
  execFileSync(
    "bun",
    [
      "--no-env-file",
      fileURLToPath(new URL("../support/transport.ts", import.meta.url)),
      "--chat-reconnect",
    ],
    { timeout: 8000 },
  );
}, 10000);

it("pairs a mobile client and decides an existing desktop command only on its authorized thread", () => {
  execFileSync(
    "bun",
    ["--no-env-file", fileURLToPath(new URL("../support/pairedApprovals.mjs", import.meta.url))],
    {
      timeout: 10000,
    },
  );
}, 12000);
