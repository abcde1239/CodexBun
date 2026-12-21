import {
  MobileCreationError,
  sendNotDispatched,
  sendRejectionHeader,
  type ChatOptions,
} from "@codexbun/mobile-protocol/chats";
import { computerApprovalRequestHeaders } from "@codexbun/mobile-protocol/computerApproval";
import { notificationFormatHeader } from "@codexbun/mobile-protocol/notifications";
import { protocolHeader, type Binding } from "@codexbun/mobile-protocol/pairing";
import { fetchWithCooldown } from "./retry";

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly fromRelay = false,
    readonly sendNotDispatched = false,
    readonly fromPairingService = false,
  ) {
    super();
  }
}

export async function request<T>(
  b: Binding,
  path: string,
  body?: object,
  onDispatch?: () => void,
): Promise<T> {
  const c = new AbortController();
  const timeout = setTimeout(
    () => c.abort(),
    path === "/v1/catalog" || path.includes("/resources/") || path.endsWith("/resource-browse")
      ? 36000
      : path.endsWith("/messages") &&
          body &&
          ("uploadId" in body ||
            ("options" in body && (body.options as ChatOptions | undefined)?.attachments?.length))
        ? 60000
        : 16000,
  );
  try {
    const r = await fetchWithCooldown(
      b,
      path,
      {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${b.token}`,
          ...(path === "/v1/notifications" && { [notificationFormatHeader]: "events" }),
          ...(path.startsWith("/v1/threads/") && computerApprovalRequestHeaders),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: c.signal,
      },
      onDispatch,
    );
    if (!r.ok) {
      const mime = r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      const fromRelay = mime === "application/json" && r.headers.has(protocolHeader);
      if (
        [401, 403].includes(r.status) &&
        !r.headers.has(protocolHeader) &&
        !r.headers.has("x-codexbun-instance") &&
        mime === "text/html"
      )
        throw new Error("The gateway refused the request");
      throw (
        MobileCreationError.fromResponse(r) ??
        new RequestError(
          r.status,
          fromRelay,
          fromRelay &&
            (r.status === 400 || r.status === 403 || r.status === 413 || r.status === 415) &&
            r.headers.get(sendRejectionHeader) === sendNotDispatched,
          fromRelay && r.headers.has("x-codexbun-instance"),
        )
      );
    }
    return await r.json();
  } finally {
    clearTimeout(timeout);
  }
}
