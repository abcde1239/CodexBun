import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { useResourceNavigation } from "../../resourceNavigation";
import { useResourceRevision } from "../../hooks/useResourceRevision";
import { useEffect, useState, type ReactNode } from "react";
import type { ResourceLabel, ResourcePresentation } from "@shared/resources/resourceLabels";
import { listComposerResources } from "@renderer/services/composer/composerResources";
import { resourceKindLabel } from "./resourceDraftTypes";
import "./resource-mention.css";
import {
  findResourcePresentation,
  resourceIconPaths,
  documentPlugin,
  resourceReferenceAppearance,
  serializableResourcePresentation,
} from "@codexbun/presentation/resources";

export function ResourceIcon({
  name,
  kind,
  presentation,
  fallback,
}: Pick<ResourceLabel, "kind" | "presentation"> & { name?: string; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string>();
  const src = serializableResourcePresentation(presentation)?.icon;
  if (src && src !== failed)
    return (
      <img
        className="resource-brand-icon"
        alt=""
        draggable={false}
        referrerPolicy="no-referrer"
        src={src}
        onError={() => setFailed(src)}
      />
    );
  const document = kind === "plugins" && name && documentPlugin(name);
  if (document) return <ToolIcon file name={document} />;
  return (
    fallback ?? (
      <svg
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={resourceIconPaths[kind]} />
      </svg>
    )
  );
}

/** Display an explicit reference, not evidence of a tool invocation. */
export function ResourceMention({
  kind,
  name,
  presentation,
  browseHandle,
  workspacePath,
}: ResourceLabel & { workspacePath?: string }) {
  const navigate = useResourceNavigation();
  const revision = useResourceRevision();
  const [saved, setSaved] = useState<{
    key: string;
    value?: ResourcePresentation;
  }>();
  const key = JSON.stringify([workspacePath, kind, name, browseHandle, revision]);
  useEffect(() => {
    if (!workspacePath || (presentation && kind === "apps")) return;
    let active = true;
    void listComposerResources(workspacePath, kind)
      .then((list) => {
        const value = findResourcePresentation({ kind, name, browseHandle }, list);
        if (active) setSaved({ key, value });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [workspacePath, kind, name, presentation, browseHandle, key]);
  const appearance = presentation ?? (saved?.key === key ? saved.value : undefined);
  const label = resourceKindLabel(kind);
  const handle = kind !== "apps" && browseHandle;
  const { label: text } = resourceReferenceAppearance({ kind, name, presentation: appearance });
  if (handle && workspacePath)
    return (
      <button
        type="button"
        className="resource-mention"
        data-kind={kind}
        aria-label={`查看${label} ${text}`}
        onClick={() => navigate({ workspacePath, handle })}
      >
        <ResourceIcon name={name} kind={kind} presentation={appearance} />
        <bdi>{text}</bdi>
      </button>
    );
  return (
    <bdi className="resource-mention" data-kind={kind} title={`${label}：${text}`}>
      <ResourceIcon name={name} kind={kind} presentation={appearance} />
      {text}
    </bdi>
  );
}
