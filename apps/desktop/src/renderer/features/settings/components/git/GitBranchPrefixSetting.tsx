import { useNotification } from "@renderer/features/app/components/Notification";
import { useId, useRef, useState } from "react";
import {
  normalizeBranchPrefix,
  saveBranchPrefix,
  useBranchPrefix,
} from "../../preferences/gitBranchPrefix";
import "./git-settings-editors.css";

export function GitBranchPrefixSetting() {
  const saved = useBranchPrefix();
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const help = useId();
  const messageId = useId();
  const [edit, setEdit] = useState<{ base: string; text: string }>();
  const [failure, notify] = useNotification();
  const [notice, setNotice] = useState<{ kind: "invalid" | "saved"; text: string }>();
  const prefix = edit ? normalizeBranchPrefix(edit.text) : saved;
  const dirty = !!edit && prefix !== edit.base;
  const stale = dirty && edit.base !== saved;
  const invalid = notice?.kind === "invalid" && !stale;
  const status = stale ? "分支前缀已在其他窗口更改，请重新载入。" : notice?.text;
  const showSaved = notice?.kind === "saved" && !stale;

  function finishEdit() {
    setEdit(undefined);
    input.current?.focus();
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        notify();
        if (!dirty || stale || composing.current) return;
        if (prefix === null) {
          setNotice({ kind: "invalid", text: "请输入有效的分支目录名，例如 feature/。" });
          return;
        }
        try {
          saveBranchPrefix(prefix);
          finishEdit();
          setNotice({ kind: "saved", text: "已保存分支前缀。" });
        } catch {
          setNotice(undefined);
          notify("无法保存分支前缀，请重试。");
        }
      }}
    >
      {failure}
      <label className="settings-center-form-row git-settings-prefix-row">
        <span>
          <strong>新分支前缀</strong>
          <span id={help}>创建分支时添加此前缀。留空可直接使用输入的分支名。</span>
        </span>
        <input
          ref={input}
          className="settings-text-input settings-path-input"
          aria-label="新分支前缀"
          aria-invalid={invalid}
          aria-describedby={invalid ? help + " " + messageId : help}
          placeholder="例如 feature/"
          spellCheck={false}
          maxLength={161}
          value={edit && (dirty || edit.base === saved) ? edit.text : saved}
          onChange={(event) => {
            setEdit({ base: dirty ? edit.base : saved, text: event.target.value });
            setNotice(undefined);
            notify();
          }}
          onBlur={() => {
            if (!dirty) setEdit(undefined);
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (composing.current ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229)
            ) {
              event.preventDefault();
              notify();
            }
          }}
        />
      </label>
      <div className="git-settings-editor-feedback">
        <p
          id={messageId}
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
              type="button"
              className="settings-center-action"
              onClick={() => {
                finishEdit();
                setNotice(undefined);
                notify();
              }}
            >
              {stale ? "重新载入" : "取消"}
            </button>
            {!stale && (
              <button type="submit" className="settings-center-action">
                保存前缀
              </button>
            )}
          </div>
        )}
      </div>
    </form>
  );
}
