import type {
  DocumentRange,
  HistoricalDocument,
  HistoricalDocumentRequest,
  ProjectDirectory,
  ProjectFilePreview,
} from "@shared/workspace/projectFiles";
import { getDesktopRpc } from "../platform/electrobun";

async function readDirectory(
  workspacePath: string,
  relativePath: string,
  cursor?: number,
): Promise<ProjectDirectory> {
  return (await getDesktopRpc()).request.getProjectDirectory({
    workspacePath,
    relativePath,
    ...(cursor === undefined ? {} : { cursor }),
  });
}
// Only speculate on the first page of the root. Consume it once, so refreshes,
// later pages and reads following a file operation always go back to the host.
let prepared:
  | { workspacePath: string; read: Promise<ProjectDirectory>; expires: number }
  | undefined;

export function prepareProjectDirectory(workspacePath: string) {
  const read = readDirectory(workspacePath, "", 0);
  const entry = { workspacePath, read, expires: Infinity };
  prepared = entry;
  void read.then(
    () => {
      entry.expires = performance.now() + 30_000;
    },
    () => {
      if (prepared === entry) prepared = undefined;
    },
  );
  return () => {
    if (prepared === entry) prepared = undefined;
  };
}

export function getProjectDirectory(
  workspacePath: string,
  relativePath: string,
  cursor?: number,
  refresh = false,
) {
  if (!relativePath && !cursor && prepared?.workspacePath === workspacePath) {
    const entry = prepared;
    prepared = undefined;
    if (!refresh && entry.expires > performance.now()) return entry.read;
  }
  return readDirectory(workspacePath, relativePath, cursor);
}
export async function getProjectFile(
  workspacePath: string,
  relativePath: string,
  documentRange?: DocumentRange,
  cursor?: number,
): Promise<ProjectFilePreview> {
  return (await getDesktopRpc()).request.getProjectFile({
    workspacePath,
    relativePath,
    ...(cursor !== undefined && { cursor }),
    ...(documentRange ? { documentRange } : {}),
  });
}

export async function getHistoricalDocument(
  request: HistoricalDocumentRequest,
): Promise<HistoricalDocument> {
  return (await getDesktopRpc()).request.getHistoricalDocument(request);
}

/** The host ranks composer matches by basename and path in a bounded, path-only lookup. */
export async function searchProjectPaths(workspacePath: string, query: string) {
  const rpc = await getDesktopRpc();
  // A cold path scan can outlast the renderer's default RPC timeout.
  const result = await rpc.request.searchProjectIndex(
    { workspacePath, query, contents: false, composer: true },
    { maxRequestTime: 15_000 },
  );
  return result.matches.slice(0, 12).map(({ path }) => path);
}
