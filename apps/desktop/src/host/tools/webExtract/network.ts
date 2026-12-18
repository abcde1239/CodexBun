import { lookup } from "node:dns/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, connect as connectTcp, isIP, type Socket } from "node:net";
import { checkServerIdentity, connect as connectTls } from "node:tls";
import { DesktopToolError } from "../../platform/toolContract.ts";

const maxBodyBytes = 768 * 1024;
const maxUrl = 768;
const denied = () => new DesktopToolError("web_extract_target");
const unavailable = () => new DesktopToolError("web_extract_unavailable");

const nonpublicV4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  nonpublicV4.addSubnet(network, prefix, "ipv4");

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const nonpublicV6 = new BlockList();
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  nonpublicV6.addSubnet(network, prefix, "ipv6");

export type Address = { address: string; family: 4 | 6 };
export type Resolver = (
  name: string,
  signal: AbortSignal,
) => Promise<{ address: string; family: number }[]>;

function publicAddress({ address, family }: { address: string; family: number }): boolean {
  return (
    isIP(address) === family &&
    (family === 4
      ? !nonpublicV4.check(address, "ipv4")
      : family === 6 && globalV6.check(address, "ipv6") && !nonpublicV6.check(address, "ipv6"))
  );
}

function hostname(url: URL) {
  return url.hostname.replace(/^\[|\]$/g, "");
}

export function validatedWebUrl(raw: string, base?: URL) {
  if (
    !raw ||
    raw.length > maxUrl ||
    /[\\\s\p{Cc}\p{Cf}]/u.test(raw) ||
    (!base && !/^https?:\/\//iu.test(raw))
  )
    throw denied();
  // Reject even empty userinfo, which URL canonicalization otherwise discards.
  if (/^(?:https?:)?\/\/[^/?#]*@/iu.test(raw)) throw denied();
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw denied();
  }
  url.hash = "";
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    (base?.protocol === "https:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.port ||
    url.href.length > maxUrl
  )
    throw denied();
  if (
    [...url.searchParams.keys()].some((key) =>
      /^(?:access[-_]?token|refresh[-_]?token|id[-_]?token|token|auth(?:orization)?|api[-_]?key|password|passwd|secret|signature|x-amz-(?:credential|security-token|signature)|x-goog-(?:credential|signature))$/iu.test(
        key,
      ),
    )
  )
    throw denied();
  const name = hostname(url);
  const family = isIP(name);
  if (family) {
    if (!publicAddress({ address: name, family })) throw denied();
  } else if (
    name.length > 253 ||
    !name.includes(".") ||
    !name.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)) ||
    /\.(?:alt|arpa|corp|example|home|internal|intranet|invalid|lan|local|localhost|onion|test)$/u.test(
      name,
    )
  )
    throw denied();
  return url;
}

const resolve: Resolver = (name, signal) => {
  // Node/Bun cannot interrupt a running OS resolver, but its eventual receipt
  // must not reopen an aborted tool call or permit a connection.
  return new Promise((done, fail) => {
    signal.throwIfAborted();
    const abort = () => fail(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void lookup(name, { all: true })
      .then(done, fail)
      .finally(() => signal.removeEventListener("abort", abort));
  });
};

export async function resolvePublicAddress(
  url: URL,
  signal: AbortSignal,
  resolver: Resolver = resolve,
): Promise<Address> {
  const name = hostname(url);
  const family = isIP(name);
  const addresses = family ? [{ address: name, family }] : await resolver(name, signal);
  signal.throwIfAborted();
  if (!addresses.length || addresses.length > 32 || !addresses.every(publicAddress)) throw denied();
  // Connecting to an IP literal bypasses resolver and proxy configuration at transport time.
  const selected = addresses.find((address) => address.family === 4) ?? addresses[0]!;
  return { address: selected.address, family: selected.family === 4 ? 4 : 6 };
}

export type WebResponse =
  | { kind: "redirect"; location: string }
  | {
      kind: "document";
      mime: string;
      charset: string | undefined;
      body: Uint8Array;
      truncated: boolean;
    };

function uniqueHeader(response: IncomingMessage, name: string) {
  let value: string | undefined;
  for (let i = 0; i < response.rawHeaders.length; i += 2) {
    if (response.rawHeaders[i]?.toLowerCase() !== name) continue;
    if (value !== undefined) throw unavailable();
    value = response.rawHeaders[i + 1];
  }
  return value;
}

export async function requestPinned(
  url: URL,
  address: Address,
  signal: AbortSignal,
): Promise<WebResponse> {
  signal.throwIfAborted();
  if (!publicAddress(address)) throw denied();
  const secure = url.protocol === "https:";
  const name = hostname(url);
  const agent = secure
    ? new https.Agent({ keepAlive: false })
    : new http.Agent({ keepAlive: false });
  let socket: Socket | undefined;
  let verifiedConnection = false;
  // Use explicit sockets because relying on the HTTP client's DNS lookup hook
  // would leave pinning dependent on the runtime's HTTP implementation.
  agent.createConnection = (_options, callback) => {
    const peer = { host: address.address, family: address.family, port: secure ? 443 : 80 };
    if (!callback) throw unavailable();
    const deliver = (connection: Socket) => {
      connection.removeListener("error", failed);
      const expected = new BlockList();
      const family = address.family === 4 ? "ipv4" : "ipv6";
      expected.addAddress(address.address, family);
      if (!connection.remoteAddress || !expected.check(connection.remoteAddress, family)) {
        const error = unavailable();
        callback(error, connection);
        connection.destroy();
        return;
      }
      verifiedConnection = true;
      callback(null, connection);
    };
    const failed = (error: Error) => callback(error, socket!);
    if (secure) {
      const tls = connectTls(
        {
          ...peer,
          ...(isIP(name) ? {} : { servername: name }),
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
          ALPNProtocols: ["http/1.1"],
          checkServerIdentity: (_host, certificate) => checkServerIdentity(name, certificate),
        },
        () => {
          // Verify against the URL host even when the URL is an IP literal (no SNI).
          const error = checkServerIdentity(name, tls.getPeerCertificate());
          if (error || !tls.authorized) {
            tls.removeListener("error", failed);
            callback(error ?? unavailable(), tls);
            tls.destroy();
            return;
          }
          deliver(tls);
        },
      );
      socket = tls;
    } else {
      const tcp = connectTcp(peer, () => deliver(tcp));
      socket = tcp;
    }
    socket.once("error", failed);
    return undefined;
  };

  try {
    return await new Promise((done, fail) => {
      const request = (secure ? https.request : http.request)(
        {
          // Even if an HTTP implementation disregards the agent, it must never re-resolve the URL host.
          hostname: address.address,
          agent,
          method: "GET",
          path: url.pathname + url.search,
          ...(secure ? { servername: isIP(name) ? "" : name, rejectUnauthorized: true } : {}),
          maxHeaderSize: 16_384,
          insecureHTTPParser: false,
          setHost: false,
          headers: {
            Host: url.host,
            Accept: "text/html, application/xhtml+xml, text/plain;q=0.9",
            "Accept-Encoding": "identity",
            "User-Agent": "CodexBun web_extract",
            Connection: "close",
          },
        },
        (response) => {
          response.on("error", fail);
          try {
            if (!verifiedConnection) throw unavailable();
            const status = response.statusCode ?? 0;
            if ([301, 302, 303, 307, 308].includes(status)) {
              const location = uniqueHeader(response, "location");
              if (!location) throw unavailable();
              done({ kind: "redirect", location });
              response.destroy();
              return;
            }
            const type = uniqueHeader(response, "content-type") ?? "";
            const mime = type.split(";", 1)[0]!.trim().toLowerCase();
            const encoding = uniqueHeader(response, "content-encoding")?.trim().toLowerCase();
            if (
              status < 200 ||
              status >= 300 ||
              !["text/html", "application/xhtml+xml", "text/plain"].includes(mime) ||
              (encoding && encoding !== "identity")
            )
              throw unavailable();
            const charset = /;\s*charset\s*=\s*["']?([a-z0-9._:-]+)/iu.exec(type)?.[1];
            let size = 0;
            const chunks: Buffer[] = [];
            const finish = (truncated: boolean) =>
              done({
                kind: "document",
                mime,
                charset,
                body: Buffer.concat(chunks, size),
                truncated,
              });
            response.on("data", (chunk: Buffer) => {
              const included = chunk.subarray(0, maxBodyBytes - size);
              size += included.length;
              if (included.length) chunks.push(included);
              if (included.length < chunk.length) {
                finish(true);
                response.destroy();
              }
            });
            response.once("end", () => finish(false));
            response.once("aborted", () => fail(unavailable()));
          } catch (error) {
            fail(error);
            response.destroy();
          }
        },
      );
      request.on("error", fail);
      request.on("upgrade", (_response, connection) => {
        connection.destroy();
        fail(unavailable());
      });
      const abort = () => {
        fail(signal.reason);
        request.destroy();
        socket?.destroy();
      };
      signal.addEventListener("abort", abort, { once: true });
      request.once("close", () => signal.removeEventListener("abort", abort));
      if (signal.aborted) abort();
      else request.end();
    });
  } finally {
    socket?.destroy();
    agent.destroy();
  }
}
