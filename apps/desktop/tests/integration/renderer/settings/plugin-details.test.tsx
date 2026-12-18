// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { PluginPage } from "@renderer/features/settings/components/extensions/PluginPage";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import type { ManagedResource } from "@shared/resources/resourceManagement";

const rpc = vi.hoisted(() => ({
  listManagedResources: vi.fn(),
  browseManagedPlugin: vi.fn(),
  changeManagedResource: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: rpc }),
  isDesktop: true,
}));

test("plugin detail shows only available metadata and delegates prompt and skill actions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  publishResourceChange();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const plugin: ManagedResource = {
    key: "detail-metadata",
    title: "Example Design",
    source: "example@market",
    publisher: "Example Studio",
    starterPrompt: "Review this design",
    description: "Design tools",
    installed: true,
    canBrowse: true,
    state: "enabled",
  };
  const minimal: ManagedResource = {
    ...plugin,
    key: "detail-minimal",
    source: "minimal@market",
    title: "Minimal",
    publisher: undefined,
    starterPrompt: undefined,
  };
  const skill = { kind: "skill", name: "Review design", markdown: "# Review" };
  const prompt = "Review this design";
  const onOpenSkill = vi.fn(() => true);
  const onUsePrompt = vi.fn();
  rpc.listManagedResources.mockResolvedValue({ entries: [plugin, minimal], partial: false });
  rpc.browseManagedPlugin.mockImplementation(async ({ key, skill: skillId }) =>
    skillId
      ? skill
      : {
          kind: "plugin",
          name: plugin.title,
          description: plugin.description,
          ...(key === plugin.key && {
            longDescription: "A longer description of the design tools.",
            examplePrompts: [prompt],
            skills: [{ id: "review", name: skill.name, description: "Inspect the layout" }],
          }),
          ...(key === minimal.key && { skills: [] }),
        },
  );
  const button = (selector: string, label: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((element) =>
      element.textContent?.includes(label),
    )!;
  try {
    await act(async () =>
      root.render(
        <PluginPage
          initialPluginId={plugin.source}
          onBack={() => {}}
          onOpenSkill={onOpenSkill}
          onUsePrompt={onUsePrompt}
        />,
      ),
    );
    expect(container.querySelector(".plugin-detail-heading p")?.textContent).toBe(
      "由 Example Studio 发布 · Design tools",
    );
    expect(container.querySelector(".plugin-detail-description")?.textContent).toBe(
      "A longer description of the design tools.",
    );
    await act(async () => button(".plugin-detail-examples button", prompt).click());
    expect(onUsePrompt).toHaveBeenCalledExactlyOnceWith(prompt, plugin.source);
    onUsePrompt.mockClear();
    await act(async () => button(".plugin-detail-try", "立即试用").click());
    expect(onUsePrompt).toHaveBeenCalledExactlyOnceWith(prompt, plugin.source);
    expect(rpc.changeManagedResource).not.toHaveBeenCalled();

    const skillOpener = button(".plugin-detail-skills button", skill.name);
    await act(async () => skillOpener.click());
    expect(onOpenSkill).toHaveBeenCalledExactlyOnceWith(skill, "review", skillOpener);

    await act(async () => button(".plugin-sidebar button", minimal.title).click());
    expect(container.querySelector(".plugin-detail-heading p")?.textContent).toBe(
      minimal.description,
    );
    expect(container.querySelector(".plugin-detail-examples")).toBeNull();
    expect(container.querySelector(".plugin-detail-try")).toBeNull();
    expect(container.querySelector(".plugin-detail-description")).toBeNull();
    expect(container.querySelector(".plugin-detail-skills")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    publishResourceChange();
    vi.unstubAllGlobals();
  }
});
