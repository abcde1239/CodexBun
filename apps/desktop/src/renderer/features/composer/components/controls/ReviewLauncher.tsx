import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReviewTarget } from "@shared/composer/composerModel";
import {
  reviewDeliveryOptions,
  useReviewDeliveryPreference,
} from "@renderer/features/settings/preferences/reviewDeliveryPreference";
export function ReviewLauncher({
  onCancel,
  select,
  detachedAvailable,
}: {
  onCancel: () => void;
  select: (target: ReviewTarget, prompt: string, detached: boolean) => void;
  detachedAvailable: boolean;
}) {
  const [kind, setKind] = useState("uncommittedChanges"),
    [value, setValue] = useState("");
  const preference = useReviewDeliveryPreference();
  const [delivery, setDelivery] = useState<string>(preference.value);
  const detached = detachedAvailable && delivery === "detached";
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  function cancel() {
    dialog.current?.close();
    onCancel();
  }
  return (
    <dialog
      ref={dialog}
      className="review-launcher external-web-link-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <h1 id={titleId}>代码审查</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          dialog.current?.close();
          const target: ReviewTarget =
            kind === "baseBranch"
              ? { type: "baseBranch", branch: value }
              : kind === "commit"
                ? { type: "commit", sha: value, title: null }
                : { type: "uncommittedChanges" };
          select(
            target,
            kind === "uncommittedChanges"
              ? "审查工作区中尚未提交的更改。"
              : `审查${kind === "commit" ? "提交" : "相对分支"}：${value}`,
            detached,
          );
        }}
      >
        <label>
          审查范围
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setValue("");
            }}
          >
            <option value="uncommittedChanges">未提交更改</option>
            <option value="baseBranch">对比分支</option>
            <option value="commit">指定提交</option>
          </select>
        </label>
        {kind !== "uncommittedChanges" && (
          <label>
            {kind === "commit" ? "完整提交 SHA" : "基础分支"}
            <input
              required
              pattern={
                kind === "commit"
                  ? "(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})"
                  : "[a-zA-Z0-9_.\\/\\-]{1,180}"
              }
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        )}
        {detachedAvailable && (
          <label>
            审查位置
            <select value={delivery} onChange={(event) => setDelivery(event.target.value)}>
              {reviewDeliveryOptions.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="external-web-link-actions">
          <button type="button" onClick={cancel}>
            取消
          </button>
          <button type="submit">{detached ? "开始独立审查" : "准备审查"}</button>
        </div>
      </form>
    </dialog>
  );
}
