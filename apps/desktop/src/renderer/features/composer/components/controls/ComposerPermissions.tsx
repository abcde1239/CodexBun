import { Notification } from "@renderer/features/app/components/Notification";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { MainChatPermissionMode } from "@shared/settings/permissions";
import {
  permissionAvailable,
  type ApprovalAvailability,
} from "../../hooks/useApprovalAvailability";
import { AutoReviewDiagnostic } from "./AutoReviewDiagnostic";

const modes = [
  {
    value: "request-approval",
    label: "请求批准",
    description: "需要额外权限时，由你决定是否批准。",
  },
  {
    value: "auto-review",
    label: "帮我批准",
    description: "需要额外权限时，由审核器评估操作。",
  },
  {
    value: "full-access",
    label: "完全访问权限",
    description: "可使用互联网，并访问当前系统用户可访问的文件。",
  },
] as const;
export type ComposerPermissionProps = {
  mode: MainChatPermissionMode | null;
  allowReadOnly?: boolean;
  scope?: string;
  saveError?: boolean;
  availability: ApprovalAvailability;
  disabled: boolean;
  onChange: (mode: MainChatPermissionMode) => void;
};
function PermissionIcon({ mode }: { mode: (typeof modes)[number]["value"] }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {mode === "auto-review" ? (
        <>
          <path d="m12 3 8 4v6c0 4-4 7-8 8-4-1-8-4-8-8V7z" />
          <path d="m8 10 2 2-2 2m5 0h3" />
        </>
      ) : mode === "request-approval" ? (
        <path d="M8 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v5a7 7 0 0 1-7 7h-1c-3 0-5-2-6-4l-2-4a1.6 1.6 0 0 1 2.6-1.8L8 13Z" />
      ) : (
        <>
          <path d="M12 3 20 7v5c0 4.3-3.2 7.4-8 9-4.8-1.6-8-4.7-8-9V7Z" />
          <path d="M12 8v5m0 3h.01" />
        </>
      )}
    </svg>
  );
}
const fullAccessCapabilities = [
  ["files", "文件和文件夹", "读取、创建、修改或删除当前系统用户可访问的文件。"],
  ["terminal", "终端命令", "运行命令、安装软件或更改系统设置。"],
  ["browser", "互联网和已连接的应用", "访问网站、发送数据并使用已启用的插件。"],
] as const;

function PermissionWarningIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M10.3 4.8a2 2 0 0 1 3.4 0l7.4 12.9a2 2 0 0 1-1.7 3H4.6a2 2 0 0 1-1.7-3zM12 9v4m0 4h.01" />
    </svg>
  );
}

export function ComposerPermissions({
  mode,
  allowReadOnly = false,
  scope,
  saveError = false,
  availability,
  disabled,
  onChange,
}: ComposerPermissionProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirmationScope = useRef<string>(undefined);
  const [detail, setDetail] = useState<"about" | "full" | null>(null);
  const selected = modes.find((item) => item.value === mode);
  const label = selected?.label ?? (mode === "read-only" ? "只读" : "选择权限");
  function closePanel() {
    panel.current?.hidePopover?.();
    trigger.current?.focus({ preventScroll: true });
  }
  function choices() {
    return Array.from(
      panel.current?.querySelectorAll<HTMLButtonElement>(".composer-permission-choice:enabled") ??
        [],
    );
  }
  useLayoutEffect(() => {
    if (disabled || (detail === "full" && confirmationScope.current !== scope)) {
      panel.current?.hidePopover?.();
      dialog.current?.close();
    }
  }, [detail, disabled, scope]);
  useLayoutEffect(() => {
    if (detail) {
      dialog.current?.showModal();
      cancel.current?.focus();
    }
  }, [detail]);
  return (
    <div
      className="composer-permissions"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !panel.current?.matches(":popover-open")) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closePanel();
          return;
        }
        const keys = ["Home", "End", "ArrowDown", "ArrowUp"];
        if (!keys.includes(event.key)) return;
        const items = choices();
        if (!items.length) return;
        const i = items.findIndex((item) => item === event.target);
        const n = items.length;
        event.preventDefault();
        event.stopPropagation();
        items[
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? n - 1
              : event.key === "ArrowDown"
                ? (i + 1) % n
                : i <= 0
                  ? n - 1
                  : i - 1
        ]?.focus();
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="composer-permission-trigger"
        data-mode={mode ?? undefined}
        aria-label={`当前对话权限：${label}`}
        aria-controls={id}
        popoverTarget={id}
        data-hover-tag="更改权限"
        data-hover-focus-key="Alt+2"
        disabled={disabled}
      >
        <span>{mode === "full-access" ? "完全访问" : label}</span>
      </button>
      <section
        ref={panel}
        id={id}
        className="composer-permission-panel"
        aria-labelledby={`${id}-heading`}
        aria-describedby={`${id}-scope`}
        popover="auto"
        onToggle={(e) => {
          const open = !disabled && e.newState === "open";
          if (open) {
            const items = choices();
            (
              items.find((item) => item.getAttribute("aria-pressed") === "true") ??
              items[0] ??
              panel.current?.querySelector<HTMLButtonElement>(".permission-heading button")
            )?.focus();
          }
        }}
      >
        <header className="permission-heading">
          <h2 id={`${id}-heading`}>应如何批准 CodexBun 操作？</h2>
          <button
            type="button"
            onClick={() => {
              closePanel();
              setDetail("about");
            }}
          >
            了解更多
          </button>
        </header>
        <p id={`${id}-scope`} className="permission-mode-hint">
          仅影响聊天工具。电脑操控单独授权。
        </p>
        {modes.map((option) => {
          const supported = permissionAvailable(availability, option.value);
          const reason =
            availability.status === "loading"
              ? "正在检查此项目的权限。"
              : availability.status === "error"
                ? "无法读取此项目的权限。"
                : "当前宿主未提供此模式。";
          return (
            <button
              key={option.value}
              className="composer-permission-choice"
              data-mode={option.value}
              type="button"
              aria-labelledby={`${id}-${option.value}-label`}
              aria-describedby={`${id}-${option.value}-description`}
              aria-pressed={mode === option.value}
              disabled={disabled || !supported}
              onClick={() => {
                if (disabled || !supported) return;
                closePanel();
                if (mode === option.value && mode === "full-access") return;
                if (option.value === "full-access") {
                  confirmationScope.current = scope;
                  setDetail("full");
                } else onChange(option.value);
              }}
            >
              <PermissionIcon mode={option.value} />
              <span>
                <strong id={`${id}-${option.value}-label`}>{option.label}</strong>
                <span id={`${id}-${option.value}-description`}>
                  {option.description}
                  {!supported && <span className="composer-permission-unavailable">{reason}</span>}
                </span>
              </span>
              {mode === option.value && (
                <svg
                  className="composer-permission-check"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  aria-hidden="true"
                >
                  <path d="m2 8 4 4 8-9" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          );
        })}
        {(allowReadOnly || mode === "read-only") && (
          <button
            type="button"
            className="composer-permission-choice composer-permission-read-only"
            aria-pressed={mode === "read-only"}
            disabled={disabled || !allowReadOnly || !permissionAvailable(availability, "read-only")}
            onClick={() => {
              closePanel();
              onChange("read-only");
            }}
          >
            {mode === "read-only" ? (
              <>
                <span aria-hidden="true">✓ </span>当前为只读
              </>
            ) : (
              "恢复只读"
            )}
          </button>
        )}
        {availability.status === "error" && availability.retry ? (
          <button
            type="button"
            className="composer-permission-choice"
            disabled={disabled}
            onClick={availability.retry}
          >
            重新读取权限
          </button>
        ) : (
          !allowReadOnly &&
          !mode &&
          availability.status === "ready" && (
            <p className="permission-mode-hint">
              请选择可用权限，或在「设置 → 常规」中允许只读模式。
            </p>
          )
        )}
      </section>
      {detail && (
        <dialog
          ref={dialog}
          className="permission-detail"
          data-detail={detail}
          aria-labelledby={`${id}-title`}
          aria-describedby={detail === "full" ? `${id}-warning ${id}-risk` : `${id}-warning`}
          onClose={() => {
            setDetail(null);
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          <h2 id={`${id}-title`}>
            {detail === "full" ? (
              <>
                <PermissionWarningIcon />
                要开启完全访问权限吗？
              </>
            ) : (
              "主聊权限的作用范围"
            )}
          </h2>
          {detail === "full" ? (
            <>
              <p id={`${id}-warning`}>
                在当前对话中，CodexBun 可以运行命令、使用互联网和操作文件，无需逐项批准。
              </p>
              <ul className="permission-detail-capabilities" aria-label="完全访问权限范围">
                {fullAccessCapabilities.map(([icon, title, description]) => (
                  <li key={icon} data-capability={icon}>
                    <ToolIcon name={icon} />
                    <div>
                      <strong>{title}</strong>
                      <span>{description}</span>
                    </div>
                  </li>
                ))}
              </ul>
              <p id={`${id}-risk`}>
                这可能导致数据丢失、敏感信息泄露，也可能受到提示注入影响。你可以切换到其他权限模式来关闭完全访问。
              </p>
            </>
          ) : (
            <p id={`${id}-warning`}>
              权限选择仅用于当前聊天。已保存对话会记住你选择的模式。每次发送由宿主核验。
            </p>
          )}
          {detail === "about" && availability.diagnosticWorkspacePath && (
            <AutoReviewDiagnostic
              key={availability.diagnosticWorkspacePath}
              workspacePath={availability.diagnosticWorkspacePath}
            />
          )}
          <div>
            <button ref={cancel} type="button" onClick={() => dialog.current?.close()}>
              {detail === "full" ? "取消" : "知道了"}
            </button>
            {detail === "full" && (
              <button
                className="permission-detail-confirm"
                type="button"
                disabled={disabled || !permissionAvailable(availability, "full-access")}
                onClick={() => {
                  if (
                    !disabled &&
                    confirmationScope.current === scope &&
                    permissionAvailable(availability, "full-access")
                  )
                    onChange("full-access");
                  dialog.current?.close();
                }}
              >
                <PermissionWarningIcon />
                允许此对话
              </button>
            )}
          </div>
        </dialog>
      )}
      {saveError && (
        <Notification type="warning">
          权限变更已应用到此窗口。保存失败，重开后请重新核对。
        </Notification>
      )}
    </div>
  );
}
