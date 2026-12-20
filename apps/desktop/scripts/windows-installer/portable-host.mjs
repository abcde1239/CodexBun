// Bun inlines CommonJS location globals for TypeScript. Resolve them at runtime
// instead of shipping the build machine's dependency path in the installer.
export function portableHost(source, roots) {
  const result = source.replace(
    /^([ \t]*)var __dirname = ("(?:[^"\\]|\\.)*"), __filename = ("(?:[^"\\]|\\.)*");$/gm,
    (line, indent, dir, file) => {
      const path = JSON.parse(dir).replaceAll("\\", "/");
      if (
        !path.endsWith("/typescript/lib") ||
        JSON.parse(file).replaceAll("\\", "/") !== path + "/typescript.js"
      )
        return line;
      return `${indent}var __dirname = import.meta.dir, __filename = import.meta.path;`;
    },
  );
  const normalize = (value) => value.replace(/\\+/g, "/").toLowerCase();
  const normalized = normalize(result);
  if (roots.some((root) => root && normalized.includes(normalize(root))))
    throw new Error("Local build path in bundled host");
  return result;
}
