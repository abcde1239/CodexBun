import { useId } from "react";
import type { LocalPreparation } from "@shared/git/localChatWorktree.ts";
import "./localPreparation.css";

export function LocalPreparationPanel({
  workspacePath,
  preparation,
  blocked,
  onOpenTerminal,
}: {
  workspacePath: string;
  preparation: LocalPreparation;
  blocked: boolean;
  onOpenTerminal: () => void;
}) {
  const titleId = useId();
  return (
    <section className="local-preparation" aria-labelledby={titleId}>
      <details>
        <summary id={titleId}>
          {preparation.initialization || "手动准备工作树 · 未运行设置命令"}
        </summary>
        <p>
          工作目录：<bdi dir="ltr">{workspacePath}</bdi>
        </p>
        {preparation.status === "review" ? (
          <>
            <p>
              以下是 <code>{preparation.relativePath}</code> 的只读副本，不是执行记录。
            </p>
            <pre tabIndex={0} aria-label="本地环境配置" dir="ltr">
              {preparation.text}
            </pre>
            <p>
              只审核适用于当前系统的设置命令，确认信任内容并与 PowerShell 兼容后，再自行输入。不要将
              TOML 或动作定义整体粘贴到终端。
            </p>
          </>
        ) : (
          <p>
            {preparation.status === "missing"
              ? "未找到本地环境配置。"
              : "无法安全预览本地环境配置。"}{" "}
            如需安装依赖或设置环境，请先查看项目说明，再手动操作。
          </p>
        )}
        <button type="button" disabled={blocked} onClick={onOpenTerminal}>
          在该工作树打开终端
        </button>
      </details>
    </section>
  );
}
