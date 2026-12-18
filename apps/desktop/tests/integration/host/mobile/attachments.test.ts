import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vite-plus/test";

it("bridges mobile attachments over authenticated loopback and isolates previews and receipts", () => {
  const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  execFileSync(
    "bun",
    [`--tsconfig=${file("../../../../tsconfig.json")}`, file("./attachments.bun.ts")],
    { timeout: 12000, stdio: "inherit" },
  );
}, 15000);
