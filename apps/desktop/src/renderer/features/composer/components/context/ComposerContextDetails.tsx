import type { ComposerResourceReference } from "@shared/composer/composerResources";
import { resourceDisplayName } from "@codexbun/presentation/resources";
import type { useComposerAttachments } from "../../hooks/useComposerAttachments";
import { resourceKindLabel } from "../resources/resourceDraftTypes";
import "./composer-context.css";

export function ComposerContextDetails({
  items,
  references,
}: {
  items: ReturnType<typeof useComposerAttachments>["items"];
  references: readonly ComposerResourceReference[];
}) {
  return (
    <section className="composer-context-details" aria-label="上下文详情">
      <h2>上下文详情</h2>
      {items.length || references.length ? (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <bdi>{"url" in item ? item.name : item.file.name}</bdi>
              {"url" in item ? " · 整张图片" : " · 整个文件，发送时准备"}
            </li>
          ))}
          {references.map(({ handle, kind, name, presentation }) => (
            <li key={handle}>
              <bdi>{resourceDisplayName(name, presentation?.displayName)}</bdi>
              {` · ${resourceKindLabel(kind)}引用，发送时验证`}
            </li>
          ))}
        </ul>
      ) : (
        <p>尚未选择文件、图片或资源。</p>
      )}
      <p>仅显示本次草稿所选资料。引用不表示模型已读取。</p>
    </section>
  );
}
