import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useRef, useState } from "react";
import {
  recoveryAges,
  recoveryKeepCounts,
  type WorktreeRecoveryState,
} from "@shared/git/worktreeRecovery";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { workspaceError } from "@renderer/features/workspaces/utils/workspaceError";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";

const ageOptions = recoveryAges.map((days) => ({ value: String(days), label: `${days} 天` }));
const countOptions = recoveryKeepCounts.map((count) => ({
  value: String(count),
  label: count === 0 ? "仅按闲置时间" : `${count} 个`,
}));

export function WorktreeRecoverySettings() {
  const [state, setState] = useState<WorktreeRecoveryState>();
  const [reload, setReload] = useState(0);
  const [activity, setActivity] = useState<"read" | "mutation" | null>("read");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(true);

  useEffect(() => {
    let current = true;
    void getDesktopRpc()
      .then(({ request }) => request.getWorktreeRecovery())
      .then(
        (result) => {
          if (current) {
            setState(result);
            if (reload > 0) setNotice("工作树回收状态已刷新。");
          }
        },
        (cause) => {
          if (current) setError(workspaceError("无法读取工作树回收设置。", cause));
        },
      )
      .finally(() => {
        if (current) {
          pending.current = false;
          setActivity(null);
        }
      });
    return () => {
      current = false;
    };
  }, [reload]);

  function refresh() {
    if (pending.current) return;
    pending.current = true;
    setActivity("read");
    setError("");
    setNotice("");
    setReload((value) => value + 1);
  }

  async function run(action: () => Promise<void>) {
    if (!state || pending.current || error) return;
    pending.current = true;
    setActivity("mutation");
    setNotice("");
    try {
      await action();
    } catch (cause) {
      setError(workspaceError("工作树操作未完成，请重新读取当前状态。", cause));
    } finally {
      pending.current = false;
      setActivity(null);
    }
  }

  function applyMutation(result: WorktreeRecoveryState) {
    setState((previous) =>
      result.candidates === undefined && previous?.candidates
        ? { ...result, candidates: previous.candidates }
        : result,
    );
  }

  function save(
    enabled: boolean,
    days: WorktreeRecoveryState["days"],
    keepRecent = state?.keepRecent,
  ) {
    if (!state) return;
    void run(async () => {
      const { request } = await getDesktopRpc();
      applyMutation(
        await request.setWorktreeRecovery({
          enabled,
          days,
          ...(keepRecent !== undefined && { keepRecent }),
          revision: state.revision,
        }),
      );
    });
  }

  const disabled = Boolean(activity) || !state || Boolean(error);
  return (
    <section className="settings-center-section" aria-label="工作树回收与恢复">
      <div className="settings-heading-actions">
        <h3>工作树回收与恢复</h3>
        <SettingsIconButton
          icon="refresh"
          label="刷新工作树回收状态"
          disabled={Boolean(activity)}
          onClick={refresh}
        />
      </div>
      <SettingsSwitchRow
        title="允许回收闲置工作树"
        description="回收范围限于 CodexBun 管理目录中已登记并纳入回收管理的工作树，包括手动纳入的旧工作树。只有达到闲置期限且没有未提交更改时才会回收。已显式跨宿主共享的项目会跳过。CodexBun 无法检测其他宿主自行打开目录的情况。回收会保留完整可恢复副本，不保证释放磁盘空间。"
        checked={state?.enabled ?? false}
        disabled={disabled}
        onChange={(enabled) => state && save(enabled, state.days)}
      />
      {state && (
        <>
          <SettingsSelectRow
            title="回收前的闲置时间"
            description="工作树至少闲置这么久才可回收。"
            value={String(state.days)}
            options={ageOptions}
            disabled={disabled || !state.enabled}
            onChange={(value) => {
              const days = recoveryAges.find((age) => String(age) === value);
              if (days) save(state.enabled, days);
            }}
          />
          <SettingsSelectRow
            title="每个仓库至少保留的工作树"
            description="按最近使用顺序保留指定数量的已纳管工作树。其余工作树达到闲置期限后才会回收。"
            value={String(state.keepRecent ?? 0)}
            options={countOptions}
            disabled={disabled || !state.enabled}
            onChange={(value) => {
              const count = recoveryKeepCounts.find((n) => String(n) === value);
              if (count !== undefined) save(state.enabled, state.days, count);
            }}
          />
          <button
            type="button"
            className="settings-center-action"
            disabled={disabled || !state.enabled}
            onClick={() =>
              void run(async () => {
                const { request } = await getDesktopRpc();
                const result = await request.collectOldWorktrees(undefined, {
                  maxRequestTime: Infinity,
                });
                applyMutation(result.state);
                setNotice(`已回收 ${result.collected} 个工作树，跳过 ${result.skipped} 个。`);
              })
            }
          >
            立即回收闲置工作树
          </button>
          {!!state.candidates?.length && (
            <>
              <h3>纳入已有工作树</h3>
              <p>可逐个纳入升级前已登记的工作树。每个工作树的闲置期从纳入时开始计算。</p>
              {state.candidates.map(({ path, repo }) => (
                <div className="settings-center-form-row" key={path}>
                  <span>
                    <strong>
                      <bdi>{path}</bdi>
                    </strong>
                    <span>
                      仓库 <bdi>{repo}</bdi>
                    </span>
                  </span>
                  <button
                    type="button"
                    className="settings-center-action"
                    aria-label={`纳入回收管理 ${path}`}
                    disabled={disabled}
                    onClick={() =>
                      void run(async () => {
                        const { request } = await getDesktopRpc();
                        setState(await request.adoptWorktreeForRecovery({ path, repo }));
                        setNotice(`已将 ${path} 纳入回收管理。`);
                      })
                    }
                  >
                    纳入回收管理
                  </button>
                </div>
              ))}
            </>
          )}
          <h3>恢复快照</h3>
          {state.snapshots.length === 0 && <p>没有可恢复的工作树快照。</p>}
          {state.snapshots.map(({ id, path, repo, savedAt }) => (
            <div className="settings-center-form-row" key={id}>
              <span>
                <strong>
                  <bdi>{path}</bdi>
                </strong>
                <span>
                  仓库 <bdi>{repo}</bdi>
                </span>
                <span>保存于 {new Date(savedAt).toLocaleString()}</span>
              </span>
              <button
                type="button"
                className="settings-center-action"
                aria-label={`恢复工作树 ${path}`}
                disabled={disabled}
                onClick={() =>
                  void run(async () => {
                    const { request } = await getDesktopRpc();
                    applyMutation(
                      await request.restoreWorktreeSnapshot({ id }, { maxRequestTime: Infinity }),
                    );
                    setNotice(`已恢复工作树 ${path}。`);
                  })
                }
              >
                恢复工作树
              </button>
            </div>
          ))}
        </>
      )}
      {activity === "read" ? (
        <LoadingSkeleton scene="settings-list" label="正在读取工作树回收设置" />
      ) : activity === "mutation" ? (
        <LoadingSkeleton scene="settings-row" label="正在处理工作树" />
      ) : (
        <p role="status">{notice}</p>
      )}
      {error && (
        <>
          <Notification type="error">{error}</Notification>
          <button type="button" className="settings-center-action" onClick={refresh}>
            重新读取工作树回收设置
          </button>
        </>
      )}
    </section>
  );
}
