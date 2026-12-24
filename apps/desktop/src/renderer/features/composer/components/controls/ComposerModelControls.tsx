import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { useComposerModels } from "../../hooks/useComposerModels";
import "./composer-model-controls.css";

export type ComposerModelCommand = "model" | "reasoning";
type Picker = ReturnType<typeof useComposerModels>;
type InheritedModel = import("@shared/composer/composerModel").ModelDisplay;

export function composerModelDisplay(picker: Picker, threadDisplay: InheritedModel | undefined) {
  // Display receipts without turning inherited metadata into turn/start overrides.
  const inherited = threadDisplay ?? picker.configured;
  const catalogDefault =
    !picker.options?.model && !inherited ? picker.models.find((item) => item.isDefault) : undefined;
  const inheritedEntry = picker.models.find((item) => item.id === inherited?.model);
  const effortModel = picker.model ?? inheritedEntry ?? catalogDefault;
  return { inherited, catalogDefault, inheritedEntry, effortModel };
}

const effortLabels: Record<string, string> = {
  none: "无",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  ultra: "Ultra",
};
const effortLabel = (value: string) =>
  Object.hasOwn(effortLabels, value) ? effortLabels[value] : value;

// A history receipt may contain only the engine ID until the catalog loads.
function compactName(label: string) {
  const match = /^gpt[- ](\d+(?:\.\d+)*)(?:-([a-z]+(?:-[a-z]+)*))?$/i.exec(label);
  if (!match) return label.replace(/^GPT[- ](?=\d)/i, "");
  return [
    match[1],
    ...(match[2]?.split("-") ?? []).map((part) => part[0].toUpperCase() + part.slice(1)),
  ].join(" ");
}

// CodexMonitor dd61b9a, ComposerMetaBar + useModels: separate catalog and choice.
// Like Codex desktop, expose both choices from a single toolbar popover instead of two selects.
export function ComposerModelControls({
  picker,
  disabled,
  inherited: threadDisplay,
  commandRequest,
  onCommandDismiss,
}: {
  picker: Picker;
  disabled: boolean;
  inherited?: InheritedModel;
  commandRequest?: { command: ComposerModelCommand };
  onCommandDismiss?: () => void;
}) {
  const { model, models, options, status, refreshing, refreshFailed } = picker;
  const panelId = useId();
  const modelListId = useId();
  const panel = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const modelEntry = useRef<HTMLButtonElement>(null);
  const effortInputs = useRef<HTMLDivElement>(null);
  const effortFocusOnChange = useRef(false);
  const commandOpened = useRef(false);
  const handledCommand = useRef(commandRequest);
  const [panelOpen, setPanelOpen] = useState(false);
  const [showModels, setShowModels] = useState(false);
  useEffect(() => {
    if (disabled) panel.current?.hidePopover?.();
  }, [disabled]);

  useLayoutEffect(() => {
    const openPanel = panel.current;
    const button = trigger.current;
    if (!commandRequest || handledCommand.current === commandRequest) return;
    if (disabled || !openPanel || !button || button.closest("[hidden], [inert]")) {
      handledCommand.current = commandRequest;
      return;
    }
    const showModelList = commandRequest.command === "model";
    if (showModels !== showModelList) {
      setShowModels(showModelList);
      return;
    }
    handledCommand.current = commandRequest;
    if (!openPanel.matches(":popover-open")) openPanel.showPopover?.({ source: button });
    commandOpened.current = openPanel.matches(":popover-open");
    if (commandOpened.current)
      (
        (showModelList
          ? modelEntry.current
          : effortInputs.current?.querySelector<HTMLElement>("input, button")) ?? modelEntry.current
      )?.focus({ preventScroll: true });
  }, [commandRequest, disabled, showModels]);

  const { inherited, catalogDefault, inheritedEntry, effortModel } = composerModelDisplay(
    picker,
    threadDisplay,
  );
  const knownModelLabel =
    model?.label ??
    options?.model ??
    inheritedEntry?.label ??
    inherited?.model ??
    catalogDefault?.label;
  const modelLabel =
    knownModelLabel ?? (status === "idle" || status === "loading" ? "正在读取模型" : "默认模型");
  // Shorten only recognizable GPT display names; keep catalog IDs and custom names intact.
  const compactModelLabel = compactName(modelLabel);
  const efforts = effortModel?.efforts ?? [];
  const explicitEffort = options?.effort;
  const inheritedEffort =
    !options?.model || options.model === inherited?.model ? inherited?.effort : undefined;
  const defaultEffort = effortModel?.defaultEffort;
  const displayEffort =
    explicitEffort ??
    inheritedEffort ??
    (defaultEffort && efforts.includes(defaultEffort) ? defaultEffort : undefined);
  const displayLabel = displayEffort ? effortLabel(displayEffort) : "由引擎决定";
  const step = efforts.indexOf(displayEffort ?? "");
  const showSlider = efforts.length > 1 && step >= 0;
  const progress = showSlider ? (step / (efforts.length - 1)) * 100 : 0;
  useLayoutEffect(() => {
    if (!effortFocusOnChange.current) return;
    effortFocusOnChange.current = false;
    effortInputs.current
      ?.querySelector<HTMLElement>("input, button")
      ?.focus({ preventScroll: true });
  }, [showSlider, explicitEffort]);
  const retryable = status === "error" || status === "empty";
  const catalogLoading = refreshing || status === "idle" || status === "loading";
  const feedback = refreshFailed
    ? "刷新失败，仍显示上次读取的模型。"
    : status === "empty"
      ? "没有可选模型，消息仍可发送。"
      : status === "error"
        ? "未能读取模型，消息仍可发送。"
        : "";

  return (
    <div
      className="composer-model-controls"
      onKeyDown={(event) => {
        const openPanel = panel.current;
        if (
          event.key !== "Escape" ||
          event.nativeEvent.isComposing ||
          !openPanel?.matches(":popover-open")
        )
          return;
        // Escape closes this disclosure before the enclosing project tools pane.
        event.preventDefault();
        event.stopPropagation();
        const returnToEditor = commandOpened.current;
        openPanel.hidePopover();
        if (returnToEditor) onCommandDismiss?.();
        else trigger.current?.focus({ preventScroll: true });
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="composer-model-button composer-model-trigger"
        data-hover-tag={`选择推理强度：${modelLabel}${displayEffort ? ` · ${effortLabel(displayEffort)}` : ""}`}
        data-hover-focus-key="Alt+1"
        aria-label={`模型与推理强度：${modelLabel} ${displayLabel}${catalogDefault ? "（目录默认）" : ""}`}
        disabled={disabled}
        popoverTarget={panelId}
        aria-controls={panelId}
      >
        <span className="composer-model-name">
          {!knownModelLabel && (status === "loading" || picker.resolvingDefault) ? (
            <span className="model-loading-slot" aria-hidden="true">
              <LoadingSkeleton scene="label" label="" />
            </span>
          ) : (
            compactModelLabel
          )}
        </span>
        {displayEffort && (
          <span className="composer-model-effort">
            {displayEffort && effortLabel(displayEffort)}
          </span>
        )}
      </button>
      <section
        ref={panel}
        id={panelId}
        className="composer-model-panel"
        aria-label="本次发送设置"
        popover="auto"
        onToggle={(event) => {
          setPanelOpen(event.newState === "open");
          if (event.newState === "closed") {
            commandOpened.current = false;
            setShowModels(false);
          }
        }}
      >
        {!showModels && (
          <>
            <strong className="composer-model-current" data-override={step >= 0}>
              {displayLabel}
            </strong>
            <button
              type="button"
              className="composer-model-button composer-model-reset"
              aria-label="重置模型和推理强度"
              data-hover-tag="重置模型和推理强度"
              disabled={disabled || !options}
              onClick={() => {
                picker.selectModel("");
                modelEntry.current?.focus();
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                <path d="M3 12a9 9 0 1 1 2.6 6.4M3 5v7h7" />
              </svg>
            </button>
          </>
        )}
        <button
          ref={modelEntry}
          type="button"
          className="composer-model-button composer-model-entry"
          aria-label={showModels ? "返回推理强度" : `选择模型：${modelLabel}`}
          aria-expanded={showModels}
          aria-controls={modelListId}
          disabled={disabled}
          onClick={() => setShowModels((visible) => !visible)}
        >
          <span>{showModels ? "选择模型" : compactModelLabel}</span>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <path d={showModels ? "m10 4-4 4 4 4" : "m6 4 4 4-4 4"} />
          </svg>
        </button>
        <div id={modelListId} className="composer-model-list" hidden={!showModels}>
          {models.map((item) => (
            <button
              key={item.id}
              type="button"
              className="composer-model-button composer-model-choice"
              aria-pressed={item.id === effortModel?.id}
              disabled={disabled}
              onClick={() => {
                if (item.id !== model?.id) picker.selectModel(item.id);
                setShowModels(false);
                modelEntry.current?.focus();
              }}
            >
              {compactName(item.label)}
            </button>
          ))}
        </div>
        {!showModels &&
          (efforts.length ? (
            <div ref={effortInputs}>
              {showSlider ? (
                <div
                  className="composer-model-slider"
                  style={{ "--effort-progress": `${progress}%` } as CSSProperties}
                >
                  <input
                    type="range"
                    min={0}
                    max={efforts.length - 1}
                    step={1}
                    value={step}
                    aria-label="推理强度"
                    aria-valuetext={displayLabel}
                    disabled={disabled}
                    onChange={(event) => {
                      const effort = efforts[event.currentTarget.valueAsNumber];
                      if (effort) picker.selectEffort(effort, effortModel?.id);
                    }}
                  />
                  <div className="composer-model-ticks" aria-hidden="true">
                    {efforts.map((effort) => (
                      <span key={effort} />
                    ))}
                  </div>
                </div>
              ) : (
                <div className="composer-model-effort-choices" role="group" aria-label="推理强度">
                  {efforts.map((effort) => (
                    <button
                      key={effort}
                      type="button"
                      className="composer-model-button composer-model-choice"
                      aria-pressed={effort === displayEffort}
                      disabled={disabled}
                      onClick={() => {
                        effortFocusOnChange.current = efforts.length > 1;
                        picker.selectEffort(effort, effortModel?.id);
                      }}
                    >
                      {effortLabel(effort)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            !catalogLoading &&
            !feedback && (
              <p className="composer-model-feedback">
                {model ? "此模型没有可调整的推理档位。" : "选择模型后可调整推理强度。"}
              </p>
            )
          ))}
        {catalogLoading ? (
          <LoadingSkeleton scene="control" label="正在读取模型" />
        ) : status === "empty" && !refreshFailed ? (
          <p className="composer-model-feedback" role="status">
            {feedback}
          </p>
        ) : panelOpen && feedback ? (
          <Notification type={refreshFailed ? "warning" : "error"}>{feedback}</Notification>
        ) : null}
        {retryable && (
          <button
            type="button"
            className="composer-model-button composer-model-retry"
            disabled={disabled}
            onClick={() => {
              modelEntry.current?.focus();
              void picker.refresh();
            }}
          >
            重试读取模型
          </button>
        )}
      </section>
    </div>
  );
}
