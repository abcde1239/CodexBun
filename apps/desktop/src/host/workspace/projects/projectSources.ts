import { statSync } from "node:fs";
import type {
  Workspace,
  ProjectSourceDirectoryRequest,
  UpdateProjectSourceDirectoriesRequest,
} from "@shared/workspace/workspace.ts";
import { canonicalProjectSourceDirectory, type ThreadStore } from "../threads/store/threadStore.ts";

export function createProjectSources({
  pickDirectory,
  savedStore,
  assertSourceDirectory,
  isChanging,
  applySettings,
}: {
  pickDirectory: () => Promise<string[]>;
  savedStore: () => ThreadStore;
  assertSourceDirectory: (path: string) => void;
  isChanging: () => boolean;
  applySettings: (
    path: string,
    settings: ReturnType<ThreadStore["updateProjectSourceDirectories"]>,
  ) => Workspace;
}) {
  let sourcePickerOpen = false;
  const pickedSources = new Map<string, Map<string, ReturnType<typeof sourceIdentity>>>();
  function sourceIdentity(path: string) {
    const { dev, ino } = statSync(path, { bigint: true });
    return { dev, ino };
  }
  return {
    isPicking: () => sourcePickerOpen,
    forget: (path: string) => pickedSources.delete(path),
    async pickProjectSourceDirectory(
      this: void,
      request: ProjectSourceDirectoryRequest,
      picker = pickDirectory,
    ) {
      const path = request?.workspacePath;
      const index = savedStore();
      index.assertSourceProject(path);
      if (isChanging() || sourcePickerOpen) throw new Error("文件夹选择器正在使用中。");
      sourcePickerOpen = true;
      try {
        const [picked] = await picker();
        savedStore().assertSourceProject(path);
        if (!picked) return null;
        const source = canonicalProjectSourceDirectory(picked);
        assertSourceDirectory(source);
        const selections = pickedSources.get(path) ?? new Map();
        selections.set(source, sourceIdentity(source));
        pickedSources.set(path, selections);
        return source;
      } finally {
        sourcePickerOpen = false;
      }
    },
    updateProjectSourceDirectories(
      this: void,
      request: UpdateProjectSourceDirectoriesRequest,
    ): Workspace {
      const path = request?.workspacePath;
      if (typeof path !== "string") throw new Error("项目路径无效。");
      const selections = pickedSources.get(path);
      const settings = savedStore().updateProjectSourceDirectories(
        request,
        (directory, alreadySaved) => {
          assertSourceDirectory(directory);
          if (alreadySaved) return;
          const picked = selections?.get(directory);
          const identity = sourceIdentity(directory);
          if (!picked || picked.dev !== identity.dev || picked.ino !== identity.ino)
            throw new Error("请使用此项目的文件夹选择器添加来源目录。");
        },
      );
      for (const directory of settings.sourceDirectories ?? []) selections?.delete(directory);
      if (!selections?.size) pickedSources.delete(path);
      return applySettings(path, settings);
    },
  };
}
