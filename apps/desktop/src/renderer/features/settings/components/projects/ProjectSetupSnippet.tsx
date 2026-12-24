import { useNotification } from "@renderer/features/app/components/Notification";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { useId, useRef, useState } from "react";
import {
  saveSetupSnippet,
  setupSnippetLimit,
  useSavedSetupSnippet,
} from "../../preferences/projectSetupSnippet";
import "./project-environment.css";

export function ProjectSetupSnippet({ path }: { path: string }) {
  const saved = useSavedSetupSnippet(path);
  const [edit, setEdit] = useState<{ base: string; text: string } | null>(null);
  const [notice, notify] = useNotification();
  const [feedback, setFeedback] = useState("");
  const conflict = !!edit && edit.base !== saved;
  const text = edit?.text ?? saved ?? "";
  const dirty = edit !== null && text !== saved;
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  function focusSnippet() {
    (saved === null ? heading.current : editor.current)?.focus();
  }
  function save() {
    if (!edit || saved === null || conflict) return;
    const result = saveSetupSnippet(path, edit.base, edit.text);
    if (result === "saved") {
      focusSnippet();
      setEdit(null);
      notify(edit.text ? "已保存准备片段。" : "已清除准备片段。", "success");
    } else if (result === "invalid") setFeedback("片段过长，未保存。");
    else notify("未能保存；原片段未被替换。");
  }
  async function copy() {
    if (dirty || !saved || conflict) return;
    try {
      await navigator.clipboard.writeText(saved);
      notify("已复制准备片段，未执行。", "success");
    } catch {
      notify("无法写入剪贴板，可在文本框中手动选择并复制。");
    }
  }
  return (
    <div className="project-setup-snippet">
      <div className="project-setup-snippet-header">
        <div>
          <h3 ref={heading} tabIndex={-1}>
            <label htmlFor={`${id}-editor`}>项目准备片段</label>
          </h3>
          <p id={`${id}-help`} className="environment-settings-note">
            可保存准备步骤或命令文本供人工核对；不会自动执行。以明文保存在此设备，请勿填写令牌、密码或私钥。最多{" "}
            {setupSnippetLimit} 个 UTF-16 代码单元。
          </p>
        </div>
        <SettingsIconButton
          disabled={dirty || !saved || conflict}
          onClick={() => void copy()}
          label="复制已保存片段"
          icon="copy"
        />
      </div>
      <textarea
        id={`${id}-editor`}
        ref={editor}
        className="settings-text-editor settings-code-editor settings-editor-six-rows"
        aria-describedby={`${id}-help`}
        value={text}
        disabled={saved === null}
        maxLength={setupSnippetLimit}
        rows={6}
        spellCheck={false}
        onChange={(e) => {
          if (saved !== null) {
            setEdit({ base: edit?.base ?? saved, text: e.currentTarget.value });
            setFeedback("");
            notify();
          }
        }}
      />
      {(dirty || conflict) && (
        <div className="settings-organization-actions">
          <button
            type="button"
            className="settings-center-action"
            onClick={() => {
              focusSnippet();
              setEdit(null);
              setFeedback("");
              notify();
            }}
          >
            {conflict ? "重新载入片段" : "撤销片段修改"}
          </button>
          {dirty && (
            <button
              type="button"
              className="settings-center-action"
              disabled={conflict || text.length > setupSnippetLimit}
              onClick={save}
            >
              保存准备片段
            </button>
          )}
        </div>
      )}
      {notice}
      <p role="status" className="environment-settings-note">
        {saved === null
          ? "当前无法读取准备片段，未覆盖本地数据。"
          : conflict
            ? "已保存的片段发生变化，请重新载入。"
            : feedback || (dirty ? "片段尚未保存。" : "")}
      </p>
    </div>
  );
}
