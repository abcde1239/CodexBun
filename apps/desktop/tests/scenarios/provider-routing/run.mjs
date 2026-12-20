// Run with Bun and a managed artifact directory. Uses only synthetic credentials and loopback HTTP.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  createProviderStore,
  installProviderStore,
} from "../../../src/host/codex/providers/providerStore.ts";
import { openConversation } from "../../../src/host/codex/client/conversation.ts";
import { checkProviderSource } from "../../../src/host/codex/client/appServer.ts";
import { fetchComposerModels } from "../../../src/host/codex/runtime/composerModels.ts";
import { createSideChat } from "../../../src/host/workspace/sidechat/controller.ts";
import { mobileCreation } from "../../../src/host/app/mobile/creation.ts";
import { createThreadStore } from "../../../src/host/workspace/threads/store/threadStore.ts";
import { createWindowWorkspace } from "../../../src/host/workspace/createWindowWorkspace.ts";

const out = resolve(process.argv[2]);
assert.equal(JSON.parse(readFileSync(join(out, "run.json"))).id, basename(out));
const root = mkdtempSync(join(out, "endpoint-"));
const home = join(root, "home"),
  workspace = join(root, "workspace");
mkdirSync(home);
mkdirSync(workspace);
for (const k of Object.keys(process.env))
  if (
    ![
      "PATH",
      "SYSTEMROOT",
      "WINDIR",
      "TEMP",
      "TMP",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "COMSPEC",
      "PATHEXT",
    ].includes(k.toUpperCase())
  )
    delete process.env[k];
process.env.CODEX_HOME = home;
const errors = [];
let toolPhase = "idle";
function endpoint(model, chat = false) {
  const token = randomUUID();
  const sent = [];
  let calls = 0,
    reject = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/v1/models") {
        if (req.headers.get("authorization") !== "Bearer " + token)
          return new Response(null, { status: 401 });
        return Response.json({ data: [{ id: model }, { id: model + "-alt" }] });
      }
      if (new URL(req.url).pathname !== (chat ? "/v1/chat/completions" : "/v1/responses"))
        return new Response(null, { status: 404 });
      calls++;
      const body = await req.json();
      sent.push(body.model);
      if (
        ![model, model + "-alt"].includes(body.model) ||
        req.headers.get("authorization") !== "Bearer " + token
      )
        errors.push("model or credential mismatch");
      if (reject) return new Response(null, { status: 401 });
      if (chat) {
        if (
          !body.stream ||
          !body.messages.some((m) => m.role === "user") ||
          !body.tools.every((t) => t.type === "function")
        )
          errors.push("bad Chat request");
        let choice = { index: 0, delta: { content: "OK" }, finish_reason: "stop" };
        if (toolPhase === "request") {
          const name = "list_agent_models";
          if (!body.tools.some((t) => t.function.name === name))
            errors.push("missing read-only tool");
          choice = {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_fixture",
                  type: "function",
                  function: { name, arguments: "{}" },
                },
              ],
            },
            finish_reason: "tool_calls",
          };
          toolPhase = "result";
        } else if (toolPhase === "result") {
          const result = body.messages.find(
            (m) => m.role === "tool" && m.tool_call_id === "call_fixture",
          );
          if (!result?.content) errors.push("missing tool result");
          toolPhase = "done";
        }
        const chunks = [{ choices: [choice] }];
        return new Response(
          chunks.map((c) => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const id = "resp_fixture",
        item = {
          type: "message",
          id: "msg_fixture",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "OK" }],
        };
      const events = [
        { type: "response.created", response: { id } },
        { type: "response.output_item.done", output_index: 0, item },
        {
          type: "response.completed",
          response: {
            id,
            status: "completed",
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          },
        },
      ];
      return new Response(
        events.map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return {
    sent,
    token,
    model,
    url: server.url.href + "v1",
    count: () => calls,
    deny: () => {
      reject = true;
    },
    stop: () => server.stop(true),
  };
}
const shared = endpoint("fixture-shared"),
  priv = endpoint("fixture-private"),
  another = endpoint("fixture-another", true);
const config =
  'model = "fixture-shared"\nmodel_provider = "fixture"\n[model_providers.fixture]\nname="Fixture"\nwire_api="responses"\nbase_url="' +
  shared.url +
  '"\nenv_key="FIXTURE_SHARED_TOKEN"\n';
const configPath = join(home, "config.toml");
writeFileSync(configPath, config);
process.env.FIXTURE_SHARED_TOKEN = shared.token;
process.env.CODEXBUN_ENGINE_ENV_ALLOWLIST = "FIXTURE_SHARED_TOKEN";
const service = "CodexBun.fixture." + randomUUID(),
  store = createProviderStore(root, Bun.secrets, service);
installProviderStore(store);
const profiles = [];
const main = async (options, resumeThreadId) => {
  const session = await openConversation({
    workspace,
    resumeThreadId,
    onEvent() {},
    signal: AbortSignal.timeout(30000),
  });
  try {
    if (resumeThreadId) {
      assert.equal(session.threadId, resumeThreadId);
      assert.ok(session.history.some((turn) => turn.prompt === "Reply OK."));
    }
    await session.sendMessage("Reply OK.", undefined, options);
    if (options?.model) assert.equal(session.readModelDisplay()?.model, options.model);
    return session.threadId;
  } finally {
    await session.close();
  }
};
const side = createSideChat();
try {
  writeFileSync(configPath, "");
  try {
    await checkProviderSource(workspace);
  } finally {
    writeFileSync(configPath, config);
  }
  await assert.rejects(store.discover({ baseUrl: priv.url, apiKey: "wrong" }), /401/);
  const id = (
    await store.save({
      name: "Local fixture",
      baseUrl: priv.url,
      model: priv.model,
      apiKey: priv.token,
    })
  ).profiles[0].id;
  profiles.push(id);
  const otherId = (
    await store.save({
      name: "Second local fixture",
      protocol: "chat-completions",
      baseUrl: another.url,
      model: another.model,
      apiKey: another.token,
    })
  ).profiles.at(-1).id;
  profiles.push(otherId);
  assert.equal(store.active(), undefined);
  const sharedThread = await main();
  assert.deepEqual([shared.count(), priv.count()], [1, 0]);
  await store.updateDefault({ id, model: priv.model + "-alt" });
  assert.equal(store.settings().profiles[0].model, priv.model + "-alt");
  await store.updateDefault({ id, model: priv.model });
  store.select(id);
  installProviderStore(createProviderStore(root, Bun.secrets, service));
  const catalog = await fetchComposerModels(workspace, undefined, AbortSignal.timeout(20000));
  assert.deepEqual(
    catalog.models.map((m) => m.id),
    [priv.model, priv.model + "-alt"],
  );
  await assert.rejects(main(undefined, sharedThread), /无法用所选来源/);
  assert.deepEqual([shared.count(), priv.count()], [1, 0]);
  const [privateThread] = await Promise.all([
    main({ model: priv.model + "-alt" }),
    side.send({ workspacePath: workspace, text: "Reply OK." }),
  ]);
  assert.deepEqual([shared.count(), priv.count()], [1, 2]);
  assert.deepEqual(new Set(priv.sent), new Set([priv.model, priv.model + "-alt"]));
  const retained = await openConversation({
    workspace,
    resumeThreadId: privateThread,
    onEvent() {},
  });
  try {
    assert.equal(retained.providerSelectionChanged(), false);
    assert.equal(retained.readModelDisplay()?.model, priv.model + "-alt");
    store.select(otherId);
    assert.equal(retained.providerSelectionChanged(), true);
  } finally {
    await retained.close();
  }
  assert.equal(await main(undefined, privateThread), privateThread);
  assert.deepEqual(another.sent, [another.model]);
  const beforeInvalidModel = another.count();
  await assert.rejects(main({ model: priv.model }, privateThread), /不在当前供应商/);
  assert.equal(another.count(), beforeInvalidModel);
  store.select(id);
  assert.equal(await main(undefined, privateThread), privateThread);
  assert.equal(priv.sent.at(-1), priv.model);
  assert.deepEqual([shared.count(), priv.count()], [1, 3]);

  // Previous releases wrote a distinct engine provider ID into each private thread.
  installProviderStore({
    ...store,
    launch: (p, saved) => store.launch(p, saved ?? "codexbun-" + id),
  });
  const legacyThread = await main();
  installProviderStore(store);
  store.select(otherId);
  assert.equal(await main(undefined, legacyThread), legacyThread);
  assert.deepEqual(another.sent, [another.model, another.model]);
  const threads = createThreadStore(join(root, "threads"));
  const project = threads.select(workspace);
  const create = mobileCreation(
    join(root, "projects"),
    threads,
    undefined,
    AbortSignal.timeout(30000),
  );
  const mobileThread = await create.thread(project, "Mobile first message");
  assert.deepEqual(threads.projectThreads(project).threads, [
    { id: mobileThread, title: "Mobile first message" },
  ]);
  assert.deepEqual([shared.count(), priv.count()], [1, 4]);
  assert.equal(another.count(), 2);
  const mobile = await openConversation({ workspace, resumeThreadId: mobileThread, onEvent() {} });
  try {
    assert.equal(mobile.threadId, mobileThread);
    await mobile.sendMessage("Reply OK.");
  } finally {
    await mobile.close();
  }
  assert.deepEqual([shared.count(), priv.count(), another.count()], [1, 4, 3]);
  store.select(id);
  assert.equal(await main(undefined, mobileThread), mobileThread);
  assert.deepEqual([shared.count(), priv.count(), another.count()], [1, 5, 3]);

  const desktopStore = createThreadStore(join(root, "desktop-threads"));
  const desktop = createWindowWorkspace(
    async () => [workspace],
    { onEvent() {} },
    undefined,
    desktopStore,
  );
  try {
    await desktop.selectWorkspace();
    await desktop.getConversationHistory({ workspacePath: workspace });
    await desktop.sendMessage("Reply OK.");
    const desktopId = desktopStore.projectThreads(workspace).activeThreadId;
    assert.ok(desktopId);
    assert.equal(priv.count(), 6);
    store.select(otherId);
    await desktop.sendMessage("Reply again.");
    assert.equal(desktopStore.projectThreads(workspace).activeThreadId, desktopId);
    assert.deepEqual([shared.count(), priv.count(), another.count()], [1, 6, 4]);
    store.select(id);
  } finally {
    await desktop.close();
  }

  store.select(otherId);
  toolPhase = "request";
  await main();
  assert.equal(toolPhase, "done");
  store.select(id);
  const priorCounts = [shared.count(), priv.count()];
  writeFileSync(
    configPath,
    config
      .replaceAll('fixture"', 'cc-switch-official"')
      .replace("[model_providers.fixture]", "[model_providers.cc-switch-official]"),
  );
  try {
    await assert.rejects(main(), /CC Switch/);
    assert.deepEqual([shared.count(), priv.count()], priorCounts);
  } finally {
    writeFileSync(configPath, config);
  }
  priv.deny();
  await assert.rejects(main());
  assert.equal(shared.count(), 1);
  store.select(null);
  await side.reset();
  await Promise.all([main(), side.send({ workspacePath: workspace, text: "Reply OK." })]);
  assert.equal(shared.count(), 3);
  await assert.rejects(main(undefined, privateThread), /无法用所选来源/);
  await assert.rejects(main(undefined, mobileThread), /无法用所选来源/);
  await main(undefined, sharedThread);
  assert.equal(shared.count(), 4);
  assert.equal(readFileSync(configPath, "utf8"), config);
  store.select(id);
  await Bun.secrets.delete({ service, name: id });
  const beforeMissing = [shared.count(), priv.count()];
  await assert.rejects(main(), /凭据/);
  assert.deepEqual([shared.count(), priv.count()], beforeMissing);
  assert.deepEqual(errors, []);
  assert.equal(readFileSync(configPath, "utf8"), config);
  assert.ok(!readFileSync(join(root, "providers.v1.json"), "utf8").includes(priv.token));
  console.log(
    "PASS: private A/B in both directions on the same thread; legacy private ID; mobile creation and first send; endpoint + bearer; shared/private engine refusals; no fallback; config unchanged",
  );
} finally {
  await side.close();
  shared.stop();
  priv.stop();
  another.stop();
  for (const id of profiles) {
    if (await Bun.secrets.get({ service, name: id }))
      await Bun.secrets.delete({ service, name: id });
  }
}
