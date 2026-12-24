import { skillLabels } from "../../tools/a2a/agentCard.ts";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { connectLocalPeer, peerOrigin } from "../../tools/a2a/localTransport.ts";
import {
  allowsLocalPathSharing,
  type AgentConfigAction,
  type ExternalSettings,
  type AgentProfile,
} from "../../../shared/conversation/externalAgents.ts";
import { externalAgentHistory } from "./externalAgentHistory.ts";

type Vault = Pick<typeof Bun.secrets, "get" | "set" | "delete">;
const service = "CodexBun.Experimental.A2A";
export function createAgentProfiles(directory: string, vault?: Vault) {
  const path = join(directory, "external-agents.v1.json");
  const credentials = () => vault ?? Bun.secrets;
  function read(): ExternalSettings {
    let data: string;
    try {
      data = readFileSync(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { enabled: false, profiles: [] };
      throw Error("无法读取智能体设置");
    }
    const parsed = JSON.parse(data) as ExternalSettings;
    if (!Array.isArray(parsed.profiles) || parsed.profiles.length > 8) throw Error("无效配置");
    return {
      enabled: parsed.enabled === true,
      profiles: parsed.profiles.map(
        ({ id, name, address, protocol, streaming, skillNames, retainHistory }) => {
          if (
            !/^[a-f0-9-]{36}$/.test(id) ||
            typeof name !== "string" ||
            name.length > 128 ||
            !["1.0", "0.3"].includes(protocol)
          )
            throw Error("无效配置");
          const labels = skillLabels(skillNames);
          const origin = peerOrigin(address);
          return {
            id,
            name,
            address: origin,
            ...(retainHistory === true &&
              allowsLocalPathSharing(origin) && { retainHistory: true as const }),
            protocol,
            streaming: streaming === true,
            ...(labels.length && { skillNames: labels }),
          };
        },
      ),
    };
  }
  function commit(value: ExternalSettings) {
    mkdirSync(directory, { recursive: true });
    const tmp = path + "." + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      renameSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
    return value;
  }
  function profile(id: string) {
    const state = read();
    const found = state.profiles.find((p) => p.id === id);
    if (!state.enabled || !found) throw Error("未启用");
    return found;
  }
  async function target(p: AgentProfile) {
    const [address, bearer] = JSON.parse(
      (await credentials().get({ service, name: p.id })) ?? "null",
    );
    if (address !== p.address || typeof bearer !== "string" || profile(p.id).address !== address)
      throw Error("凭据无效");
    return { address, bearer };
  }
  async function configure(
    req: AgentConfigAction,
    signal: AbortSignal,
    onChecked?: (modes?: string[]) => void,
  ) {
    signal.throwIfAborted();
    const state = read();
    if (req.action === "list") return state;
    if (req.action === "toggle") return commit({ ...state, enabled: req.enabled === true });
    if (req.action === "retainHistory") {
      const selected = state.profiles.find((p) => p.id === req.id);
      if (!selected || typeof req.enabled !== "boolean") throw Error("无效配置");
      if (req.enabled) {
        if (!state.enabled || !allowsLocalPathSharing(selected.address)) throw Error("未启用");
        if (selected.retainHistory) return state;
      } else {
        // Purge before acknowledging opt-out. Do not silently ignore a storage failure.
        externalAgentHistory(directory).remove((r) => r.profileId === req.id);
      }
      return commit({
        ...state,
        profiles: state.profiles.map((p) => {
          if (p.id !== req.id) return p;
          return { ...p, retainHistory: req.enabled ? true : undefined };
        }),
      });
    }
    if (!state.enabled) throw Error("未启用");
    if (req.action === "add") {
      const address = peerOrigin(req.address);
      const bearer = req.bearer;
      if (state.profiles.length >= 8 || state.profiles.some((p) => p.address === address))
        throw Error("地址重复或已达上限");
      const { card } = await connectLocalPeer({ address, bearer }, signal);
      const id = randomUUID();
      const ref = { service, name: id };
      await credentials().set({ ...ref, value: JSON.stringify([address, bearer]) });
      try {
        signal.throwIfAborted();
        if (JSON.stringify(read()) !== JSON.stringify(state)) throw Error("设置已更改");
        return commit({
          ...state,
          profiles: [
            ...state.profiles,
            {
              id,
              name: card.name,
              address,
              protocol: card.protocol,
              streaming: card.streaming,
              ...(card.skillNames && { skillNames: card.skillNames }),
            },
          ],
        });
      } catch (e) {
        await credentials().delete(ref);
        throw e;
      }
    }
    const selected = profile(req.id);
    if (req.action === "remove") {
      await credentials().delete({ service, name: selected.id });
      externalAgentHistory(directory).remove((r) => r.profileId === selected.id);
      const current = read();
      return commit({ ...current, profiles: current.profiles.filter((p) => p.id !== selected.id) });
    }
    if (req.action !== "check") throw Error("未知操作");
    const { card } = await connectLocalPeer(await target(selected), signal);
    if (card.name !== selected.name || card.protocol !== selected.protocol)
      throw Error("身份已变化");
    signal.throwIfAborted();
    const current = read();
    const live = current.profiles.find((p) => p.id === selected.id);
    if (!current.enabled || !live || JSON.stringify(live) !== JSON.stringify(selected))
      throw Error("设置已更改");
    onChecked?.(card.acceptedOutputModes);
    if (
      live.streaming === card.streaming &&
      JSON.stringify(live.skillNames) === JSON.stringify(card.skillNames)
    )
      return current;
    return commit({
      ...current,
      profiles: current.profiles.map((p) =>
        p.id === selected.id ? { ...p, streaming: card.streaming, skillNames: card.skillNames } : p,
      ),
    });
  }
  return { configure, profile, read, target };
}
