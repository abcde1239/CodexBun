import { join } from "node:path";

type Storage = {
  hash: (key: string) => string;
  readJson: (file: string) => unknown;
  write: (file: string, value: object) => void;
  withLock: <T>(file: string, operation: () => T) => T;
};
const digest = /^[a-f0-9]{64}$/;
function scopes(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((key) => typeof key === "string"))
    throw Error("无法读取会话插件授权。");
  return value;
}
export function createPluginGrantStore(root: string, storage: Storage) {
  const { hash, readJson, write, withLock } = storage;
  const fileFor = (scopeId: string) => join(root, "plugin-grants-" + scopeId + ".json");
  function revoke(scopeId: string, id: string) {
    if (
      typeof scopeId !== "string" ||
      !digest.test(scopeId) ||
      typeof id !== "string" ||
      !digest.test(id)
    )
      throw Error("无效的插件授权标识。");
    const file = fileFor(scopeId);
    return withLock(file, () => {
      const grants = scopes(readJson(file));
      const remaining = grants.filter((scope) => hash(scope) !== id);
      if (remaining.length === grants.length) return false;
      write(file, remaining);
      return true;
    });
  }
  return {
    pluginGrants(project: string, thread: string) {
      if (
        typeof project !== "string" ||
        !project.trim() ||
        typeof thread !== "string" ||
        !thread.trim()
      )
        throw Error("缺少项目或会话标识。");
      const scopeId = hash(JSON.stringify([project, thread]));
      const file = fileFor(scopeId);
      const read = () => scopes(readJson(file));
      return {
        has: (scope: string) => read().includes(scope),
        add: (scope: string) => withLock(file, () => write(file, [...new Set([...read(), scope])])),
        list: () =>
          read().map((scope) => {
            const [, plugin, server, tool, operation] = JSON.parse(scope);
            return {
              id: hash(scope),
              label: [plugin ?? server, tool, operation].filter(Boolean).join(" · "),
            };
          }),
        revoke: (id: string) => revoke(scopeId, id),
      };
    },
  };
}
