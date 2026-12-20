import { expect, test } from "vite-plus/test";
import { portableHost } from "../../../scripts/windows-installer/portable-host.mjs";

test("relocates only bundled TypeScript metadata and fails closed on other build paths", () => {
  const root = String.raw`D:\sample\project`;
  const dir = root + String.raw`\node_modules\typescript\lib`;
  const metadata = `var __dirname = ${JSON.stringify(dir)}, __filename = ${JSON.stringify(dir + "\\typescript.js")};`;
  expect(portableHost(metadata, [root])).toBe(
    "var __dirname = import.meta.dir, __filename = import.meta.path;",
  );
  expect(() => portableHost(metadata + JSON.stringify(root), [root])).toThrow();
  expect(() => portableHost('const path="d:/sample/project/src";', [root])).toThrow();
  expect(portableHost('const path="./src";', [root])).toBe('const path="./src";');
});
