import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  assetUrl,
  assets,
  feedLimit,
  feedUrl,
  type Release,
  type UpdateAsset,
} from "../../../../../../../packages/update-protocol/index.ts";

export class ReleaseRequestError extends Error {}
class TransientReleaseError extends ReleaseRequestError {}

async function request(source: string, limit: number, signal: AbortSignal) {
  let url = new URL(source);
  for (let i = 0; i < 4; i++) {
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      ![
        "github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
      ].includes(url.hostname)
    )
      throw new ReleaseRequestError("Unexpected release origin");
    signal.throwIfAborted();
    const response = await fetch(url, {
      signal,
      redirect: "manual",
      credentials: "omit",
      headers: { "Accept-Encoding": "identity" },
    }).catch(() => {
      signal.throwIfAborted();
      throw new TransientReleaseError("Release connection failed");
    });
    if (
      response.status === 200 &&
      response.body &&
      Number(response.headers.get("content-length")) <= limit
    )
      return response.body;
    await response.body?.cancel();
    if ([408, 502, 503, 504].includes(response.status) && !response.headers.has("retry-after"))
      throw new TransientReleaseError(`Release HTTP ${response.status}`);
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status))
      throw new ReleaseRequestError(
        response.status === 200 ? "Invalid release body" : `Release HTTP ${response.status}`,
      );
    url = new URL(location, url);
  }
  throw new ReleaseRequestError("Too many redirects");
}
export async function fetchEnvelope(signal: AbortSignal) {
  // Only retry the read-only manifest, never an installer transfer or a trust failure.
  try {
    return await readEnvelope(AbortSignal.any([signal, AbortSignal.timeout(15000)]));
  } catch (error) {
    signal.throwIfAborted();
    if (
      !(error instanceof TransientReleaseError) &&
      !(error instanceof Error && error.name === "TimeoutError")
    )
      throw error;
    return readEnvelope(AbortSignal.any([signal, AbortSignal.timeout(15000)]));
  }
}
async function readEnvelope(signal: AbortSignal) {
  const body = await request(feedUrl, feedLimit, signal);
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for await (const chunk of body) {
      if ((size += chunk.length) > feedLimit) throw new ReleaseRequestError("Oversized feed");
      chunks.push(chunk);
    }
  } catch (error) {
    signal.throwIfAborted();
    if (size > feedLimit) throw error;
    throw new TransientReleaseError("Release stream interrupted");
  }
  return Buffer.concat(chunks).toString("utf8");
}
const installer = (dir: string) => join(dir, assets.windows);
export async function verifiedInstaller(dir: string, asset: UpdateAsset, signal: AbortSignal) {
  const path = installer(dir);
  const stat = await lstat(path).catch(() => null);
  if (!stat?.isFile() || stat.size !== asset.bytes) return;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  if (hash.digest("hex") === asset.sha256) return path;
}
export async function stageInstaller(
  dir: string,
  release: Release,
  signal: AbortSignal,
  progress: (percent: number) => void,
) {
  const asset = release.windows;
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `${randomUUID()}.part`);
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]);
  try {
    timeout.throwIfAborted();
    let size = 0;
    const hash = createHash("sha256");
    const output = await open(temp, "wx");
    try {
      const body = await request(assetUrl(release, "windows"), asset.bytes, timeout);
      for await (const chunk of body) {
        timeout.throwIfAborted();
        size += chunk.length;
        if (size > asset.bytes) throw Error("Unexpected installer size");
        hash.update(chunk);
        await output.writeFile(chunk);
        progress(Math.min(99, Math.floor((size * 100) / asset.bytes)));
      }
      if (size !== asset.bytes || hash.digest("hex") !== asset.sha256)
        throw Error("Installer verification failed");
    } finally {
      await output.close();
    }
    timeout.throwIfAborted();
    await rename(temp, installer(dir));
  } finally {
    await rm(temp, { force: true });
  }
}
