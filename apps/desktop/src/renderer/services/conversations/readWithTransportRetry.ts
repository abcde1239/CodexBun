// Only for idempotent foreground reads. Never wrap sends, activations or approvals.
export async function readWithTransportRetry<T>(read: () => Promise<T>, current: () => boolean) {
  try {
    return await read();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      !current() ||
      !/timed?\s*out|timeout|ECONNRESET|EPIPE|Codex App Server (?:exited|closed)|disconnected|连接断开|超时/i.test(
        message,
      )
    )
      throw error;
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
    if (!current()) throw error;
    return read();
  }
}
