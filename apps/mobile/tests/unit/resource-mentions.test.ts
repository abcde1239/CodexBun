import { expect, test } from "vite-plus/test";
import { composeResourcePrompt } from "@codexbun/mobile-protocol/resources";
import { resourceDisplayName, resourceRuns } from "@codexbun/presentation/resources";
import { isChatOptions, isChatSubmission } from "@codexbun/mobile-protocol/chats";
import {
  matchesResource,
  mentionPresentation,
  optimisticResourcePrompt,
  parseResourceBrowse,
  resourceGroups,
} from "../../src/features/resources/resourceCatalog.ts";

test("only the explicit selection in a mobile prompt becomes a mention, even with duplicate literal text", () => {
  const label = { kind: "plugins" as const, name: "demo", draftOffset: 9 };
  const prompt = composeResourcePrompt("🐇 @demo 继续", [label]);
  const mention = { kind: "plugins" as const, name: "demo", start: 9 };
  expect(resourceRuns(prompt.text, prompt.labels)).toEqual(["🐇 @demo ", mention, "继续"]);
  expect(resourceRuns("plain", [{ kind: "skills", name: "old" }])).toEqual([
    "plain",
    " ",
    { kind: "skills", name: "old" },
    "",
  ]);
  expect(resourceRuns("@other", [mention])).toEqual(["@other"]);
});

test("display labels capitalize only the initial letter and preserve brand casing", () => {
  expect(
    ["gitHub", "PDF", "office Tools", "工具"].map((name) => resourceDisplayName(name)),
  ).toEqual(["GitHub", "PDF", "Office Tools", "工具"]);
  expect(resourceDisplayName("internal-id", "word 文档")).toBe("Word 文档");
});

test("mobile positions require a matching bounded handle list; previous mobile clients can omit them", () => {
  const opts = { resourceHandles: ["ab".repeat(24)] };
  expect(isChatOptions(opts)).toBe(true);
  expect(isChatOptions({ ...opts, resourceOffsets: [32768] })).toBe(true);
  const edit = { ...opts, editKey: "a".repeat(36), resourceOffsets: [1] };
  expect(isChatOptions(edit)).toBe(true);
  expect(isChatOptions({ ...edit, computerUse: true })).toBe(false);
  expect(isChatOptions({ ...opts, resourceOffsets: [0] })).toBe(true);
  for (const resourceOffsets of [[], [0, 1], [-1], [2.3], [32769]])
    expect(isChatOptions({ ...opts, resourceOffsets })).toBe(false);
  expect(isChatOptions({ resourceOffsets: [0] })).toBe(false);
});

test("picker aliases search only supported groups and preserve original identities and casing", () => {
  expect(resourceGroups).toEqual({
    "@": ["plugins", "skills", "apps"],
    $: ["skills", "apps"],
    "/": [],
  });
  const item = {
    kind: "plugins" as const,
    name: "gitHub",
    handle: "opaque",
    presentation: { displayName: "GitHub Enterprise" },
  };
  expect(matchesResource(item, "GITHUB", "@")).toBe(true);
  expect(matchesResource(item, "ENTERPRISE", "@")).toBe(true);
  expect(matchesResource(item, "Computer", "@")).toBe(false);
  expect(matchesResource(item, "GITHUB", "$")).toBe(false);
  expect(matchesResource({ ...item, kind: "skills" }, "SKILLS", "/")).toBe(false);
  expect([item.name, item.handle]).toEqual(["gitHub", "opaque"]);
});

test("optimistic labels keep the corresponding browse handle for same-name selections and old catalogs", () => {
  const second = { kind: "plugins" as const, name: "demo", handle: "submit-2", draftOffset: 8 };
  const first = { ...second, handle: "submit-1", browseHandle: "detail-1", draftOffset: 0 };
  const app = { ...second, kind: "apps" as const, browseHandle: "unsupported" };
  const prompt = optimisticResourcePrompt("🐇 @demo", [second, first, app], true);
  expect(resourceRuns(prompt.text, prompt.labels)).toEqual([
    "",
    { kind: "plugins", name: "demo", start: 0, browseHandle: "detail-1" },
    "🐇 @demo",
    { kind: "plugins", name: "demo", start: 13, browseHandle: "submit-2" },
    "",
    { kind: "apps", name: "demo", start: 18, browseHandle: undefined },
    "",
  ]);
  const legacy = optimisticResourcePrompt("plain @demo", [first], false);
  expect(resourceRuns(legacy.text, legacy.labels)).toEqual([
    "plain @demo",
    " ",
    { kind: "plugins", name: "demo", browseHandle: "detail-1", presentation: undefined },
    "",
  ]);
});

test("history presentation uses exact identity when available and never chooses between duplicate names", () => {
  const first = {
    kind: "plugins" as const,
    name: "demo",
    handle: "a",
    presentation: { displayName: "A", source: "discovered" as const },
  };
  const second = { ...first, handle: "b", presentation: { displayName: "B" } };
  const history = { kind: first.kind, name: first.name, browseHandle: "history-ticket" };
  const catalog = { references: [first, second], partial: false };
  expect(mentionPresentation(history, catalog)).toBeUndefined();
  expect(mentionPresentation({ ...history, browseHandle: "b" }, catalog)).toEqual(
    second.presentation,
  );
  expect(mentionPresentation(history, { references: [first], partial: true })).toBeUndefined();
  expect(mentionPresentation(history, { references: [first], partial: false })).toEqual({
    displayName: "A",
  });
  expect(mentionPresentation({ ...history, browseHandle: "a" }, catalog)).toEqual(
    first.presentation,
  );
  expect(
    mentionPresentation(history, { ...catalog, references: [...catalog.references].reverse() }),
  ).toBeUndefined();
  expect(history.browseHandle).toBe("history-ticket");
});

test("mobile Computer is an inline choice, not a plugin handle or a privileged default", async () => {
  const { computerReference, computerPrompt, replaceComposer, presentComposer } =
    await import("../../src/features/composer/composerEdit.ts");
  const next = replaceComposer(presentComposer("请 @co 查看", []), [], 2, 5, "", computerReference);
  expect(computerPrompt(next.draft, next.references)).toBe("请 @Computer 查看");
  const removed = replaceComposer(next.rendered, next.references, 2, 3, "");
  expect(removed.references).toEqual([]);
  for (const permissionMode of ["request-approval", "read-only", "auto-review", "full-access"]) {
    expect(isChatOptions({ computerUse: true, permissionMode })).toBe(true);
  }
  expect(
    isChatOptions({
      computerUse: true,
      permissionMode: "full-access",
      resourceHandles: ["ab".repeat(24)],
    }),
  ).toBe(false);
});

test("mobile submissions use UTF-16 mention boundaries in the actual prompt", () => {
  const options = { resourceHandles: ["ab".repeat(24)] };
  const accepts = (offset: number) =>
    isChatSubmission("a🐇中", { ...options, resourceOffsets: [offset] });
  expect([0, 1, 2, 3, 4, 5].map(accepts)).toEqual([true, true, false, true, true, false]);
  expect(isChatSubmission("a🐇中", options)).toBe(true);
  const attachments = [{ name: "note.txt", mimeType: "text/plain", base64: "" }];
  expect(isChatSubmission("", { ...options, attachments, resourceOffsets: [0] })).toBe(true);
  expect(isChatSubmission("", { ...options, attachments, resourceOffsets: [1] })).toBe(false);
});

test("resource previews reject malformed successful responses before rendering", () => {
  const skill = { kind: "skill", name: "Demo", markdown: "# Demo" };
  const entry = { name: "Demo", id: "ab".repeat(32), description: "" };
  const plugin = { kind: "plugin", name: "Tools", description: "", skills: [entry] };
  expect(parseResourceBrowse(skill)).toEqual(skill);
  expect(parseResourceBrowse(plugin)).toEqual(plugin);
  for (const value of [
    null,
    { ...skill, markdown: {} },
    { ...plugin, examplePrompts: [1] },
    ...[undefined, {}, [null], [{ ...entry, id: "bad" }], [entry, entry]].map((skills) => ({
      ...plugin,
      skills,
    })),
  ])
    expect(() => parseResourceBrowse(value)).toThrow();
});
