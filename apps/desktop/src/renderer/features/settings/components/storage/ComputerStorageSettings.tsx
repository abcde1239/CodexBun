import { Notification } from "@renderer/features/app/components/Notification";
import { locale } from "@codexbun/presentation/locale";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type {
  ComputerStorageEntry,
  ComputerStorageInventory,
  ComputerStorageProtection,
  ComputerStorageRequest,
  ComputerStorageResult,
} from "@shared/computer/computerStorage";
import { SettingsIconButton } from "../controls/SettingsIconButton";

type Preview = Extract<ComputerStorageResult, { action: "preview" }>;
type Busy = "inventory" | "preview" | "confirm" | "policy";
const storageStatus: Record<ComputerStorageProtection | "missing", string> = {
  readOnly: "内置或共享组件，无法在此清理",
  active: "使用中，暂时保留",
  modified: "文件已修改，暂时保留",
  unknown: "归属待核实，暂时保留",
  missing: "条目已不存在",
};
const purpose: Record<ComputerStorageEntry["kind"], string> = {
  driver: "驱动",
  component: "可重建组件",
  temporary: "临时文件",
  diagnostic: "诊断记录",
};
const formatDate = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
function bytes(value: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: idx ? 2 : 0 }).format(value)} ${units[idx]}`;
}
const isRetained = (entry: ComputerStorageEntry) =>
  entry.kind === "diagnostic" || !!entry.retainedReason;
const isBatchable = (entry: ComputerStorageEntry) =>
  entry.kind !== "driver" && !entry.protection && !isRetained(entry);

function StorageEntry({
  entry,
  selected,
  onSelect,
  onPreview,
  disabled,
}: {
  entry: ComputerStorageEntry;
  selected: boolean;
  onSelect: (selected: boolean) => void;
  onPreview: (trigger: HTMLButtonElement) => void;
  disabled: boolean;
}) {
  const label = entry.purpose || purpose[entry.kind];
  return (
    <div className="computer-storage-row">
      <div className="computer-storage-row-text">
        <strong>
          <bdi>{label}</bdi>
        </strong>
        <span>
          {purpose[entry.kind]} · {bytes(entry.bytes)} ·{" "}
          {entry.protection
            ? "暂不可释放"
            : isRetained(entry)
              ? "可单独清理"
              : `可释放 ${bytes(entry.bytes)}`}
        </span>
        {isRetained(entry) && (
          <span>
            来源：<bdi>{entry.application ?? "任务记录"}</bdi>
          </span>
        )}
        <span>
          最近使用：{entry.lastUsedAt === null ? "未知" : formatDate.format(entry.lastUsedAt)}
        </span>
        {(entry.protection || entry.retainedReason) && (
          <span>
            {[entry.protection && storageStatus[entry.protection], entry.retainedReason]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
      </div>
      <div className="computer-storage-row-actions">
        {!isRetained(entry) && (
          <label className="computer-storage-choice">
            <input
              type="checkbox"
              checked={selected}
              onChange={(event) => onSelect(event.currentTarget.checked)}
              disabled={disabled || !isBatchable(entry)}
            />
            <span>
              选择<span className="computer-storage-sr"> {label}</span>
            </span>
          </label>
        )}
        <button
          type="button"
          className="settings-center-action"
          aria-label={`预览清理 ${label}`}
          disabled={disabled || !!entry.protection}
          onClick={(event) => onPreview(event.currentTarget)}
        >
          预览清理…
        </button>
      </div>
    </div>
  );
}

async function storageRequest(input: ComputerStorageRequest): Promise<ComputerStorageResult> {
  return (await getDesktopRpc()).request.manageComputerStorage(input);
}

export function ComputerStorageSettings() {
  const sectionId = useId();
  const previewId = useId();
  const [inventory, setInventory] = useState<ComputerStorageInventory>();
  const [preview, setPreview] = useState<Preview>();
  const [previewOmitted, setPreviewOmitted] = useState(0);
  const [busy, setBusy] = useState<Busy>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [budget, setBudget] = useState("");
  const [unused, setUnused] = useState("");
  const lock = useRef(false);
  const refresh = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<"cancel" | "trigger" | "refresh" | undefined>(undefined);

  function acceptInventory(next: ComputerStorageInventory) {
    setInventory(next);
    setBudget(String(next.policy.budgetMiB));
    setUnused(String(next.policy.unusedDays));
    setSelected((prior) =>
      prior.filter((key) => next.entries.some((entry) => entry.key === key && isBatchable(entry))),
    );
  }
  useEffect(() => {
    let active = true;
    void storageRequest({ action: "inventory" }).then(
      (response) => {
        if (!active) return;
        if (response.action === "inventory") acceptInventory(response.inventory);
        else setError("无法读取应用组件和任务文件，请刷新后重试。");
      },
      () => {
        if (active) setError("无法读取应用组件和任务文件，请刷新后重试。");
      },
    );
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (busy) return;
    const focus = pendingFocus.current;
    pendingFocus.current = undefined;
    if (focus === "cancel") cancel.current?.focus();
    if (focus === "trigger")
      (trigger.current?.isConnected && !trigger.current.disabled
        ? trigger.current
        : refresh.current
      )?.focus();
    if (focus === "refresh") refresh.current?.focus();
  }, [preview, busy]);

  const entries = inventory?.entries ?? [];
  const selectable = entries.filter(isBatchable);
  const chosen = selectable.filter((entry) => selected.includes(entry.key)).map(({ key }) => key);
  const group = new Map<string, ComputerStorageEntry[]>();
  const retained: ComputerStorageEntry[] = [];
  const shared: ComputerStorageEntry[] = [];
  const drivers: ComputerStorageEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === "driver") drivers.push(entry);
    else if (isRetained(entry)) retained.push(entry);
    else if (entry.application === null) shared.push(entry);
    else group.set(entry.application, [...(group.get(entry.application) ?? []), entry]);
  }

  async function perform(action: Busy, run: () => Promise<void>, fallback: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(action);
    setError("");
    setNotice("");
    try {
      await run();
    } catch {
      setError(fallback);
    } finally {
      lock.current = false;
      setBusy(undefined);
    }
  }
  function load() {
    if (preview) return;
    void perform(
      "inventory",
      async () => {
        const response = await storageRequest({ action: "inventory" });
        if (response.action !== "inventory") throw Error();
        acceptInventory(response.inventory);
      },
      "无法刷新应用组件和任务文件，请重试。",
    );
  }
  function requestPreview(keys: string[], button: HTMLButtonElement) {
    if (preview || !keys.length || lock.current) return;
    trigger.current = button;
    void perform(
      "preview",
      async () => {
        const response = await storageRequest({ action: "preview", keys });
        if (response.action !== "preview" || !response.entries.length) throw Error();
        pendingFocus.current = "cancel";
        setPreviewOmitted(Math.max(0, keys.length - response.entries.length));
        setPreview(response);
      },
      "无法生成清理预览，条目可能已变更，请刷新后重试。",
    );
  }
  function closePreview() {
    if (lock.current) return;
    pendingFocus.current = "trigger";
    setPreview(undefined);
  }
  function confirm() {
    if (!preview) return;
    void perform(
      "confirm",
      async () => {
        const response = await storageRequest({
          action: "confirm",
          version: preview.version,
          keys: preview.entries.map(({ key }) => key),
        });
        if (response.action !== "confirm") throw Error();
        acceptInventory(response.inventory);
        setPreview(undefined);
        pendingFocus.current =
          response.status === "stale" || response.deletedCount > 0 ? "refresh" : "trigger";
        const labels = new Map(
          preview.entries.map((entry) => [entry.key, entry.purpose || purpose[entry.kind]]),
        );
        if (response.status === "stale") {
          setError("清理预览已失效，未删除文件。列表已刷新，请重新预览。");
          return;
        }
        setNotice(`已删除 ${response.deletedCount} 项，释放 ${bytes(response.deletedBytes)}。`);
        if (response.skipped.length || response.failed.length) {
          const skipped = response.skipped.map(
            ({ key, reason }) => `${labels.get(key) ?? "条目"}：${storageStatus[reason]}`,
          );
          const failed = response.failed.map((key) => labels.get(key) ?? "条目");
          setError(
            [
              skipped.length ? `已跳过 ${skipped.length} 项（${skipped.join("；")}）。` : "",
              failed.length
                ? `清理失败 ${failed.length} 项（${failed.join("、")}），可重新预览。`
                : "",
            ].join(""),
          );
        }
      },
      "未能确认清理结果，请关闭预览并刷新后再试。",
    );
  }
  function savePolicy(event: FormEvent) {
    event.preventDefault();
    if (!inventory || preview) return;
    const previous = inventory.policy;
    void perform(
      "policy",
      async () => {
        try {
          const response = await storageRequest({
            action: "savePolicy",
            policy: { budgetMiB: Number(budget), unusedDays: Number(unused) },
          });
          if (response.action !== "savePolicy") throw Error();
          acceptInventory(response.inventory);
          setNotice("已保存自动清理设置。");
        } catch (error) {
          setBudget(String(previous.budgetMiB));
          setUnused(String(previous.unusedDays));
          throw error;
        }
      },
      "无法保存自动清理设置，已恢复原设置。",
    );
  }
  const blocked = !!busy || !!preview;
  const renderEntries = (items: ComputerStorageEntry[]) =>
    items.map((entry) => (
      <StorageEntry
        key={entry.key}
        entry={entry}
        selected={selected.includes(entry.key)}
        disabled={blocked}
        onSelect={(checked) =>
          setSelected((prior) =>
            checked ? [...prior, entry.key] : prior.filter((key) => key !== entry.key),
          )
        }
        onPreview={(button) => requestPreview([entry.key], button)}
      />
    ));

  return (
    <section className="settings-center-section computer-storage" aria-labelledby={sectionId}>
      <div className="settings-heading-actions">
        <h3 id={sectionId}>应用组件与任务文件</h3>
        <SettingsIconButton
          icon="refresh"
          label="刷新应用组件与任务文件"
          ref={refresh}
          aria-disabled={blocked || (!inventory && !error)}
          onClick={() => {
            if (inventory || error) load();
          }}
        />
      </div>
      {!inventory && !error && (
        <LoadingSkeleton scene="settings-list" label="正在读取应用组件与任务文件" />
      )}
      {inventory?.status === "unavailable" && (
        <Notification type="error">暂时无法核对文件占用，请刷新后重试。</Notification>
      )}
      {inventory && inventory.status !== "unavailable" && (
        <>
          <p className="computer-storage-total">
            已占用 {inventory.status === "partial" && "至少 "}
            {bytes(inventory.totalBytes)} · 可释放 {inventory.status === "partial" && "至少 "}
            {bytes(inventory.reclaimableBytes)}
          </p>
          {inventory.status === "partial" && (
            <p role="status">部分文件尚未核实，只显示已确认的占用和可释放空间。</p>
          )}
          {!!drivers.length && (
            <div className="computer-storage-driver">
              <h4>基础驱动</h4>
              {drivers.map((entry) => (
                <div className="computer-storage-row" key={entry.key}>
                  <div className="computer-storage-row-text">
                    <strong>
                      <bdi>{entry.purpose || "基础驱动"}</bdi>
                    </strong>
                    <span>{bytes(entry.bytes)} · 只读，不参与清理</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          {entries.length === drivers.length && inventory.status === "ready" && (
            <p className="computer-empty">暂无应用组件或任务文件</p>
          )}
          {!!selectable.length && (
            <div className="computer-storage-batch">
              <label className="computer-storage-choice">
                <input
                  type="checkbox"
                  ref={(node) => {
                    if (node)
                      node.indeterminate = chosen.length > 0 && chosen.length < selectable.length;
                  }}
                  checked={selectable.length > 0 && chosen.length === selectable.length}
                  onChange={(event) =>
                    setSelected(event.currentTarget.checked ? selectable.map(({ key }) => key) : [])
                  }
                  disabled={blocked || !selectable.length}
                />
                全选可清理项
              </label>
              <button
                type="button"
                className="settings-center-action"
                disabled={blocked || !chosen.length}
                onClick={(event) => requestPreview(chosen, event.currentTarget)}
              >
                预览清理所选（{chosen.length}）
              </button>
            </div>
          )}
          {[...group].map(([application, items]) => (
            <details className="computer-storage-group" key={application}>
              <summary>
                <bdi>{application}</bdi>
                <span>{bytes(items.reduce((total, entry) => total + entry.bytes, 0))}</span>
              </summary>
              {renderEntries(items)}
            </details>
          ))}
          {!!shared.length && (
            <details className="computer-storage-group">
              <summary>
                共享组件
                <span>{bytes(shared.reduce((total, entry) => total + entry.bytes, 0))}</span>
              </summary>
              {renderEntries(shared)}
            </details>
          )}
          {!!retained.length && (
            <details className="computer-storage-group">
              <summary>
                已保留的记录<span>{retained.length} 项</span>
              </summary>
              {renderEntries(retained)}
            </details>
          )}
          <form className="computer-storage-policy" onSubmit={savePolicy}>
            <h4>自动清理</h4>
            <p>按需组件已用 {bytes(inventory.componentBytes)}。</p>
            <details className="computer-storage-policy-rules">
              <summary>查看清理规则</summary>
              <p>
                只清理空闲的可重建组件，使用中的文件会保留。优先清理失效或闲置到期的组件，超过上限时从最久未使用的组件开始清理。保存后即按新设置清理闲置组件。
              </p>
            </details>
            {inventory.overBudget && (
              <p role="status">已超过缓存上限，暂停准备新的组件。可在条目中查看文件保留的原因。</p>
            )}
            <fieldset disabled={blocked}>
              <legend className="computer-storage-sr">自动清理策略</legend>
              <label>
                缓存上限（MiB）
                <input
                  type="number"
                  min={1}
                  max={4096}
                  step={1}
                  required
                  value={budget}
                  onChange={(event) => setBudget(event.currentTarget.value)}
                />
              </label>
              <label>
                闲置天数
                <input
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  required
                  value={unused}
                  onChange={(event) => setUnused(event.currentTarget.value)}
                />
              </label>
              <button
                type="submit"
                className="settings-center-action"
                disabled={
                  Number(budget) === inventory.policy.budgetMiB &&
                  Number(unused) === inventory.policy.unusedDays
                }
              >
                保存
              </button>
            </fieldset>
          </form>
        </>
      )}
      {preview && (
        <section
          className="computer-storage-preview"
          aria-labelledby={previewId}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !busy) {
              event.stopPropagation();
              event.preventDefault();
              closePreview();
            }
          }}
        >
          <h4 id={previewId}>确认清理 {preview.entries.length} 项</h4>
          <p>
            预计释放 {bytes(preview.estimatedBytes)}。
            {preview.entries.some((entry) => entry.kind === "component")
              ? "下次使用时可能需要重新准备组件。"
              : ""}
          </p>
          {previewOmitted > 0 && (
            <p role="status">有 {previewOmitted} 项已变化或不可清理，未纳入本次预览。</p>
          )}
          {preview.entries.some(isRetained) && <p>保留的记录删除后无法重建。</p>}
          <ul>
            {preview.entries.map((entry) => (
              <li key={entry.key}>
                <bdi>{entry.application ?? (isRetained(entry) ? "任务记录" : "共享组件")}</bdi> ·{" "}
                <bdi>{entry.purpose || purpose[entry.kind]}</bdi> · {bytes(entry.bytes)}
              </li>
            ))}
          </ul>
          <div className="computer-storage-preview-actions">
            <button
              type="button"
              ref={cancel}
              className="settings-center-action"
              disabled={!!busy}
              onClick={closePreview}
            >
              取消
            </button>
            <button
              type="button"
              className="settings-center-action"
              disabled={!!busy || !!error}
              onClick={confirm}
            >
              确认清理
            </button>
          </div>
        </section>
      )}
      {error && <Notification type="error">{error}</Notification>}
      {(busy || notice) && (
        <p role="status">
          {busy
            ? {
                inventory: "正在刷新…",
                preview: "正在生成清理预览…",
                confirm: "正在清理所选文件…",
                policy: "正在保存…",
              }[busy]
            : notice}
        </p>
      )}
    </section>
  );
}
