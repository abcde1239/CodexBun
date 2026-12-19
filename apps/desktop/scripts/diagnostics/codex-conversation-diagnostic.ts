import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { openConversation } from "../../src/host/codex/client/conversation.ts";

const [binary, workspace, ...prompts] = process.argv.slice(2);
if (!binary || !workspace) {
  throw new Error(
    'From the repository root: bun run apps/desktop/scripts/diagnostics/codex-conversation-diagnostic.ts <codex executable> <workspace> ["first prompt" "follow-up" ...]',
  );
}
const controller = new AbortController();
const stop = () => controller.abort();
process.once("SIGINT", stop);
let streamed = false;
const session = await openConversation({
  binary: resolve(binary),
  workspace,
  signal: prompts.length
    ? AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)])
    : controller.signal,
  onEvent(event) {
    if (event.type === "delta") {
      streamed = true;
      process.stdout.write(event.text);
    } else if (event.type === "message") {
      console.log(streamed ? "" : event.text);
      streamed = false;
    } else {
      console.log(JSON.stringify(event));
    }
  },
});
try {
  if (prompts.length) {
    for (const prompt of prompts) await session.sendMessage(prompt);
  } else {
    const input = createInterface({
      input: process.stdin,
      output: process.stdout,
      signal: controller.signal,
      crlfDelay: Infinity,
    });
    input.once("SIGINT", stop);
    try {
      if (process.stdin.isTTY) input.prompt();
      for await (const text of input) {
        if (text.trim()) await session.sendMessage(text);
        if (process.stdin.isTTY) input.prompt();
      }
    } finally {
      input.close();
    }
  }
} finally {
  process.removeListener("SIGINT", stop);
  await session.close();
}
