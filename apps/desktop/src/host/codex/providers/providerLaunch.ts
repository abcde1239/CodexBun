import type { ProviderProfile } from "../../../shared/settings/providerSettings.ts";
import { startChatBridge } from "../protocols/bridge.ts";

// Snapshot identity stays stable across reviewer revalidation; the listener is runtime-local.
export function providerSnapshot(p: ProviderProfile, key: string, savedProvider?: string) {
  const providerId =
    savedProvider && /^codexbun-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(savedProvider)
      ? savedProvider
      : "codexbun-private";
  const envKey = "CODEXBUN_TOKEN_" + p.id.replaceAll("-", "").toUpperCase();
  return {
    providerId,
    name: p.name,
    protocol: p.protocol ?? "responses",
    model: p.model,
    models: [...p.models],
    baseUrl: p.baseUrl,
    envKey,
    env: { [envKey]: key },
  };
}

export function connectProvider(snapshot: ReturnType<typeof providerSnapshot>) {
  const { providerId, name, protocol, model, models, envKey } = snapshot;
  const key = snapshot.env[envKey]!;
  const bridge =
    protocol === "chat-completions" ? startChatBridge(snapshot.baseUrl, key, models) : undefined;
  const baseUrl = bridge?.baseUrl ?? snapshot.baseUrl;
  const table = `model_providers.${providerId}={name=${JSON.stringify(name)},base_url=${JSON.stringify(baseUrl)},wire_api="responses",requires_openai_auth=false,env_key=${JSON.stringify(envKey)}${bridge ? ",stream_max_retries=0,request_max_retries=0,supports_websockets=false" : ""}}`;
  return {
    providerId,
    envKey,
    models,
    baseUrl,
    model,
    args: [
      "-c",
      table,
      "-c",
      "model_provider=" + JSON.stringify(providerId),
      "-c",
      "model=" + JSON.stringify(model),
    ],
    env: { [envKey]: bridge?.token ?? key },
    close: bridge?.close,
  };
}
