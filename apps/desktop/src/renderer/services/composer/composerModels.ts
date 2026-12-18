import type { ComposerModel } from "@shared/composer/composerModel";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";

export async function listComposerModels(
  workspacePath?: string,
  startup = false,
  recover = false,
): Promise<ComposerModel[] | import("@shared/composer/composerModel").ComposerCatalog> {
  if (!isDesktop) throw new Error("请在桌面窗口中读取项目模型。");
  return (await getDesktopRpc()).request.listComposerModels(
    {
      ...(workspacePath === undefined ? {} : { workspacePath }),
      ...(startup ? { startup } : {}),
      ...(recover ? { recover } : {}),
    },
    { maxRequestTime: 35_000 },
  );
}
