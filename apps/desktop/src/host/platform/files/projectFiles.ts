import { hasProgramHeader, isProgramName } from "@codexbun/presentation/executablePreview";
import {
  previewImageLimit as imageLimit,
  previewImageMime,
  previewImagePath,
} from "@shared/workspace/previewImage.ts";
import { constants, type BigIntStats } from "node:fs";
import {
  lstat,
  open,
  opendir,
  realpath,
  mkdir,
  link,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, extname, isAbsolute, join, normalize, parse, relative, sep } from "node:path";
import {
  InvalidDocumentRange,
  normalizeDocumentRange,
  PrivateDocumentText,
  privateDocumentText,
} from "./documentPreview.ts";
import { prepareWindowsProjectReplacement } from "../windows/replaceProjectFile.ts";
import {
  officeFileLimitMiB,
  projectDirectoryLimit,
  projectFileErrors,
  type DocumentRange,
  type ProjectDirectory,
  type ProjectFile,
  type ProjectFilePreview,
} from "@shared/workspace/projectFiles.ts";
const maxBytes = 128 * 1024;
const maxDepth = 32;
const maxPathLength = 2048;

// Accept only the portable slash-separated paths emitted by the tree. In particular,
// never let Win32 normalize ADS, device names, 8.3 aliases or trailing dots/spaces.
const safeDotEntries = new Set([
  ".github",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".prettierrc",
]);
const secret =
  /(?:^|[._-])(?:env|secrets?|credentials?|passwords?|tokens?|service[-_]?account(?:key)?|private[-_]?key|id_(?:rsa|dsa|ecdsa|ed25519))(?:[._-]|$)|\.(?:pem|key|pfx|p12|kdbx|jks|keystore)$/i;
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i;
function allowedName(name: string) {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    (!name.startsWith(".") || safeDotEntries.has(name)) &&
    !secret.test(name) &&
    !/^(?:auth\.json|netrc|npmrc|_netrc)$/i.test(name) &&
    !device.test(name) &&
    !/[<>:"/\\|?*\p{Cc}\p{Cf}]|[. ]$|~[0-9]/u.test(name)
  );
}
export function isPrivateProjectRootPart(name: string) {
  return secret.test(name) || /^(?:\.git|\.ssh|\.aws|\.gnupg|\.kube|\.azure|\.docker)$/i.test(name);
}

export function isProjectFileLabel(path: string) {
  const names = path.split("/");
  return path.length <= maxPathLength && names.length <= maxDepth && names.every(allowedName);
}

const { invalid, changed, binary, oversized } = projectFileErrors;
class PreviewError extends Error {}

export function isExcludedProjectContent(error: unknown) {
  return (
    error instanceof PreviewError &&
    (error.message === binary ||
      error.message === oversized ||
      error.message === projectFileErrors.textPreviewOversized ||
      error.message === projectFileErrors.privateKey)
  );
}

function fail(message: string): never {
  throw new PreviewError(message);
}

function parts(path: string, directory: boolean) {
  if (directory && path === "") return [];
  if (typeof path !== "string" || !isProjectFileLabel(path)) fail(invalid);
  return path.split("/");
}

function sameNode(a: BigIntStats, b: BigIntStats) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.ctimeNs === b.ctimeNs &&
    a.mtimeNs === b.mtimeNs &&
    a.size === b.size
  );
}

export async function inspectProjectPath(
  cwd: string,
  names: string[],
  directory: boolean,
  signal?: AbortSignal,
) {
  if (!isAbsolute(cwd) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(cwd)))
    fail(invalid);
  const root = normalize(cwd);
  const volume = parse(root).root;
  const rootParts = root.slice(volume.length).split(sep).filter(Boolean);
  if (rootParts.some(isPrivateProjectRootPart)) fail(invalid);
  // Check the ancestors of the window-owned root without following a pre-existing
  // link (including a junction to a remote share). Do not treat ordinary changes
  // outside the workspace, e.g. in the system temp directory, as workspace edits.
  let path = volume;
  for (const ancestor of rootParts.slice(0, -1)) {
    signal?.throwIfAborted();
    path = join(path, ancestor);
    const stat = await lstat(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail(invalid);
  }
  if (rootParts.length) path = join(path, rootParts[rootParts.length - 1]);
  const chain: BigIntStats[] = [];
  for (let i = 0; i <= names.length; i++) {
    signal?.throwIfAborted();
    if (i > 0) path = join(path, names[i - 1]);
    const stat = await lstat(path, { bigint: true });
    const wantDir = i < names.length || directory;
    if (
      stat.isSymbolicLink() ||
      (wantDir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)
    )
      fail(invalid);
    chain.push(stat);
  }
  // Also reject redirects above the selected root and normalized filesystem aliases.
  signal?.throwIfAborted();
  if (relative(path, await realpath(path)) !== "") fail(invalid);
  return { path, chain };
}
const inspect = inspectProjectPath;
const pathValidationBatchSize = 12;

function skippableWalkError(error: unknown) {
  // Hard links and entries removed during enumeration are outside the readable index.
  return error instanceof PreviewError || (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function* validateWalkBatch(cwd: string, paths: readonly string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const results = await Promise.allSettled(
    paths.map(async (path) => {
      await inspect(cwd, parts(path, false), false, signal);
      return { path };
    }),
  );
  // Keep the same order and error policy as the sequential walk. Wait for all started
  // checks to settle, so a cancelled or capped scan leaves no detached validation.
  for (const result of results) {
    signal.throwIfAborted();
    if (result.status === "fulfilled") yield result.value;
    else if (!skippableWalkError(result.reason)) throw result.reason;
  }
}

export function walkProjectFiles(
  cwd: string,
  signal: AbortSignal,
): AsyncGenerator<{ path: string; revision: string }>;
export function walkProjectFiles(
  cwd: string,
  signal: AbortSignal,
  mode?: "paths",
): AsyncGenerator<{ path: string; revision?: string }>;
export async function* walkProjectFiles(
  cwd: string,
  signal: AbortSignal,
  mode?: "paths",
): AsyncGenerator<{ path: string; revision?: string }> {
  const pathsOnly = mode === "paths";
  const pending = [""];
  const excluded = new Set(["node_modules", "dist", "build", "target", "coverage", "artifacts"]);
  while (pending.length) {
    signal.throwIfAborted();
    const relativePath = pending.pop()!;
    const before = await inspect(
      cwd,
      parts(relativePath, true),
      true,
      pathsOnly ? signal : undefined,
    );
    if (pathsOnly) signal.throwIfAborted();
    const directory = await opendir(before.path);
    const batch: string[] = [];
    for await (const entry of directory) {
      signal.throwIfAborted();
      const path = relativePath ? `${relativePath}/${entry.name}` : entry.name;
      if (!isProjectFileLabel(path) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!excluded.has(entry.name)) pending.push(path);
      } else if (entry.isFile()) {
        if (pathsOnly) {
          batch.push(path);
          if (batch.length === pathValidationBatchSize) {
            yield* validateWalkBatch(cwd, batch, signal);
            batch.length = 0;
          }
          continue;
        }
        try {
          const value = await projectEntry(cwd, path);
          yield { path, revision: value.revision };
        } catch (error) {
          if (!skippableWalkError(error)) throw error;
        }
      }
    }
    if (batch.length) yield* validateWalkBatch(cwd, batch, signal);
    if (pathsOnly) signal.throwIfAborted();
    if (relative(before.path, await realpath(before.path)) !== "") fail(changed);
  }
}

function revision(stat: BigIntStats) {
  return createHash("sha256")
    .update([stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(":"))
    .digest("hex");
}
export async function projectEntry(cwd: string, path: string) {
  const entry = await inspect(cwd, parts(path, false), false);
  const stat = entry.chain.at(-1)!;
  return { path, revision: revision(stat), size: Number(stat.size) };
}
async function mutateProjectFileUnlocked(
  cwd: string,
  action: import("@shared/workspace/fileManagement.ts").FileMutation,
  assertCurrent: () => void,
) {
  const names = parts(action.path, false);
  const parent = await inspect(cwd, names.slice(0, -1), true);
  const target = join(parent.path, names.at(-1)!);
  assertCurrent();
  if (action.kind === "create" || action.kind === "directory") {
    if (action.kind === "directory") await mkdir(target);
    else {
      if (
        typeof action.text !== "string" ||
        Buffer.byteLength(action.text) > maxBytes ||
        action.text.includes("\0")
      )
        fail(oversized);
      const handle = await open(target, "wx", 0o600);
      try {
        await handle.writeFile(action.text, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    return { path: action.path };
  }
  const before = await inspect(cwd, names, false);
  if (revision(before.chain.at(-1)!) !== action.revision) fail(changed);
  if (action.kind === "rename") {
    const next = parts(action.destination, false);
    const destination = await inspect(cwd, next.slice(0, -1), true);
    const destinationPath = join(destination.path, next.at(-1)!);
    assertCurrent();
    // Exclusive hard-link creation fails if the destination exists; rename() can overwrite it.
    await link(before.path, destinationPath);
    try {
      const current = await lstat(before.path, { bigint: true });
      const linked = await lstat(destinationPath, { bigint: true });
      if (
        current.dev !== before.chain.at(-1)!.dev ||
        current.ino !== before.chain.at(-1)!.ino ||
        linked.ino !== current.ino ||
        current.nlink !== 2n ||
        current.mtimeNs !== before.chain.at(-1)!.mtimeNs ||
        current.size !== before.chain.at(-1)!.size
      )
        fail(changed);
      await inspect(cwd, names.slice(0, -1), true);
      assertCurrent();
      await unlink(before.path);
    } catch (error) {
      const actual = await lstat(destinationPath, { bigint: true }).catch(() => undefined);
      if (actual?.ino === before.chain.at(-1)!.ino && actual?.dev === before.chain.at(-1)!.dev)
        await unlink(destinationPath).catch(() => {});
      throw error;
    }
    return { path: action.destination };
  }
  const current = await inspect(cwd, names, false);
  if (revision(current.chain.at(-1)!) !== action.revision) fail(changed);
  assertCurrent();
  await unlink(current.path);
  return { path: null };
}
export async function mutateProjectFile(
  cwd: string,
  action: import("@shared/workspace/fileManagement.ts").FileMutation,
  assertCurrent: () => void,
) {
  try {
    return await mutateProjectFileUnlocked(cwd, action, assertCurrent);
  } catch (error) {
    if (error instanceof PreviewError) throw error;
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new PreviewError("目标已存在，未覆盖文件。");
    throw new PreviewError(projectFileErrors.unavailable);
  }
}

async function scoped<T>(
  cwd: string,
  relativePath: string,
  directory: boolean,
  read: (path: string, stat: BigIntStats) => Promise<T>,
) {
  try {
    const names = parts(relativePath, directory);
    const before = await inspect(cwd, names, directory);
    const result = await read(before.path, before.chain[before.chain.length - 1]);
    const after = await inspect(cwd, names, directory);
    if (!before.chain.every((stat, i) => sameNode(stat, after.chain[i]))) fail(changed);
    return result;
  } catch (cause) {
    // Native errors include absolute paths. Never serialize them to the renderer.
    if (cause instanceof PreviewError) throw cause;
    throw new PreviewError(projectFileErrors.unavailable);
  }
}

// cwd must come from the active window owner, NOT directly from the RPC payload.
export async function readProjectDirectory(
  cwd: string,
  relativePath: string,
  cursor = 0,
): Promise<ProjectDirectory> {
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > 10000000) fail(invalid);
  return scoped(cwd, relativePath, true, async (path) => {
    const entries: ProjectDirectory["entries"] = [];
    // Count skipped entries too; never scan an entire directory to fill a page.
    let inspected = 0;
    let truncated = false;
    const directory = await opendir(path, { bufferSize: 16 });
    for await (const entry of directory) {
      if (++inspected <= cursor) continue;
      if (inspected > cursor + projectDirectoryLimit) {
        truncated = true;
        break;
      }
      if (
        !allowedName(entry.name) ||
        entry.isSymbolicLink() ||
        !(entry.isDirectory() || entry.isFile())
      )
        continue;
      const child = relativePath ? `${relativePath}/${entry.name}` : entry.name;
      if (child.length > maxPathLength || child.split("/").length > maxDepth) continue;
      entries.push({
        name: entry.name,
        relativePath: child,
        kind: entry.isDirectory() ? "directory" : "file",
      });
    }
    entries.sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name, "zh-CN") : a.kind === "directory" ? -1 : 1,
    );
    return {
      relativePath,
      entries,
      truncated,
      ...(truncated ? { nextCursor: cursor + projectDirectoryLimit } : {}),
    };
  });
}

async function withVerifiedFile<T>(
  path: string,
  expected: BigIntStats,
  read: (handle: FileHandle) => Promise<T>,
) {
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await handle.stat({ bigint: true });
    if (!sameNode(stat, expected) || !stat.isFile() || stat.nlink !== 1n) fail(changed);
    const result = await read(handle);
    if (!sameNode(stat, await handle.stat({ bigint: true }))) fail(changed);
    return result;
  } finally {
    await handle.close();
  }
}

async function readVerifiedBytes(path: string, expected: BigIntStats, limit: number) {
  return withVerifiedFile(path, expected, async (handle) => {
    const lengthToRead = Math.min(Number(expected.size), limit);
    const buf = Buffer.alloc(lengthToRead);
    let length = 0;
    while (length < buf.length) {
      const { bytesRead } = await handle.read(buf, length, buf.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== lengthToRead) fail(changed);
    return buf.subarray(0, length);
  });
}

const binaryExtension =
  /\.(?:docx?|xlsx?|xlsm|pptx?|bin|zip|gz|7z|pdf|png|jpe?g|gif|webp|bmp|ico|mp[34]|woff2?|ttf|sqlite3?)$/i;
const privateKeyMarker = privateDocumentText;
const officeLimit = officeFileLimitMiB * 1024 * 1024;
function checkPrivateKey(bytes: Buffer) {
  if (bytes.includes("-----BEGIN ") && privateKeyMarker.test(bytes.toString("latin1")))
    fail(projectFileErrors.privateKey);
}

function decodeText(bytes: Buffer, partial = false, ignoreBOM = false) {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM }).decode(bytes, { stream: partial });
  } catch {
    return undefined;
  }
  return /(?![\t\n\r])\p{Cc}/u.test(text) ? undefined : text;
}

export async function readProjectFilePreview(
  cwd: string,
  relativePath: string,
  documentRange?: DocumentRange,
  cursor = 0,
): Promise<ProjectFilePreview> {
  return scoped(cwd, relativePath, false, async (path, expected) => {
    if (isProgramName(relativePath)) fail(projectFileErrors.unsupported);
    const size = Number(expected.size);
    const extension = extname(relativePath).toLowerCase();
    let range: ReturnType<typeof normalizeDocumentRange>;
    try {
      range = normalizeDocumentRange(documentRange, extension);
    } catch {
      fail(projectFileErrors.invalidDocumentRange);
    }
    if (extension === ".pdf") {
      if (size > officeLimit) fail(projectFileErrors.officeOversized);
      const bytes = await readVerifiedBytes(path, expected, officeLimit);
      if (hasProgramHeader(bytes)) fail(projectFileErrors.unsupported);
      if (!bytes.subarray(0, 1024).includes("%PDF-")) fail(projectFileErrors.invalidPdf);
      const { readPdfDocument } = await import("./pdfPreview.ts");
      const { text, documentPage } = await readPdfDocument(
        Uint8Array.from(bytes),
        range?.kind === "pdf" ? range.page : undefined,
      ).catch((error: unknown) => {
        if (error instanceof InvalidDocumentRange) fail(projectFileErrors.invalidDocumentRange);
        if (error instanceof PrivateDocumentText) fail(projectFileErrors.privateKey);
        const safeErrors: string[] = [
          projectFileErrors.busy,
          projectFileErrors.pdfTimedOut,
          projectFileErrors.encryptedPdf,
        ];
        fail(
          error instanceof Error && safeErrors.includes(error.message)
            ? error.message
            : projectFileErrors.invalidPdf,
        );
      });
      if (privateKeyMarker.test(text)) fail(projectFileErrors.privateKey);
      // Only an explicitly opened desktop PDF needs binary data. Keep excerpts and mobile reads text-only.
      if (
        documentPage?.kind === "pdf" &&
        documentRange?.kind === "pdf" &&
        documentRange.visual === true
      )
        documentPage.pdfBase64 = bytes.toString("base64");
      return { relativePath, documentText: text, ...(documentPage && { documentPage }) };
    }
    if ([".docx", ".xlsx", ".pptx"].includes(extension)) {
      if (size > officeLimit) fail(projectFileErrors.officeOversized);
      const { readOfficeDocument, OfficePreviewLimit, EncryptedOfficeDocument } =
        await import("./officePreview.ts");
      const { text, documentPage } = await withVerifiedFile(path, expected, async (handle) => {
        const prefix = Buffer.alloc(4);
        await handle.read(prefix, 0, 4, 0);
        if (hasProgramHeader(prefix)) fail(projectFileErrors.unsupported);
        try {
          return await readOfficeDocument(handle.fd, extension, range);
        } catch (error) {
          if (error instanceof InvalidDocumentRange) fail(projectFileErrors.invalidDocumentRange);
          if (error instanceof PrivateDocumentText) fail(projectFileErrors.privateKey);
          if (error instanceof EncryptedOfficeDocument) fail(projectFileErrors.encryptedOffice);
          fail(
            error instanceof OfficePreviewLimit
              ? projectFileErrors.officeContentLimit
              : projectFileErrors.invalidOffice,
          );
        }
      });
      if (privateKeyMarker.test(text)) fail(projectFileErrors.privateKey);
      return { relativePath, documentText: text, ...(documentPage && { documentPage }) };
    }
    if (size > imageLimit)
      fail(
        previewImagePath.test(relativePath)
          ? projectFileErrors.imageOversized
          : projectFileErrors.textPreviewOversized,
      );
    const bytes = await readVerifiedBytes(path, expected, size <= maxBytes ? maxBytes : 64);
    checkPrivateKey(bytes);
    if (hasProgramHeader(bytes)) fail(projectFileErrors.unsupported);
    const mime = previewImageMime(bytes);
    if (mime) {
      const image =
        bytes.length === size ? bytes : await readVerifiedBytes(path, expected, imageLimit);
      if (image !== bytes) checkPrivateKey(image);
      return { relativePath, imageUrl: `data:${mime};base64,${image.toString("base64")}` };
    }
    if (previewImagePath.test(relativePath)) fail(projectFileErrors.invalidImage);
    const text = binaryExtension.test(relativePath)
      ? undefined
      : decodeText(bytes, bytes.length < size);
    if (text === undefined) fail(projectFileErrors.unsupported);
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor * maxBytes >= Math.max(1, size))
      fail(projectFileErrors.invalidDocumentRange);
    if (size > maxBytes) {
      // Validate the entire bounded file before exposing even the first page.
      // Never return a partial editor value: saving it would truncate the file.
      const full = await readVerifiedBytes(path, expected, imageLimit);
      checkPrivateKey(full);
      const boundary = (offset: number) => {
        while (offset > 0 && offset < size && (full[offset] & 0xc0) === 0x80) offset--;
        return offset;
      };
      // Keep only the requested decoded page. Align backwards so a final
      // multibyte character cannot be consumed by the preceding page.
      let pageText = "";
      for (let offset = 0; offset < size; offset += maxBytes) {
        const start = boundary(offset),
          end = boundary(Math.min(size, offset + maxBytes));
        const segment = decodeText(full.subarray(start, end), false, offset > 0);
        if (segment === undefined) fail(projectFileErrors.unsupported);
        if (offset === cursor * maxBytes) pageText = segment;
        if (offset % (8 * maxBytes) === 7 * maxBytes && end < size)
          await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return { relativePath, pageText, page: cursor + 1, pageCount: Math.ceil(size / maxBytes) };
    }
    return { relativePath, text };
  });
}

export async function readProjectFile(cwd: string, relativePath: string): Promise<ProjectFile> {
  return scoped(cwd, relativePath, false, async (path, expected) => {
    if (expected.size > BigInt(maxBytes)) fail(oversized);
    if (isProgramName(relativePath) || binaryExtension.test(relativePath)) fail(binary);
    const bytes = await readVerifiedBytes(path, expected, maxBytes);
    checkPrivateKey(bytes);
    if (hasProgramHeader(bytes) || previewImageMime(bytes)) fail(binary);
    const text = decodeText(bytes);
    if (text === undefined) fail(binary);
    return { relativePath, text };
  });
}

async function saveProjectTextUnlocked(
  cwd: string,
  path: string,
  original: string,
  text: string,
  assertCurrent: () => void,
) {
  if (
    typeof original !== "string" ||
    typeof text !== "string" ||
    Buffer.byteLength(text) > maxBytes ||
    text.includes("\0")
  )
    fail(oversized);
  const before = await readProjectFile(cwd, path);
  if (before.text !== original) fail(changed);
  const inspected = await inspect(cwd, parts(path, false), false);
  const expected = inspected.chain.at(-1)!;
  // Keep the original open for validation only. A failed stage never writes to it.
  if (expected.size > BigInt(maxBytes)) fail(oversized);
  const bytes = await readVerifiedBytes(inspected.path, expected, maxBytes);
  if (new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== original) fail(changed);
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const staged = join(dirname(inspected.path), `.codexbun-save-${randomUUID()}`);
  const mode = Number(expected.mode & 0o777n);
  if ((mode & 0o222) === 0) fail(changed);
  const handle = await open(staged, "wx", 0o600);
  let committed = false;
  let windows: Awaited<ReturnType<typeof prepareWindowsProjectReplacement>> | undefined;
  try {
    if (process.platform === "win32" && typeof Bun !== "undefined") {
      windows = await prepareWindowsProjectReplacement();
      if (!windows.protectStage(inspected.path, staged)) fail(changed);
    }
    await handle.writeFile((bom ? "\uFEFF" : "") + text, "utf8");
    await handle.chmod(mode);
    await handle.sync();
    const stagedVersion = await handle.stat({ bigint: true });
    await handle.close();
    const current = await inspect(cwd, parts(path, false), false);
    const ready = await lstat(staged, { bigint: true });
    if (
      !sameNode(expected, current.chain.at(-1)!) ||
      inspected.chain
        .slice(0, -1)
        .some(
          (node, i) => node.dev !== current.chain[i]?.dev || node.ino !== current.chain[i]?.ino,
        ) ||
      ready.nlink !== 1n ||
      !ready.isFile() ||
      !sameNode(stagedVersion, ready)
    )
      fail(changed);
    assertCurrent();
    if (windows) {
      const backup = `${staged}.backup`;
      if (!windows.replace(inspected.path, staged, backup)) fail(changed);
      committed = true;
      await unlink(backup).catch(() => {});
    } else {
      await rename(staged, inspected.path);
      committed = true;
    }
    return { saved: true as const };
  } finally {
    windows?.close();
    await handle.close().catch(() => {});
    if (!committed) await unlink(staged).catch(() => {});
  }
}

const saving = new Set<string>();
export async function saveProjectText(
  cwd: string,
  path: string,
  original: string,
  text: string,
  assertCurrent: () => void,
) {
  const target = join(cwd, path);
  const key = process.platform === "win32" ? target.toLowerCase() : target;
  if (saving.has(key)) throw new Error("此文件正在保存，请稍后重试。");
  saving.add(key);
  try {
    return await saveProjectTextUnlocked(cwd, path, original, text, assertCurrent);
  } finally {
    saving.delete(key);
  }
}
