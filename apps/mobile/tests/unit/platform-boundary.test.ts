import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vite-plus/test";

const sourceRoot = fileURLToPath(new URL("../../src/", import.meta.url));
const expoApis = new Set(["requireOptionalNativeModule", "requireNativeModule"]);
const restrictedApis = new Map([
  ["react-native", new Set(["Platform", "ToastAndroid", "NativeModules"])],
  ["expo", expoApis],
  ["expo-modules-core", expoApis],
]);

function violations(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const namespaces = new Map<string, string>();
  const hits: string[] = [];

  function check(module: string, token: ts.Identifier | ts.StringLiteral) {
    if (!restrictedApis.get(module)?.has(token.text)) return;
    const { line } = source.getLineAndCharacterOfPosition(token.getStart(source));
    hits.push(`${file}:${line + 1}: ${token.text} from ${module}`);
  }

  for (const statement of source.statements) {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))) continue;
    const clause = ts.isImportDeclaration(statement)
      ? statement.importClause?.namedBindings
      : statement.exportClause;
    const specifier = statement.moduleSpecifier;
    if (!clause || !specifier || !ts.isStringLiteral(specifier)) continue;
    if (ts.isNamespaceImport(clause) && restrictedApis.has(specifier.text)) {
      namespaces.set(clause.name.text, specifier.text);
    } else if (ts.isNamedImports(clause) || ts.isNamedExports(clause)) {
      for (const { propertyName, name } of clause.elements)
        check(specifier.text, propertyName ?? name);
    }
  }

  function visit(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const { expression } = node;
      const module = ts.isIdentifier(expression) ? namespaces.get(expression.text) : undefined;
      if (module) {
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name))
          check(module, node.name);
        if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
          check(module, node.argumentExpression);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  if (namespaces.size) visit(source);
  return hits;
}

test("mobile app, features, infrastructure and shared use platform adapters for native APIs", () => {
  const hits = ["app", "features", "infrastructure", "shared"].flatMap((layer) =>
    readdirSync(join(sourceRoot, layer), { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile() && /\.[cm]?[jt]sx?$/.test(file.name))
      .flatMap((file) => {
        const path = join(file.parentPath, file.name);
        return violations(path, readFileSync(path, "utf8"));
      }),
  );
  expect(hits.sort(), "Move native API access to apps/mobile/src/platform").toEqual([]);
});

test("detects native imports and access through aliases, not comments, strings or JSX props", () => {
  expect(
    violations(
      "example.tsx",
      `
import { Platform as OS, ToastAndroid, NativeModules } from "react-native";
import { requireOptionalNativeModule as optional } from "expo";
export { requireNativeModule as load } from "expo-modules-core";
import * as RN from "react-native";
RN["Platform"].OS;
`,
    ),
  ).toEqual([
    "example.tsx:2: Platform from react-native",
    "example.tsx:2: ToastAndroid from react-native",
    "example.tsx:2: NativeModules from react-native",
    "example.tsx:3: requireOptionalNativeModule from expo",
    "example.tsx:4: requireNativeModule from expo-modules-core",
    "example.tsx:6: Platform from react-native",
  ]);
  expect(
    violations(
      "example.tsx",
      `
// import { Platform } from "react-native";
/* NativeModules.ToastAndroid */
import * as RN from "react-native";
const text = "RN.Platform.OS";
<RN.TextInput underlineColorAndroid="transparent" placeholder={text} />;
`,
    ),
  ).toEqual([]);
});
