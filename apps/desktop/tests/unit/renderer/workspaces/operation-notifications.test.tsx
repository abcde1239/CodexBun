// @vitest-environment jsdom
import { act } from "react";
import { expect, test, vi } from "vite-plus/test";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { FileOperations } from "@renderer/features/files/components/FileOperations";
import { CloneRepository } from "@renderer/features/git/components/CloneRepository";

const request = vi.hoisted(() => ({
  mutateProjectFile: vi.fn(),
  cloneRepository: vi.fn(),
  cancelRepositoryClone: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request }),
}));
vi.mock("@renderer/features/files/components/FileEditor", () => ({ hasFileDraft: () => false }));

function submit(container: HTMLElement) {
  return act(async () => {
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
test.each(["file", "clone"])(
  "%s cancellation stays silent and retry replaces a failure outside the panel",
  async (kind) => {
    const { root, container } = createRendererRoot();
    const action = kind === "file" ? request.mutateProjectFile : request.cloneRepository;
    action
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("operation failed"))
      .mockResolvedValueOnce({ path: "project" });
    try {
      await act(async () =>
        root.render(
          kind === "file" ? (
            <FileOperations workspacePath="A" selected={null} changed={vi.fn()} />
          ) : (
            <CloneRepository />
          ),
        ),
      );
      await submit(container);
      expect(document.querySelector(".app-notification")).toBeNull();
      await submit(container);
      expect(container.textContent).not.toContain("operation failed");
      expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toBe(
        "operation failed",
      );
      await submit(container);
      expect(document.querySelectorAll(".app-notification")).toHaveLength(1);
      expect(document.querySelector('.app-notification[data-type="success"]')).not.toBeNull();
    } finally {
      await removeRendererRoot(root, container);
    }
  },
);

test("late stop feedback cannot overwrite a completed clone", async () => {
  const { root, container } = createRendererRoot();
  let finish!: (value: { path: string }) => void;
  let stopped!: () => void;
  request.cloneRepository.mockReturnValueOnce(
    new Promise<{ path: string }>((resolve) => {
      finish = resolve;
    }),
  );
  request.cancelRepositoryClone.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      stopped = resolve;
    }),
  );
  try {
    await act(async () => root.render(<CloneRepository />));
    await submit(container);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[type="button"]')!.click(),
    );
    expect(request.cancelRepositoryClone).toHaveBeenCalledOnce();
    await act(async () => finish({ path: "new-project" }));
    await act(async () => stopped());
    expect(document.querySelector('.app-notification[data-type="success"]')?.textContent).toContain(
      "new-project",
    );
  } finally {
    await removeRendererRoot(root, container);
  }
});
