import { Notification } from "@renderer/features/app/components/Notification";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSelect } from "../controls/SettingsSelect";
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { Workspace } from "@shared/workspace/workspace";
import { useProjectOrganization } from "@renderer/features/workspaces/hooks/useProjectOrganization";
import { groupProjects } from "@renderer/features/workspaces/state/projectOrganization";

type Organization = ReturnType<typeof useProjectOrganization>;
type Group = Organization["organization"]["groups"][number];
type Move = (button: HTMLButtonElement, action: () => void) => void;

function NameForm({
  label,
  initial,
  button,
  save,
  inputRef,
}: {
  label: string;
  initial: string;
  button: string;
  save: (value: string) => string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const id = useId();
  const local = useRef<HTMLInputElement>(null);
  const input = inputRef ?? local;
  const [draft, setDraft] = useState({ initial, name: initial, error: "" });
  const { name, error } = draft.initial === initial ? draft : { name: initial, error: "" };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = save(name);
    setDraft({ initial, name: problem ? name : initial ? name.trim() : "", error: problem });
    if (problem) input.current?.focus();
  }
  return (
    <form className="settings-organization-name" aria-labelledby={`${id}-label`} onSubmit={submit}>
      <label id={`${id}-label`} htmlFor={id}>
        {label}
      </label>
      <div>
        <input
          id={id}
          ref={input}
          type="text"
          name="groupName"
          value={name}
          maxLength={48}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => {
            setDraft({ initial, name: event.currentTarget.value, error: "" });
          }}
        />
        <button type="submit" className="settings-center-action">
          {button}
        </button>
      </div>
      {error && (
        <span id={`${id}-error`} role="alert" className="settings-center-error">
          {error}
        </span>
      )}
    </form>
  );
}

function OrganizationGroup({
  group,
  index,
  count,
  actions,
  onMove,
  onDelete,
}: {
  group: Group;
  index: number;
  count: number;
  actions: Organization;
  onMove: Move;
  onDelete: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const askDelete = useRef<HTMLButtonElement>(null);
  return (
    <li className="settings-organization-group">
      <NameForm
        label={`分组名称：${group.name}`}
        initial={group.name}
        button="保存名称"
        save={(name) => actions.saveGroup(name, group.id)}
      />
      <div className="settings-organization-actions">
        <SettingsIconButton
          disabled={index === 0}
          data-project-order
          label={`上移分组：${group.name}`}
          onClick={(event) => onMove(event.currentTarget, () => actions.moveGroup(group.id, -1))}
          icon="up"
        />
        <SettingsIconButton
          disabled={index === count - 1}
          data-project-order
          label={`下移分组：${group.name}`}
          onClick={(event) => onMove(event.currentTarget, () => actions.moveGroup(group.id, 1))}
          icon="down"
        />
        <SettingsIconButton
          ref={askDelete}
          aria-expanded={confirm}
          label={`删除分组：${group.name}`}
          onClick={() => setConfirm(!confirm)}
          icon="remove"
        />
      </div>
      {confirm && (
        <div className="settings-organization-confirm">
          <p>该分组中的项目会回到「未分组」，不会删除登记或文件。</p>
          <div className="settings-organization-actions">
            <button type="button" className="settings-center-action" onClick={onDelete}>
              确认删除分组
            </button>
            <button
              type="button"
              className="settings-center-action"
              onClick={() => {
                setConfirm(false);
                askDelete.current?.focus();
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function ProjectOrganizationSettings({ items }: { items: readonly Workspace[] }) {
  const actions = useProjectOrganization();
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const groups = groupProjects(items, actions.organization).map((group) => ({
    ...group,
    items: group.items.filter((project) =>
      [group.name, project.name, project.path].some((value) => value.toLowerCase().includes(term)),
    ),
  }));
  const matches = groups.reduce((total, group) => total + group.items.length, 0);
  const createInput = useRef<HTMLInputElement>(null);
  const reselectProject = useRef<string | null>(null);
  const movedFrom = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const origin = movedFrom.current;
    movedFrom.current = null;
    if (!origin?.isConnected) return;
    // Reordering can detach a focused DOM node. At a boundary the opposing
    // action remains enabled in the same row, and Tab continues from there.
    const target = origin.disabled
      ? origin.parentElement?.querySelector<HTMLButtonElement>("button[data-project-order]:enabled")
      : origin;
    target?.focus({ preventScroll: true });
  }, [actions.organization]);

  const move: Move = (button, action) => {
    if (document.activeElement === button) movedFrom.current = button;
    action();
  };
  return (
    <section className="settings-center-section settings-organization">
      <h3>项目分组与排序</h3>
      <p>修改后立即应用到侧栏，不移动文件，不改变当前项目或会话。</p>
      {actions.saveError && (
        <Notification type="error">无法保存项目分组，本次窗口中仍可使用。</Notification>
      )}
      <NameForm
        label="新分组名称"
        initial=""
        button="添加分组"
        save={actions.saveGroup}
        inputRef={createInput}
      />
      {actions.organization.groups.length > 0 && (
        <ul className="settings-organization-groups">
          {actions.organization.groups.map((group, index, all) => (
            <OrganizationGroup
              key={group.id}
              group={group}
              index={index}
              count={all.length}
              actions={actions}
              onMove={move}
              onDelete={() => {
                actions.removeGroup(group.id);
                createInput.current?.focus();
              }}
            />
          ))}
        </ul>
      )}
      {items.length > 0 && (
        <label className="settings-center-form-row">
          <span>
            <strong>查找已登记项目</strong>
            <span>按名称、目录或分组筛选。清除搜索后可调整组内顺序。</span>
          </span>
          <input
            type="search"
            aria-label="查找已登记项目"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
        </label>
      )}
      {term && <p role="status">{matches ? `找到 ${matches} 个项目。` : "未找到匹配的项目。"}</p>}
      {groups
        .filter((group) => group.items.length > 0)
        .map((group) => (
          <div key={group.id}>
            <h4>{group.name}</h4>
            <ul className="settings-center-projects">
              {group.items.map(({ name, path }, index) => (
                <li key={path}>
                  <strong>{name}</strong>
                  <span>{path}</span>
                  <div className="settings-organization-actions">
                    {actions.organization.groups.length > 0 && (
                      <label className="settings-organization-assignment">
                        <span>分组</span>
                        <SettingsSelect
                          aria-label={`项目分组：${name}`}
                          value={group.id}
                          options={[
                            { value: "", label: "未分组" },
                            ...actions.organization.groups.map((candidate) => ({
                              value: candidate.id,
                              label: candidate.name,
                            })),
                          ]}
                          ref={(select) => {
                            if (select && reselectProject.current === path) {
                              reselectProject.current = null;
                              select.focus({ preventScroll: true });
                            }
                          }}
                          onChange={(event) => {
                            const { currentTarget } = event;
                            if (currentTarget.value === group.id) return;
                            if (document.activeElement === currentTarget)
                              reselectProject.current = path;
                            actions.assignProject(path, currentTarget.value);
                          }}
                        />
                      </label>
                    )}
                    <SettingsIconButton
                      disabled={Boolean(term) || index === 0}
                      data-project-order
                      label={`上移项目：${name}`}
                      onClick={(event) =>
                        move(event.currentTarget, () => actions.moveProject(items, path, -1))
                      }
                      icon="up"
                    />
                    <SettingsIconButton
                      disabled={Boolean(term) || index === group.items.length - 1}
                      data-project-order
                      label={`下移项目：${name}`}
                      onClick={(event) =>
                        move(event.currentTarget, () => actions.moveProject(items, path, 1))
                      }
                      icon="down"
                    />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
    </section>
  );
}
