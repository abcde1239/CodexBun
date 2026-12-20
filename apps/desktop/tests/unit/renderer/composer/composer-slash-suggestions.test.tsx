// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ComposerSuggestions } from "@renderer/features/composer/components/controls/ComposerSuggestions";
import {
  useComposerSuggestions,
  type ComposerSlashAction,
} from "@renderer/features/composer/hooks/useComposerSuggestions";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";

let renderer: ReturnType<typeof createRendererRoot>;
beforeEach(() => {
  renderer = createRendererRoot();
});
afterEach(async () => {
  await removeRendererRoot(renderer.root, renderer.container);
  vi.unstubAllGlobals();
});

function SlashMenu({
  draft,
  commands,
  onEdit,
}: {
  draft: string;
  commands: readonly ComposerSlashAction[];
  onEdit: (text: string) => void;
}) {
  const menu = useComposerSuggestions({
    workspacePath: "fixture",
    editing: true,
    enabled: true,
    referencesEnabled: false,
    draft,
    selected: [],
    commands,
    allowNewChat: true,
    onAdd: () => false,
    onEdit,
  });
  return (
    <>
      <textarea
        value={draft}
        onChange={() => {}}
        onKeyDown={menu.onKeyDown}
        onClick={(event) => menu.trackSelection(event.currentTarget)}
      />
      {menu.trigger === "/" && (
        <ComposerSuggestions
          id="commands"
          trigger="/"
          items={menu.matches}
          status={menu.status}
          activeIndex={menu.activeIndex}
          highlightAt={menu.highlightAt}
          choose={(id) => menu.choose(id, document.querySelector("textarea"))}
        />
      )}
    </>
  );
}

function action(command: string, standalone?: boolean) {
  return { id: `thread:${command}`, command, title: `/${command}`, standalone, onSelect: vi.fn() };
}

async function open(
  draft: string,
  caret: number,
  commands: readonly ComposerSlashAction[],
  onEdit = vi.fn<(text: string) => void>(),
) {
  await act(async () =>
    renderer.root.render(<SlashMenu draft={draft} commands={commands} onEdit={onEdit} />),
  );
  const input = renderer.container.querySelector("textarea")!;
  await act(async () => {
    input.focus();
    input.setSelectionRange(caret, caret);
    input.click();
  });
  return input;
}

function options() {
  return [...renderer.container.querySelectorAll('[role="option"]')];
}

async function pressEnter(input: HTMLTextAreaElement) {
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
}

test.each([
  ["notes /archive", "notes /archive".length],
  ["notes\n/archive", "notes\n/archive".length],
  ["/archive notes", "/archive".length],
])(
  "does not offer or select a standalone action with surrounding text: %j",
  async (draft, caret) => {
    const archive = action("archive", true);
    const input = await open(draft, caret, [archive]);
    expect(options()).toEqual([]);
    await pressEnter(input);
    expect(archive.onSelect).not.toHaveBeenCalled();
  },
);

test("permits a standalone action with only whitespace outside the slash token", async () => {
  const archive = action("archive", true);
  const input = await open("\n /archive\t ", "\n /archive".length, [archive]);
  expect(options().map((element) => element.textContent)).toEqual(["/archive"]);
  await pressEnter(input);
  expect(archive.onSelect).toHaveBeenCalledOnce();
});

test("still offers inline actions without the standalone flag", async () => {
  const side = action("side");
  const archive = action("archive", true);
  const input = await open("notes /", "notes /".length, [archive, side]);
  expect(options().map((element) => element.textContent)).toEqual(["/side"]);
  await pressEnter(input);
  expect(side.onSelect).toHaveBeenCalledOnce();
  expect(archive.onSelect).not.toHaveBeenCalled();
});

test("renders distinct theme-inheriting line icons for the four new bare command names", async () => {
  await open(
    "/",
    1,
    ["custom", "archive", "pin", "rename", "status"].map((name) => action(name)),
  );
  expect(options().map((row) => row.textContent)).toEqual([
    "/status",
    "/rename",
    "/pin",
    "/archive",
    "/custom",
  ]);
  const glyphs = options().map((row) => {
    const icon = row.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.getAttribute("stroke")).toBe("currentColor");
    return icon?.querySelector("path")?.getAttribute("d");
  });
  expect(glyphs.every(Boolean)).toBe(true);
  expect(new Set(glyphs).size).toBe(5);
});

test.each(["keyboard", "click"])(
  "a refused standalone %s selection preserves the draft and menu",
  async (inputMethod) => {
    const archive = { ...action("archive", true), onSelect: vi.fn(() => false) };
    const onEdit = vi.fn<(text: string) => void>();
    const input = await open("/archive", 8, [archive], onEdit);
    if (inputMethod === "keyboard") await pressEnter(input);
    else await act(async () => (options()[0] as HTMLElement).click());
    expect(archive.onSelect).toHaveBeenCalledOnce();
    expect(onEdit).not.toHaveBeenCalled();
    expect(input.value).toBe("/archive");
    expect(options().map((element) => element.textContent)).toEqual(["/archive"]);
  },
);
