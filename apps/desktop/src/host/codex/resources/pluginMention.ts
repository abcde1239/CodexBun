// Codex 0.172.0 host PluginId: plugin name and marketplace are ASCII path segments.
// Intentionally exclude opaque selected-root IDs and app/browser targeting parameters.
const hostPluginId = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*@[A-Za-z0-9_-]+$/;

const prefix = "plugin://";
const validPluginId = (id: string) => id.length <= 256 && hostPluginId.test(id);

export function pluginMentionPath(id: string) {
  return validPluginId(id) ? `${prefix}${id}` : undefined;
}

export function readPluginMentionId(path: string) {
  if (!path.startsWith(prefix)) return;
  const id = path.slice(prefix.length);
  return validPluginId(id) ? id : undefined;
}
