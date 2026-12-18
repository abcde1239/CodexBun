import { afterEach, expect, test } from "vite-plus/test";
import { realpathSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { navigateReviewSymbol } from "@host/tools/files/reviewNavigation.ts";
import type { ReviewSymbolRequest } from "@shared/workspace/projectReview.ts";

let root: string;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test("resolves TS declarations and JS alias references across files without reading unrelated same-name symbols", async () => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-review-symbol-")));
  mkdirSync(join(root, "lib"));
  writeFileSync(join(root, "lib", "api.ts"), "export function paint() { return 1; }\r\n");
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { paths: { "@lib/*": ["./lib/*"] } } }),
  );
  writeFileSync(join(root, "consumer.js"), "import {paint as run} from '@lib/api';\r\nrun();\r\n");
  writeFileSync(join(root, "other.ts"), "export function paint() { return 2; }\npaint();\n");
  const input: ReviewSymbolRequest = {
    workspacePath: root,
    path: "consumer.js",
    line: 2,
    column: 2,
    lineText: "run();",
    action: "definition",
  };
  const query = (args: Partial<ReviewSymbolRequest>) =>
    navigateReviewSymbol(root, { ...input, ...args }, () => {});
  const definitions = await query({});
  expect(definitions).toEqual({
    locations: [
      expect.objectContaining({
        path: "lib/api.ts",
        line: 1,
        column: 17,
        context: ["export function paint() { return 1; }", ""],
      }),
    ],
    partial: false,
  });
  const refs = await query({
    path: "lib/api.ts",
    line: 1,
    column: 17,
    lineText: "export function paint() { return 1; }",
    action: "references",
  });
  expect(refs.locations).toContainEqual(expect.objectContaining({ path: "consumer.js", line: 2 }));
  expect(refs.locations.some((loc) => loc.path === "other.ts")).toBe(false);
  await expect(query({ lineText: "different()" })).rejects.toThrow("不一致");
  await expect(query({ path: "../other.ts" })).rejects.toThrow("无效");
});
