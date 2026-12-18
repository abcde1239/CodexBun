import type { openAppServer } from "./appServer.ts";

type Request = Awaited<ReturnType<typeof openAppServer>>["request"];

// Expire only the local receipt. The engine may already have applied the request.
export async function requestReceipt(
  request: Request,
  method: string,
  params: object,
  ms: number,
  {
    failure = () => new Error("Codex response timed out"),
    signal,
  }: {
    failure?: () => Error;
    signal?: AbortSignal;
  } = {},
) {
  const receipt = new AbortController();
  const timer = setTimeout(() => receipt.abort(failure()), ms);
  try {
    const responseSignal = signal ? AbortSignal.any([receipt.signal, signal]) : receipt.signal;
    return await request(method, params, responseSignal);
  } finally {
    clearTimeout(timer);
  }
}
