import { readProviderModels, validModel } from "./modelDiscovery.ts";
import { providerSnapshot } from "./providerLaunch.ts";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  NewProvider,
  ProviderProfile,
  ProviderSettings,
  ProviderLookup,
} from "../../../shared/settings/providerSettings.ts";

type Vault = Pick<typeof Bun.secrets, "get" | "set" | "delete">;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validKey = (key: unknown): key is string =>
  typeof key === "string" && /^[!-~]{1,2048}$/.test(key);

function profile(
  id: string,
  input: Omit<ProviderProfile, "id" | "models"> & { models?: string[] },
): ProviderProfile {
  if (
    (input.protocol !== undefined &&
      input.protocol !== "responses" &&
      input.protocol !== "chat-completions") ||
    typeof id !== "string" ||
    !uuid.test(id) ||
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.length > 80 ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(input.name) ||
    !validModel(input.model)
  )
    throw new Error("请检查供应商名称和默认模型。");
  const models = input.models === undefined ? [input.model] : input.models;
  if (
    !Array.isArray(models) ||
    models.length > 4096 ||
    !models.every(validModel) ||
    !models.includes(input.model)
  )
    throw new Error("请选择列表中的默认模型。");
  return {
    id,
    name: input.name.trim(),
    protocol: input.protocol ?? "responses",
    baseUrl: baseAddress(input.baseUrl),
    model: input.model,
    models: [...new Set(models)],
  };
}

function baseAddress(baseUrl: string) {
  if (typeof baseUrl !== "string" || baseUrl.length > 512 || /[\s?#@\\]/.test(baseUrl))
    throw new Error("请填写有效的 API 基础地址。");
  const url = URL.parse(baseUrl);
  if (
    !url ||
    url.username ||
    url.password ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  )
    throw new Error("基础地址需要 HTTPS，本机回环地址也可使用 HTTP。");
  // Percent encoding can expand the value past the limit enforced on reload.
  const address = url.href.replace(/\/+$/, "");
  if (address.length > 512) throw new Error("请填写有效的 API 基础地址。");
  return address;
}

export function createProviderStore(
  directory: string,
  vault?: Vault,
  service = "CodexBun.Responses",
) {
  const path = join(directory, "providers.v1.json");
  const credentials = () => {
    const backend = vault ?? (typeof Bun === "undefined" ? undefined : Bun.secrets);
    if (!backend) throw new Error("系统凭据库不可用。");
    return backend;
  };
  function settings(): ProviderSettings {
    let data: string;
    try {
      data = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { profiles: [], activeId: null };
      throw new Error("无法读取 CodexBun 供应商配置。");
    }
    try {
      const parsed = JSON.parse(data) as ProviderSettings;
      if (!Array.isArray(parsed.profiles) || parsed.profiles.length > 64) throw new Error();
      const profiles = parsed.profiles.map((p) => profile(p.id, p));
      if (
        new Set(profiles.map((p) => p.id)).size !== profiles.length ||
        (parsed.activeId !== null && !profiles.some((p) => p.id === parsed.activeId))
      )
        throw new Error();
      return { profiles, activeId: parsed.activeId };
    } catch {
      throw new Error("CodexBun 供应商配置损坏，无法建立新连接。");
    }
  }
  function commit(next: ProviderSettings) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const tmp = path + "." + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
      renameSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
    return next;
  }
  // Bind each short-lived catalog to both the destination and the credential that read it.
  const catalogs = new Map<string, { models: string[]; expires: number }>();
  const cacheKey = (url: string, key: string) =>
    createHash("sha256").update(url).update("\0").update(key).digest("hex");
  function find(id: string) {
    const p = settings().profiles.find((p) => p.id === id);
    if (!p) throw new Error("找不到供应商档案。");
    return p;
  }
  async function discover(input: ProviderLookup, owner?: AbortSignal) {
    owner?.throwIfAborted();
    let url: string, key: string;
    if ("id" in input) {
      const p = find(input.id);
      url = p.baseUrl;
      key = await secret(p);
    } else {
      url = baseAddress(input.baseUrl);
      key = input.apiKey;
    }
    if (!validKey(key)) throw new Error("请输入有效的 API Key。");
    owner?.throwIfAborted();
    const hash = cacheKey(url, key);
    catalogs.delete(hash);
    const models = await readProviderModels(url, key, owner);
    owner?.throwIfAborted();
    if (catalogs.size >= 64) catalogs.delete(catalogs.keys().next().value!);
    catalogs.set(hash, { models, expires: Date.now() + 10 * 60_000 });
    return models;
  }
  async function selectedModels(url: string, key: string, model: string) {
    const entry = catalogs.get(cacheKey(url, key));
    const models =
      entry && entry.expires > Date.now()
        ? entry.models
        : await discover({ baseUrl: url, apiKey: key });
    if (!models.includes(model)) throw new Error("默认模型已不在列表中，请刷新后重新选择。");
    return models;
  }
  async function updateDefault({ id, model }: { id: string; model: string }) {
    const p = find(id);
    const models = await selectedModels(p.baseUrl, await secret(p), model);
    const state = settings();
    return commit({
      ...state,
      profiles: state.profiles.map((saved) => (saved.id === id ? { ...p, model, models } : saved)),
    });
  }
  async function save(input: NewProvider) {
    const p = profile(randomUUID(), input);
    if (!validKey(input.apiKey)) throw new Error("请输入有效的 API Key。");
    p.models = await selectedModels(p.baseUrl, input.apiKey, p.model);
    const ref = { service, name: p.id };
    try {
      await credentials().set({ ...ref, value: JSON.stringify([p.baseUrl, input.apiKey]) });
    } catch {
      throw new Error("系统凭据库未能保存密钥。");
    }
    try {
      const state = settings();
      if (state.profiles.length >= 64) throw new Error("供应商档案已达上限。");
      return commit({ ...state, profiles: [...state.profiles, p] });
    } catch (error) {
      await credentials().delete(ref);
      throw error;
    }
  }
  function select(id: string | null) {
    const state = settings();
    if (id !== null && !state.profiles.some((p) => p.id === id))
      throw new Error("找不到供应商档案。");
    return commit({ ...state, activeId: id });
  }
  function active() {
    const state = settings();
    return state.profiles.find((p) => p.id === state.activeId);
  }
  async function secret(p: ProviderProfile): Promise<string> {
    try {
      const [address, token] = JSON.parse(
        (await credentials().get({ service, name: p.id })) ?? "null",
      );
      if (address !== p.baseUrl || !validKey(token)) throw new Error();
      return token;
    } catch {
      throw new Error("无法读取与此地址匹配的系统凭据，未连接供应商。");
    }
  }
  async function launch(p: ProviderProfile, savedProvider?: string) {
    const key = await secret(p);
    return providerSnapshot(p, key, savedProvider);
  }
  return { settings, save, select, active, launch, discover, updateDefault };
}

let desktopStore: ReturnType<typeof createProviderStore> | undefined;
export function installProviderStore(store: ReturnType<typeof createProviderStore>) {
  desktopStore = store;
}
export function desktopProviderStore() {
  return desktopStore;
}

export function hasCcsMarker(config: { model_provider?: unknown; model_catalog_json?: unknown }) {
  return (
    config.model_provider === "cc-switch-official" ||
    (typeof config.model_catalog_json === "string" &&
      /(?:^|[\\/])cc-switch-model-catalog\.json$/.test(config.model_catalog_json))
  );
}
