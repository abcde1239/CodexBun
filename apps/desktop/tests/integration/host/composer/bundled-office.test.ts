import { afterEach, expect, test, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  bundledOfficeLaunch,
  configureBundledOffice,
  invalidateOfficePreparation,
  prepareOfficeLaunch,
} from "../../../../src/host/codex/resources/bundledOffice.ts";
import { openAppServer } from "../../../../src/host/codex/client/appServer.ts";
import { readComposerResources } from "../../../../src/host/codex/resources/composerResources.ts";

const desktop = fileURLToPath(new URL("../../../../", import.meta.url));
const dirs: string[] = [];
const homes: string[] = [];
function fixture() {
  const path = mkdtempSync(join(tmpdir(), "codexbun-office-"));
  dirs.push(path);
  return path;
}

afterEach(async () => {
  if (homes.length) {
    const saved = homes.pop();
    if (saved) process.env.CODEX_HOME = saved;
    else delete process.env.CODEX_HOME;
  }
  configureBundledOffice(undefined);
  await Promise.all(
    dirs
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 })),
  );
});

test("the Office runtime creates, reads, and updates each editable format", () => {
  const cwd = fixture();
  const launch = (args: string[]) =>
    execFileSync("bun", ["--no-env-file", join(desktop, "src/host/tools/office/cli.ts"), ...args], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
    });
  const fixtures = [
    [
      "docx",
      { paragraphs: ["中文 & <draft>", "Keep this"] },
      { appendParagraphs: ["Revised & verified"] },
      "中文 & <draft>",
      "Revised & verified",
    ],
    [
      "xlsx",
      {
        sheets: [
          {
            name: "Totals",
            rows: [
              ["Literal", "=1+1"],
              [true, 41],
            ],
          },
          { name: "Other", rows: [["Keep this"]] },
        ],
      },
      { sheet: "Totals", cell: "B2", value: 42 },
      "B2: 41",
      "B2: 42",
    ],
    [
      "pptx",
      {
        slides: [
          { title: "中文 & <draft>", paragraphs: ["Keep this"] },
          { title: "Later", paragraphs: ["Independent"] },
        ],
      },
      { slide: 1, from: "中文 & <draft>", to: "Revised & verified" },
      "中文 & <draft>",
      "Revised & verified",
    ],
  ] as const;
  for (const [ext, source, update, before, after] of fixtures) {
    const created = `original.${ext}`;
    const edited = `revised.${ext}`;
    writeFileSync(join(cwd, "source.json"), JSON.stringify(source));
    writeFileSync(join(cwd, "update.json"), JSON.stringify(update));
    launch(["create", "source.json", created]);
    const initial = readFileSync(join(cwd, created));
    expect(launch(["read", created])).toContain(before);
    launch(["update", created, edited, "update.json"]);
    const editedText = launch(["read", edited]);
    expect(editedText).toContain(after);
    expect(editedText).toContain("Keep this");
    expect(readFileSync(join(cwd, created))).toEqual(initial);
  }
});

test("stages only eligible Office fallbacks without changing engine configuration", async () => {
  const home = fixture();
  const payload = fixture();
  homes.push(process.env.CODEX_HOME ?? "");
  process.env.CODEX_HOME = home;
  const original = '# unchanged\n[plugins."documents@openai-primary-runtime"]\nenabled = false\n';
  writeFileSync(join(home, "config.toml"), original);
  for (const name of ["word", "excel", "powerpoint"]) {
    const path = join(payload, "plugins", name);
    mkdirSync(join(path, ".codex-plugin"), { recursive: true });
    mkdirSync(join(path, "skills", name), { recursive: true });
    writeFileSync(join(path, ".codex-plugin", "plugin.json"), "{}");
    writeFileSync(join(path, "skills", name, "SKILL.md"), name);
  }
  configureBundledOffice({ payload, bun: process.execPath });
  const launch = await bundledOfficeLaunch(
    async (method) =>
      method === "config/read"
        ? { config: { plugins: { "documents@openai-primary-runtime": { enabled: false } } } }
        : {
            marketplaces: [
              {
                name: "openai-primary-runtime",
                plugins: [
                  {
                    id: "spreadsheets@openai-primary-runtime",
                    availability: "DISABLED_BY_ADMIN",
                    installed: false,
                  },
                  {
                    id: "presentations@openai-primary-runtime",
                    availability: "AVAILABLE",
                    installed: false,
                  },
                ],
              },
            ],
          },
    home,
  );
  expect(launch?.args).toContain('plugins={"powerpoint@codexbun-office"={enabled=true}}');
  expect(launch?.args.join(" ")).not.toContain("word@codexbun-office");
  expect(launch?.args.join(" ")).not.toContain("excel@codexbun-office");
  expect(readFileSync(join(home, "config.toml"), "utf8")).toBe(original);
  expect(
    readFileSync(
      join(home, "plugins/cache/codexbun-office/powerpoint/1.0.0/skills/powerpoint/SKILL.md"),
      "utf8",
    ),
  ).toBe("powerpoint");
});

test("Office preparation shares concurrent opens, respects cancellation, and follows config changes", async () => {
  const home = fixture();
  homes.push(process.env.CODEX_HOME ?? "");
  process.env.CODEX_HOME = home;
  const initial = fixture();
  const go = Promise.withResolvers<void>();
  const connected = Promise.withResolvers<void>();
  const probe = vi.fn(async () => {
    connected.resolve();
    await go.promise;
    return {
      request: async (method: string) =>
        method === "config/read" ? { config: {} } : { marketplaces: [] },
      close: async () => {},
    };
  });
  const cancel = new AbortController();
  const other = new AbortController();
  const joined = Promise.withResolvers<void>();
  const addListener = other.signal.addEventListener.bind(other.signal);
  vi.spyOn(other.signal, "addEventListener").mockImplementation((...args) => {
    addListener(...args);
    joined.resolve();
  });
  const first = prepareOfficeLaunch(process.execPath, [], initial, cancel.signal, probe);
  const second = prepareOfficeLaunch(process.execPath, [], initial, other.signal, probe);
  const fail = expect(first).rejects.toMatchObject({ name: "AbortError" });
  await Promise.all([connected.promise, joined.promise]);
  cancel.abort();
  go.resolve();
  await fail;
  await second;
  await prepareOfficeLaunch(process.execPath, [], initial, undefined, probe);
  expect(probe).toHaveBeenCalledTimes(1);
  writeFileSync(join(home, "config.toml"), "# New policy\n");
  await prepareOfficeLaunch(process.execPath, [], initial, undefined, probe);
  expect(probe).toHaveBeenCalledTimes(2);
  invalidateOfficePreparation();
  await prepareOfficeLaunch(process.execPath, [], initial, undefined, probe);
  expect(probe).toHaveBeenCalledTimes(3);
});

test.skipIf(!process.env.CODEXBUN_OFFICE_TEST_CODEX)(
  "the real desktop App Server discovers the offline Office bundle in the global picker and a thread",
  async () => {
    const binary = process.env.CODEXBUN_OFFICE_TEST_CODEX;
    const home = fixture();
    const workspace = fixture();
    homes.push(process.env.CODEX_HOME ?? "");
    process.env.CODEX_HOME = home;
    const config = `check_for_update_on_startup = false
[features]
remote_plugin = false
[plugins."preexisting@fixture"]
enabled = true
[plugins."preexisting@fixture".mcp_servers.sample]
enabled = false
[plugins."disabled@fixture"]
enabled = false
`;
    writeFileSync(join(home, "config.toml"), config);
    const bun = execFileSync("bun", ["--no-env-file", "-e", "console.log(process.execPath)"], {
      encoding: "utf8",
    }).trim();
    const payload = join(desktop, "build/office");
    configureBundledOffice({ payload, bun });
    const start = () =>
      openAppServer({
        workspace,
        binary,
        officeCatalog: true,
        onNotification() {},
        onDisconnect() {},
        signal: AbortSignal.timeout(15_000),
      });
    const server = await start();
    try {
      const effective = await server.request("config/read", {
        cwd: workspace,
        includeLayers: false,
      });
      const settings = (effective?.config as Record<string, unknown> | undefined)?.plugins;
      expect(settings).toMatchObject({
        "preexisting@fixture": { enabled: true, mcp_servers: { sample: { enabled: false } } },
        "disabled@fixture": { enabled: false },
        "word@codexbun-office": { enabled: true },
      });
      const picker = await readComposerResources("plugins", workspace, server.request);
      expect(picker.inputs.map(({ path }) => path)).toEqual(
        expect.arrayContaining([
          "plugin://word@codexbun-office",
          "plugin://excel@codexbun-office",
          "plugin://powerpoint@codexbun-office",
        ]),
      );
      const thread = await server.request("thread/start", { cwd: workspace, ephemeral: true });
      expect(thread?.thread?.id).toBeDefined();
      expect(thread?.disabledPluginIds ?? []).not.toContain("word@codexbun-office");
      const discovered = await readComposerResources("skills", workspace, server.request);
      expect(discovered.inputs.map(({ name }) => name)).toEqual(
        expect.arrayContaining(["word:word", "excel:excel", "powerpoint:powerpoint"]),
      );
      for (const format of ["docx", "xlsx", "pptx"]) {
        const specs = {
          docx: { paragraphs: ["Offline Word"] },
          xlsx: { sheets: [{ name: "Suite", rows: [["Offline Excel"]] }] },
          pptx: { slides: [{ title: "Offline PowerPoint", paragraphs: ["Smoke test"] }] },
        };
        writeFileSync(
          join(workspace, "spec.json"),
          JSON.stringify(specs[format as keyof typeof specs]),
        );
        const launch = (...args: string[]) =>
          execFileSync(bun, ["--no-env-file", join(payload, "office.js"), ...args], {
            encoding: "utf8",
            windowsHide: true,
            cwd: workspace,
          });
        launch("create", "spec.json", `sample.${format}`);
        expect(launch("read", `sample.${format}`)).toContain("Offline");
      }
    } finally {
      await server.close();
    }
    expect(readFileSync(join(home, "config.toml"), "utf8")).toBe(config);
    const unrelatedHost = await openAppServer({
      workspace,
      binary,
      onNotification() {},
      onDisconnect() {},
    });
    try {
      const picker = await readComposerResources("plugins", workspace, unrelatedHost.request);
      expect(picker.inputs.some(({ path }) => path.endsWith("@codexbun-office"))).toBe(false);
    } finally {
      await unrelatedHost.close();
    }
    writeFileSync(
      join(home, "config.toml"),
      config + '[plugins."documents@openai-primary-runtime"]\nenabled = false\n',
    );
    const disabled = await start();
    try {
      const picker = await readComposerResources("plugins", workspace, disabled.request);
      expect(picker.inputs.map(({ path }) => path)).not.toContain("plugin://word@codexbun-office");
      expect(picker.inputs.map(({ path }) => path)).toContain("plugin://excel@codexbun-office");
    } finally {
      await disabled.close();
    }
  },
  45_000,
);
