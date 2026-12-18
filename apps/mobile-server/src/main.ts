import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { serveMobile } from "./serve.ts";
const root = fileURLToPath(new URL("../../mobile/dist/", import.meta.url));
if (!(await Bun.file(join(root, "index.html")).exists()))
  throw new Error("Build mobile first: vp run mobile#build");
const server = serveMobile(
  root,
  Number(process.env.MOBILE_PORT ?? 8787),
  process.env.MOBILE_HOST_TOKEN ?? "",
  process.env.MOBILE_READ_TOKEN ?? "",
);
console.info(`CodexBun mobile relay: ${server.url.origin}`);
