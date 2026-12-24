import { useEffect, useRef, useState } from "react";
import type { ContextReference } from "@shared/resources/contextReference";
import type { GitDiffSelection } from "@shared/git/gitWorktree";
import { Notification } from "@renderer/features/app/components/Notification";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { getGitWorktreeStatus } from "../../services/projectTools/gitWorktree";
import { externalAgentMessages } from "./locale";

const { delegate: messages } = externalAgentMessages;
type Props = {
  workspacePath: string;
  value?: ContextReference;
  disabled: boolean;
  onChange: (value?: ContextReference) => void;
};

export function ContextAttachment({ workspacePath, value, disabled, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (value?.kind === "file") file.current?.focus();
  }, [value?.kind]);
  const add = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useEffect(() => {
    if (!value && restore.current) {
      restore.current = false;
      add.current?.focus();
    }
  }, [value]);
  return (
    <div className="ext-context">
      {!value ? (
        <>
          <button
            type="button"
            ref={add}
            aria-expanded={open}
            disabled={disabled}
            onClick={() => setOpen(!open)}
          >
            <ToolIcon name="add" />
            {messages.addContext}
          </button>
          {open && (
            <>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange({ kind: "file", path: "" })}
              >
                <ToolIcon name="file" />
                {messages.localFile}
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange({ kind: "git-diff", group: "unstaged", path: "" })}
              >
                <ToolIcon name="sources" />
                {messages.gitDiff}
              </button>
            </>
          )}
        </>
      ) : (
        <>
          {value.kind === "file" ? (
            <input
              ref={file}
              className="ext-ref"
              aria-label={messages.relativePath}
              placeholder={messages.relativePath}
              value={value.path}
              disabled={disabled}
              onChange={(e) => onChange({ kind: "file", path: e.target.value })}
            />
          ) : (
            <DiffAttachment
              workspacePath={workspacePath}
              value={value}
              onChange={onChange}
              disabled={disabled}
            />
          )}
          <button
            type="button"
            disabled={disabled}
            className="ext-remove"
            aria-label={messages.removeContext}
            onClick={() => {
              restore.current = true;
              setOpen(false);
              onChange();
            }}
          >
            <ToolIcon name="close" />
          </button>
        </>
      )}
    </div>
  );
}

function DiffAttachment({
  workspacePath,
  value,
  disabled,
  onChange,
}: Props & { value: GitDiffSelection }) {
  const field = useRef<HTMLSelectElement>(null);
  const [changes, setChanges] = useState<GitDiffSelection[] | null>();
  useEffect(() => {
    let current = true;
    void getGitWorktreeStatus(workspacePath).then(
      (status) => {
        if (current)
          setChanges(
            status.entries.flatMap(({ group, path, status }) =>
              group === "untracked" || !["A", "D", "M"].includes(status) ? [] : [{ group, path }],
            ),
          );
      },
      () => {
        if (current) setChanges(null);
      },
    );
    return () => {
      current = false;
    };
  }, [workspacePath]);
  useEffect(() => {
    if (changes?.length && document.activeElement === document.body) field.current?.focus();
  }, [changes]);
  const selected =
    changes?.findIndex((change) => change.path === value.path && change.group === value.group) ??
    -1;
  return (
    <>
      <select
        ref={field}
        className="ext-ref"
        aria-label={messages.gitDiff}
        value={selected}
        disabled={disabled || !changes?.length}
        aria-busy={changes === undefined}
        onChange={(e) => {
          const item = changes?.[Number(e.target.value)];
          if (item) onChange({ kind: "git-diff", ...item });
        }}
      >
        <option value={-1} disabled>
          {changes?.length === 0 ? messages.noChanges : messages.selectDiff}
        </option>
        {changes?.map(({ group, path }, i) => (
          <option key={i} value={i}>
            {messages[group]} · {path}
          </option>
        ))}
      </select>
      {changes === null && <Notification type="error">{messages.referenceFailed}</Notification>}
    </>
  );
}
