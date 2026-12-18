import { requestResponseText } from "../../codex/turns/responseText.ts";
import { checkProviderSource } from "../../codex/client/appServer.ts";
import { desktopProviderStore } from "../../codex/runtime/providerStore.ts";

// A single Responses request has no tool dispatcher, thread or continuation path.
export async function requestPullRequestText(cwd: string, prompt: string, signal: AbortSignal) {
  const store = desktopProviderStore();
  const profile = store?.active();
  if (!store || !profile) return null;
  await checkProviderSource(cwd, process.env.CODEXBUN_CODEX_BINARY, signal);
  const connection = await store.launch(profile);
  signal.throwIfAborted();
  if (store.active()?.id !== profile.id) throw new Error("供应商已切换，请重新生成。");
  return requestResponseText(
    connection.baseUrl,
    connection.env[connection.envKey]!,
    connection.model,
    prompt,
    signal,
  );
}
