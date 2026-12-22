import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useState } from "react";
import type { LocalPreparation } from "@shared/git/localChatWorktree";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { useSavedSetupSnippet } from "../../preferences/projectSetupSnippet";
import "./project-environment.css";

export function WorktreeEnvironmentReview({ source, target }: { source: string; target: string }) {
  const [preview, setPreview] = useState<{ path: string; file: LocalPreparation }>();
  const snippet = useSavedSetupSnippet(source);
  useEffect(() => {
    let current = true;
    async function read() {
      const { request } = await getDesktopRpc();
      if (!current) return;
      const load = (workspacePath: string) =>
        request.previewEnvironmentFile({ workspacePath }, { maxRequestTime: 15000 });
      const file = await load(target);
      if (!current) return;
      const result =
        file.status === "missing"
          ? { path: source, file: await load(source) }
          : { path: target, file };
      if (current) setPreview(result);
    }
    void read().catch(() => {
      if (current) setPreview({ path: target, file: { status: "unavailable" } });
    });
    return () => {
      current = false;
    };
  }, [source, target]);
  return (
    <section aria-label="工作树环境准备">
      <p>核对准备步骤后，可打开工作树并在其项目终端中手动执行。</p>
      {!preview ? (
        <LoadingSkeleton scene="source" label="正在读取环境文件" />
      ) : preview.file.status === "review" ? (
        <>
          <p>
            {preview.path === target ? "工作树环境文件" : "来自当前项目的环境文件"} ·{" "}
            <bdi>{preview.path}</bdi>
          </p>
          <code>{preview.file.relativePath}</code>
          <pre
            className="settings-environment-file"
            aria-label="环境文件内容"
            tabIndex={0}
            dir="ltr"
          >
            {preview.file.text || "（空文件）"}
          </pre>
        </>
      ) : preview.file.status === "missing" ? (
        <p role="status">工作树与当前项目均无默认环境文件。</p>
      ) : (
        <Notification type="error">无法读取默认环境文件。请检查文件后重新展开。</Notification>
      )}
      {snippet && (
        <>
          <strong>当前项目已保存的准备片段</strong>
          <pre className="settings-environment-file" tabIndex={0} dir="auto">
            {snippet}
          </pre>
        </>
      )}
    </section>
  );
}
