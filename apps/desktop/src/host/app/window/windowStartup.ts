const rendererTimeoutMs = 8_000;

export function startWindowStartup({
  show,
  reload,
  confirmRetry,
  quit,
}: {
  show: () => void;
  reload: (attempt: number) => void;
  confirmRetry: () => Promise<boolean>;
  quit: () => void;
}) {
  let ready = false;
  let closed = false;
  let prompting = false;
  let attempt = 0;
  let timer = setTimeout(() => void handleTimeout(), rendererTimeoutMs);

  function close() {
    closed = true;
    clearTimeout(timer);
  }

  async function handleTimeout() {
    if (ready || closed) return;
    prompting = true;
    let retry = false;
    try {
      retry = await confirmRetry();
    } catch (error) {
      console.warn("Could not show the renderer startup dialog", error);
    }
    prompting = false;
    if (closed) return;
    if (!retry) {
      close();
      quit();
    } else if (ready) {
      show();
    } else {
      timer = setTimeout(() => void handleTimeout(), rendererTimeoutMs);
      try {
        reload(++attempt);
      } catch (error) {
        console.warn("Could not retry the renderer startup", error);
      }
    }
  }

  return {
    ready(reportedAttempt: number) {
      if (ready || closed || reportedAttempt !== attempt) return;
      ready = true;
      clearTimeout(timer);
      if (!prompting) show();
    },
    canRestore: () => ready && !prompting && !closed,
    close,
  };
}
