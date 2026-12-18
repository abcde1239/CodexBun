import type { Workspace } from "@shared/workspace/workspace";

export const projectOrganizationKey = "codexBun.projectOrganization.v1";
export type Direction = -1 | 1;
type Group = { id: string; name: string };
export type ProjectOrganization = {
  groups: Group[];
  assignments: [path: string, groupId: string][];
  order: string[];
};
type Snapshot = { organization: ProjectOrganization; saveError: boolean };
const empty: ProjectOrganization = { groups: [], assignments: [], order: [] };
const initial: Snapshot = { organization: empty, saveError: false };
const limit = 64;
const changes = new EventTarget();
let cached: string | null | undefined;
let saved = initial;
let unsaved: Snapshot | undefined;

function validName(name: string) {
  return name.length > 0 && name.length <= 48 && !/[\p{Cc}\p{Cf}]/u.test(name);
}

function decode(raw: string | null): ProjectOrganization {
  try {
    const data = JSON.parse(raw ?? "null") as Partial<ProjectOrganization> | null;
    if (
      !data ||
      !Array.isArray(data.groups) ||
      !Array.isArray(data.assignments) ||
      !Array.isArray(data.order)
    )
      return empty;
    const ids = new Set<string>();
    const names = new Set<string>();
    const groups = data.groups
      .slice(0, limit)
      .filter((group) => {
        if (
          !group ||
          typeof group.id !== "string" ||
          !/^[a-z\d-]{1,64}$/i.test(group.id) ||
          typeof group.name !== "string" ||
          group.name !== group.name.trim() ||
          !validName(group.name) ||
          ids.has(group.id) ||
          names.has(group.name.toLowerCase())
        )
          return false;
        ids.add(group.id);
        names.add(group.name.toLowerCase());
        return true;
      })
      .map(({ id, name }) => ({ id, name }));
    const assigned = new Set<string>();
    const assignments = data.assignments.filter((pair) => {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        typeof pair[0] !== "string" ||
        !pair[0] ||
        assigned.has(pair[0]) ||
        !ids.has(pair[1])
      )
        return false;
      assigned.add(pair[0]);
      return true;
    });
    return {
      groups,
      assignments,
      order: [...new Set(data.order.filter((path) => typeof path === "string" && path))],
    };
  } catch {
    return empty;
  }
}

function read(): Snapshot {
  if (unsaved) return unsaved;
  try {
    const raw = window.localStorage.getItem(projectOrganizationKey);
    if (raw !== cached) {
      cached = raw;
      saved = { organization: decode(raw), saveError: false };
    }
    return saved;
  } catch {
    return saved;
  }
}

function subscribe(notify: () => void) {
  function sync(event: StorageEvent) {
    if (event.key !== null && event.key !== projectOrganizationKey) return;
    try {
      if (event.storageArea !== window.localStorage) return;
    } catch {
      return;
    }
    unsaved = undefined;
    notify();
  }
  window.addEventListener("storage", sync);
  changes.addEventListener("change", notify);
  return () => {
    window.removeEventListener("storage", sync);
    changes.removeEventListener("change", notify);
  };
}

function update(revise: (current: ProjectOrganization) => ProjectOrganization) {
  const current = read().organization;
  const organization = revise(current);
  if (current === organization) return;
  try {
    const raw = JSON.stringify(organization);
    window.localStorage.setItem(projectOrganizationKey, raw);
    cached = raw;
    saved = { organization, saveError: false };
    unsaved = undefined;
  } catch {
    unsaved = { organization, saveError: true };
  }
  changes.dispatchEvent(new Event("change"));
}

export function groupProjects(items: readonly Workspace[], organization: ProjectOrganization) {
  const ranks = new Map(organization.order.map((path, index) => [path, index]));
  const assignments = new Map(organization.assignments);
  const groups = organization.groups.map((group) => ({ ...group, items: [] as Workspace[] }));
  const fallback = { id: "", name: "未分组", items: [] as Workspace[] };
  const byId = new Map(groups.map((group) => [group.id, group]));
  for (const item of [...items].sort(
    (a, b) => (ranks.get(a.path) ?? ranks.size) - (ranks.get(b.path) ?? ranks.size),
  )) {
    (byId.get(assignments.get(item.path) ?? "") ?? fallback).items.push(item);
  }
  return [...groups, fallback];
}

function swap<T>(items: T[], from: number, to: number) {
  if (from < 0 || to < 0 || to >= items.length) return items;
  const next = [...items];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

function createGroupId() {
  // Packaged WebView2 serves views://, which need not be a secure context.
  // getRandomValues is available without relying on the secure-only randomUUID.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function saveGroup(value: string, id?: string) {
  const name = value.trim();
  if (!validName(name)) return "分组名称须为 1–48 个可显示字符。";
  let error = "";
  update((current) => {
    if (
      current.groups.some(
        (group) => group.id !== id && group.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      error = "已有同名分组。";
      return current;
    }
    if (id) {
      if (!current.groups.some((group) => group.id === id)) {
        error = "分组已不存在。";
        return current;
      }
      return {
        ...current,
        groups: current.groups.map((group) => (group.id === id ? { id, name } : group)),
      };
    }
    if (current.groups.length >= limit) {
      error = `最多可创建 ${limit} 个分组。`;
      return current;
    }
    return { ...current, groups: [...current.groups, { id: createGroupId(), name }] };
  });
  return error;
}

function removeGroup(id: string) {
  update((current) => ({
    ...current,
    groups: current.groups.filter((group) => group.id !== id),
    assignments: current.assignments.filter(([, groupId]) => groupId !== id),
  }));
}

function moveGroup(id: string, direction: Direction) {
  update((current) => {
    const from = current.groups.findIndex((group) => group.id === id);
    const groups = swap(current.groups, from, from + direction);
    return groups === current.groups ? current : { ...current, groups };
  });
}

function assignProject(path: string, id: string) {
  update((current) => {
    if (id && !current.groups.some((group) => group.id === id)) return current;
    const existing = current.assignments.find(([project]) => project === path)?.[1] ?? "";
    if (existing === id) return current;
    const assignments = current.assignments.filter(([project]) => project !== path);
    if (id) assignments.push([path, id]);
    return { ...current, assignments };
  });
}

function moveProject(items: readonly Workspace[], path: string, direction: Direction) {
  update((current) => {
    const group = groupProjects(items, current).find(({ items }) =>
      items.some((item) => item.path === path),
    );
    if (!group) return current;
    const from = group.items.findIndex((item) => item.path === path);
    const other = group.items[from + direction]?.path;
    if (!other) return current;
    const order = [...new Set([...current.order, ...items.map((item) => item.path)])];
    return { ...current, order: swap(order, order.indexOf(path), order.indexOf(other)) };
  });
}

export const organizationStore = {
  subscribe,
  read,
  initial,
  saveGroup,
  removeGroup,
  moveGroup,
  assignProject,
  moveProject,
};
