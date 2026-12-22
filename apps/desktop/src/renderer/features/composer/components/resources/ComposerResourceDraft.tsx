import { ResourceButton } from "@renderer/interactions/contextMenu/ResourceButton";
import { menuLabels as resourceLabels } from "@renderer/interactions/contextMenu/locale";
import { resourceDisplayName } from "@codexbun/presentation/resources";
import { useResourceNavigation } from "../../resourceNavigation";
import { Fragment, type ReactNode } from "react";
import { resourceKindLabel } from "./resourceDraftTypes";
import { iconSpace, type projectDraft } from "./inlineResourceDraft";
import { ResourceIcon } from "./ResourceMention";
import "./composer-resource-draft.css";

export function ComposerResourceText({
  draft,
  workspacePath,
  onRemove,
  renderText = (start, end) => <span aria-hidden="true">{draft.value.slice(start, end)}</span>,
}: {
  draft: ReturnType<typeof projectDraft>;
  workspacePath?: string;
  onRemove?: (handle: string) => void;
  renderText?: (start: number, end: number) => ReactNode;
}) {
  const navigate = useResourceNavigation();
  let end = 0;
  return (
    <>
      {draft.mentions.map((mention) => {
        const before = renderText(end, mention.start);
        end = mention.end;
        const { kind, handle, name, presentation } = mention.reference;
        const label = resourceDisplayName(name, presentation?.displayName);
        const content = (
          <>
            <span className="composer-mention-icon" aria-hidden="true">
              {iconSpace}
              <ResourceIcon {...mention.reference} />
            </span>
            {label}
          </>
        );
        return (
          <Fragment key={handle}>
            {before}
            {workspacePath && kind !== "apps" ? (
              <ResourceButton
                openLabel={resourceLabels.details}
                copyText={label}
                removeItem={onRemove ? () => onRemove(handle) : undefined}
                type="button"
                className="composer-inline-mention"
                data-kind={kind}
                aria-label={`查看${resourceKindLabel(kind)} ${label}`}
                onClick={() => navigate({ workspacePath, handle })}
              >
                {content}
              </ResourceButton>
            ) : (
              <span className="composer-inline-mention" data-kind={kind} aria-hidden="true">
                {content}
              </span>
            )}
          </Fragment>
        );
      })}
      {renderText(end, draft.value.length)}
    </>
  );
}

export function ReferenceRemoval({
  draft,
  disabled,
  remove,
}: {
  draft: ReturnType<typeof projectDraft>;
  disabled: boolean;
  remove: (handle: string) => void;
}) {
  return draft.mentions.map(({ reference }) => {
    const label = `移除${resourceKindLabel(reference.kind)}引用 ${resourceDisplayName(reference.name, reference.presentation?.displayName)}`;
    return (
      <button
        key={reference.handle}
        type="button"
        className="composer-remove-mention"
        disabled={disabled}
        onClick={() => remove(reference.handle)}
      >
        {label}
      </button>
    );
  });
}
