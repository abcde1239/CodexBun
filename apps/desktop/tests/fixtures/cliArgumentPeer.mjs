import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--version") {
  console.log("codex-cli 0.172.0");
} else {
  for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line);
    if (request.id === undefined) continue;
    const result = request.method === "config/read" ? { data: args } : {};
    console.log(JSON.stringify({ id: request.id, result }));
  }
}
