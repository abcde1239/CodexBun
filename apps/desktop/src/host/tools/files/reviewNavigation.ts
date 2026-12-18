import ts from "typescript-language-service";
import { posix } from "node:path";
import {
  isProjectFileLabel,
  readProjectDirectory,
  readProjectFile,
} from "../../platform/files/projectFiles.ts";
import {
  reviewSourceFile,
  type ReviewSymbolRequest,
  type ReviewLocation,
} from "@shared/workspace/projectReview.ts";

const skippedDirs = new Set(["node_modules", "dist", "build", "target", "coverage", "artifacts"]);
const virtualRoot = "/project";
const working = new Set<string>();
const stale = "审查行与当前文件不一致，请重新选择。";

// The language service can only see text admitted by the ordinary project reader.
// Virtual paths also keep relative imports and tsconfig extends inside this snapshot.
async function collect(cwd: string, sourcePath: string, assertCurrent: () => void) {
  const source = await readProjectFile(cwd, sourcePath);
  const files = new Map([[virtualRoot + "/" + sourcePath, source.text]]);
  const parts = sourcePath.split("/");
  const directories = parts.map((_, index) => parts.slice(0, index).join("/")).reverse();
  const knownDirectories = new Set(directories);
  let bytes = Buffer.byteLength(source.text);
  let partial = false;
  let pages = 0;
  let checked = Date.now();
  const deadline = checked + 15_000;
  for (let i = 0; i < directories.length; i++) {
    let cursor: number | undefined = 0;
    do {
      if (
        ++pages > 2048 ||
        files.size >= 2048 ||
        bytes >= 12 * 1024 * 1024 ||
        Date.now() >= deadline
      )
        return { files, partial: true };
      if (Date.now() - checked > 200) {
        assertCurrent();
        checked = Date.now();
      }
      const dir = await readProjectDirectory(cwd, directories[i], cursor);
      cursor = dir.nextCursor;
      for (const entry of dir.entries) {
        if (entry.kind === "directory") {
          if (!skippedDirs.has(entry.name) && !knownDirectories.has(entry.relativePath)) {
            directories.push(entry.relativePath);
            knownDirectories.add(entry.relativePath);
          }
          continue;
        }
        if (
          !reviewSourceFile(entry.name) &&
          !/^(?:tsconfig(?:\.[\w-]+)?|jsconfig)\.json$/i.test(entry.name)
        )
          continue;
        const key = virtualRoot + "/" + entry.relativePath;
        if (files.has(key)) continue;
        if (files.size >= 2048 || bytes >= 12 * 1024 * 1024 || Date.now() >= deadline)
          return { files, partial: true };
        try {
          const { text } = await readProjectFile(cwd, entry.relativePath);
          files.set(key, text);
          bytes += Buffer.byteLength(text);
        } catch {
          partial = true;
        }
      }
    } while (cursor !== undefined);
  }
  return { files, partial };
}

function languageService(files: Map<string, string>, path: string) {
  const readFile = (path: string) => files.get(path);
  const fileExists = (path: string) => files.has(path);
  const current = () => virtualRoot;
  let directory = posix.dirname(path);
  let config: ts.ParsedCommandLine | undefined;
  while (directory.startsWith(virtualRoot)) {
    const name = ["tsconfig.json", "jsconfig.json"]
      .map((file) => directory + "/" + file)
      .find(fileExists);
    if (name) {
      config = ts.getParsedCommandLineOfConfigFile(
        name,
        {},
        {
          readFile,
          fileExists,
          readDirectory: () => [],
          getCurrentDirectory: current,
          useCaseSensitiveFileNames: true,
          onUnRecoverableConfigFileDiagnostic: () => {},
        },
      );
      break;
    }
    directory = posix.dirname(directory);
  }
  const options: ts.CompilerOptions = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.Preserve,
    ...config?.options,
    allowJs: true,
    noEmit: true,
    noLib: true,
    types: [],
  };
  return ts.createLanguageService({
    getCompilationSettings: () => options,
    getCurrentDirectory: current,
    getDefaultLibFileName: () => "",
    getScriptFileNames: () => [...files.keys()].filter(reviewSourceFile),
    getScriptVersion: () => "1",
    getScriptSnapshot(name) {
      const text = files.get(name);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    fileExists,
    readFile,
    useCaseSensitiveFileNames: () => true,
  });
}

export async function navigateReviewSymbol(
  cwd: string,
  input: ReviewSymbolRequest,
  assertCurrent: () => void,
) {
  const { path, line, column, lineText, action } = input;
  if (
    typeof path !== "string" ||
    !isProjectFileLabel(path) ||
    !reviewSourceFile(path) ||
    path.split("/").some((part) => skippedDirs.has(part)) ||
    !Number.isSafeInteger(line) ||
    line < 1 ||
    !Number.isSafeInteger(column) ||
    column < 1 ||
    typeof lineText !== "string" ||
    lineText.length > 4096 ||
    column > lineText.length ||
    (action !== "definition" && action !== "references")
  )
    throw new Error("符号位置无效。");
  if (working.has(cwd)) throw new Error("项目正在查询符号，请稍后重试。");
  working.add(cwd);
  try {
    assertCurrent();
    const { files, partial } = await collect(cwd, path, assertCurrent);
    assertCurrent();
    const name = virtualRoot + "/" + path;
    const service = languageService(files, name);
    try {
      const program = service.getProgram();
      const source = program?.getSourceFile(name);
      if (!source || source.text.split(/\r\n|\n|\r/u)[line - 1] !== lineText)
        throw new Error(stale);
      const offset = source.getPositionOfLineAndCharacter(line - 1, column - 1);
      const matches =
        action === "definition"
          ? service.getDefinitionAtPosition(name, offset)
          : service.getReferencesAtPosition(name, offset);
      const locations: ReviewLocation[] = [];
      const seen = new Set<string>();
      let truncated = partial;
      for (const { fileName, textSpan } of matches ?? []) {
        const target = program?.getSourceFile(fileName);
        const key = fileName + ":" + textSpan.start;
        if (!target || !files.has(fileName) || seen.has(key)) continue;
        if (locations.length >= 100) {
          truncated = true;
          break;
        }
        seen.add(key);
        const position = target.getLineAndCharacterOfPosition(textSpan.start);
        const lines = target.text.split(/\r\n|\n|\r/u);
        const start = Math.max(0, position.line - 2);
        locations.push({
          path: fileName.slice(virtualRoot.length + 1),
          line: position.line + 1,
          column: position.character + 1,
          startLine: start + 1,
          context: lines.slice(start, position.line + 3).map((text) => text.slice(0, 4096)),
        });
      }
      for (const verified of new Set([path, ...locations.map((loc) => loc.path)])) {
        if ((await readProjectFile(cwd, verified)).text !== files.get(virtualRoot + "/" + verified))
          throw new Error(stale);
      }
      assertCurrent();
      return { locations, partial: truncated };
    } finally {
      service.dispose();
    }
  } finally {
    working.delete(cwd);
  }
}
