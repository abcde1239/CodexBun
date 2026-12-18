import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveCodexCommand } from "../../src/host/codex/runtime/launchCommand.ts";

type Call = {
  name: string;
  namespace?: string;
  arguments: Record<string, unknown>;
  marker: string;
};
type Plan = {
  allowGeneratedPrompt?: boolean;
  label: string;
  prompt: string;
  advertised: string[];
  call?: Call;
  receipts?: unknown[];
  reviewerDecision?: "allow" | "deny";
};
type WireItem = {
  type?: string;
  role?: string;
  content?: { text?: string }[];
  call_id?: string;
  output?: unknown;
};
type WireTool = { name?: string; tools?: WireTool[] };

export async function loopbackEnvironment(options: { shell?: boolean } = {}) {
  const arg = process.env.CODEXBUN_REPLAY_BINARY;
  const binary = arg ? resolve(arg) : undefined;
  const { file, prefix } = resolveCodexCommand(binary);
  const root = await mkdtemp(join(tmpdir(), "codexbun-mgmt-"));
  const home = join(root, "home");
  const project = join(root, "project");
  await mkdir(home);
  await mkdir(project);
  const cwd = await realpath(project);
  for (const key of Object.keys(process.env)) {
    if (/OPENAI|CHATGPT|ANTHROPIC|^CODEX_|^AWS_|^AZURE_|^GITHUB_TOKEN$|^GH_TOKEN$/i.test(key))
      delete process.env[key];
  }
  Object.assign(process.env, {
    CODEX_HOME: home,
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    ALL_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1,localhost",
  });
  const version = execFileSync(file, [...prefix, "--version"], {
    encoding: "utf8",
    cwd,
    windowsHide: true,
    timeout: 8000,
  }).trim();
  assert.equal(version, "codex-cli 0.172.0");
  const active = new Map<string, Plan & { count: number; callId: string }>();
  const providerRequests: object[] = [];
  const providerErrors: string[] = [];
  const provider = createServer(async (req, res) => {
    try {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/responses");
      assert.equal(req.headers.authorization, undefined);
      const body = [];
      for await (const chunk of req) body.push(chunk as Buffer);
      const payload = JSON.parse(Buffer.concat(body).toString()) as {
        input: WireItem[];
        tools?: WireTool[];
        model: string;
        text?: { format?: { schema?: { properties?: { outcome?: unknown } } } };
      };
      const lastUser = payload.input.findLast(
        (item) => item.type === "message" && item.role === "user",
      );
      const prompt = lastUser?.content?.map((item) => item.text ?? "").join("");
      const isReview = !!payload.text?.format?.schema?.properties?.outcome;
      const plan =
        (isReview ? [...active.values()].find((value) => value.reviewerDecision) : undefined) ??
        active.get(prompt ?? "") ??
        [...active.values()].find((value) => value.allowGeneratedPrompt);
      assert(plan, `Unexpected Responses request: ${prompt}`);
      const names = (payload.tools ?? []).flatMap((tool) => [
        tool.name,
        ...(tool.tools ?? []).flatMap((x) => [x.name, `${tool.name}__${x.name}`]),
      ]);
      const expected = isReview ? [] : plan.advertised;
      const advertised = expected.filter((name) => names.includes(name));
      assert.deepEqual(
        advertised,
        expected,
        JSON.stringify({ label: plan.label, keys: Object.keys(payload), tools: payload.tools }),
      );
      if (!plan.allowGeneratedPrompt && !isReview)
        assert(
          JSON.stringify(payload.input).includes(plan.prompt),
          "Provider did not receive the user prompt",
        );
      const count = isReview ? 0 : ++plan.count;
      const output = payload.input.find(
        (item) => item.type === "function_call_output" && item.call_id === plan.callId,
      );
      providerRequests.push({
        label: isReview ? plan.label + "-reviewer" : plan.label,
        count,
        model: payload.model,
        advertised,
        presentToolNames: names.filter(Boolean),
        functionResult: output?.output,
      });
      const id = "fixture-response-" + providerRequests.length;
      function emit(event: Record<string, unknown>, sequence_number: number) {
        res.write(
          `event: ${String(event.type)}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`,
        );
      }
      let item: Record<string, unknown>;
      if (isReview) {
        item = {
          id: id + "-message",
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [
            { type: "output_text", text: JSON.stringify({ outcome: plan.reviewerDecision }) },
          ],
        };
      } else if (plan.call && count === 1) {
        assert(
          names.includes(
            plan.call.namespace ? `${plan.call.namespace}__${plan.call.name}` : plan.call.name,
          ),
          `Engine did not advertise ${plan.call.name}`,
        );
        item = {
          type: "function_call",
          name: plan.call.name,
          ...(plan.call.namespace ? { namespace: plan.call.namespace } : {}),
          call_id: plan.callId,
          arguments: JSON.stringify(plan.call.arguments),
        };
      } else {
        assert.equal(count, plan.call ? 2 : 1);
        if (plan.call) {
          assert(output, "No correlated output in the follow-up model request");
          if (plan.call.marker)
            assert(
              JSON.stringify(output?.output).includes(plan.call.marker),
              JSON.stringify(output?.output),
            );
          plan.receipts?.push(output.output);
        }
        item = {
          id: id + "-message",
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: "本地回放已完成该请求。" }],
        };
      }
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      emit({ type: "response.created", response: { id } }, 0);
      emit({ type: "response.output_item.done", output_index: 0, item }, 1);
      emit(
        {
          type: "response.completed",
          response: {
            id,
            status: "completed",
            usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 },
          },
        },
        2,
      );
      res.end();
    } catch (error) {
      providerErrors.push(String(error));
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const endpoint = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
  await writeFile(
    join(home, "config.toml"),
    `
model_provider="fixture"
model="gpt-5.4"
cli_auth_credentials_store="file"
chatgpt_base_url="http://127.0.0.1:1/"
check_for_update_on_startup=false
web_search="disabled"
[model_providers.fixture]
name="Loopback replay"
base_url="${endpoint}"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
request_max_retries=0
stream_max_retries=0
[analytics]
enabled=false
[feedback]
enabled=false
[features]
shell_snapshot=false
shell_tool=${options.shell === true}
[memories]
use_memories=false
generate_memories=false
`,
  );
  return {
    root,
    cwd,
    binary,
    version,
    providerRequests,
    providerErrors,
    async replay(plan: Plan, send: (text: string) => Promise<unknown>) {
      assert(!active.has(plan.prompt));
      const session = { ...plan, count: 0, callId: randomUUID() };
      active.set(plan.prompt, session);
      try {
        await send(plan.prompt);
        assert.deepEqual(providerErrors, []);
        assert.equal(session.count, plan.call ? 2 : 1);
      } finally {
        active.delete(plan.prompt);
      }
    },
    async close() {
      provider.closeAllConnections();
      await new Promise<void>((done) => provider.close(() => done()));
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}
