import { useNotification } from "@renderer/features/app/components/Notification";
import { useId, useRef, useState } from "react";
import type { gitWritingInstructions } from "../../preferences/gitWritingInstructions";
import "./git-settings-editors.css";

export function GitWritingInstructionsSetting({
  preference,
  subject,
  placeholder,
  description,
}: {
  preference: ReturnType<typeof gitWritingInstructions>;
  subject: string;
  placeholder: string;
  description: string;
}) {
  const saved = preference.useValue();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [edit, setEdit] = useState<{ base: string; text: string }>();
  const [failure, notify] = useNotification();
  const [savedMessage, setSavedMessage] = useState("");
  const field = useId();
  const help = useId();
  const dirty = !!edit && edit.text.trim() !== edit.base;
  const stale = dirty && edit.base !== saved;
  const status =
    saved === null
      ? "无法读取已保存的" + subject + "指令。"
      : stale
        ? "指令已在其他窗口更改，请重新载入。"
        : savedMessage;
  const showSaved = saved !== null && !stale && Boolean(savedMessage);

  function finishEdit() {
    setEdit(undefined);
    textarea.current?.focus();
  }

  return (
    <form
      aria-label={subject + "生成指令"}
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        notify();
        if (!dirty || stale || saved === null) return;
        try {
          preference.save(edit.base, edit.text.trim());
          finishEdit();
          setSavedMessage("已保存" + subject + "指令。");
        } catch {
          setSavedMessage("");
          notify("无法保存指令，请重新载入后再试。");
        }
      }}
    >
      {failure}
      <div className="settings-text-field">
        <div className="git-settings-writing-header">
          <div className="git-settings-writing-label">
            <label htmlFor={field}>
              <strong>{subject}生成指令</strong>
            </label>
            <p id={help} className="git-settings-editor-description">
              {description}留空使用默认指令。
            </p>
          </div>
          <div className="git-settings-editor-feedback">
            <p
              className="git-settings-editor-status"
              data-saved={showSaved || undefined}
              role="status"
            >
              {showSaved ? (
                <>
                  <span aria-hidden="true">✓ 已保存</span>
                  <span className="git-settings-saved-message">{status}</span>
                </>
              ) : (
                status
              )}
            </p>
            {dirty && (
              <div className="git-settings-editor-actions">
                <button
                  className="settings-center-action"
                  type="button"
                  onClick={() => {
                    finishEdit();
                    setSavedMessage("");
                    notify();
                  }}
                >
                  {stale ? "重新载入" : "取消修改"}
                </button>
                {!stale && (
                  <button className="settings-center-action" type="submit">
                    保存指令
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <textarea
          ref={textarea}
          id={field}
          className="settings-text-editor settings-editor-six-rows"
          rows={6}
          aria-describedby={help}
          maxLength={preference.limit}
          disabled={saved === null}
          value={edit && (dirty || edit.base === saved) ? edit.text : (saved ?? "")}
          name="instructions"
          placeholder={placeholder}
          onChange={(event) => {
            if (saved !== null)
              setEdit({ base: dirty ? edit.base : saved, text: event.target.value });
            setSavedMessage("");
            notify();
          }}
          onBlur={() => {
            if (!dirty) setEdit(undefined);
          }}
        />
      </div>
    </form>
  );
}
