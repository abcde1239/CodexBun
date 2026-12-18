const tones = {
  blue: ["#1468ac", "#68baff"],
  cyan: ["#007985", "#56d6e5"],
  green: ["#187746", "#70d993"],
  orange: ["#a34b08", "#ffa55b"],
  gold: ["#866000", "#edc458"],
  red: ["#bf3529", "#ff7367"],
  purple: ["#7746bd", "#be98fa"],
  pink: ["#aa3476", "#f58ec4"],
  gray: ["#606673", "#a2a8b3"],
} as const;
// Match exact names before extension groups, including dotfiles without a suffix.
const types = {
  git: [
    "red",
    "",
    ".gitignore .gitattributes .gitmodules .gitkeep .gitconfig .git-blame-ignore-revs",
  ],
  markdown: ["green", "md mdx markdown mdown mkd"],
  readme: ["blue", "", "readme readme.md readme.txt readme.rst"],
  agents: ["purple", "", "agents.md claude.md gemini.md skill.md"],
  license: ["gold", "", "license licence license.md license.txt copying notice"],
  text: ["gray", "txt text log rst rtf out"],
  json: ["orange", "json json5 jsonc jsonl ndjson geojson ipynb"],
  yaml: ["orange", "yaml yml"],
  package: ["red", "", "package.json package-lock.json npm-shrinkwrap.json .npmrc"],
  pnpm: ["orange", "", "pnpm-lock.yaml pnpm-workspace.yaml"],
  lock: ["gold", "lock lockb pem key crt cer pfx p12 pub", "yarn.lock"],
  config: [
    "gray",
    "toml ini config conf cfg properties rc editorconfig prettierrc eslintrc npmignore",
    "makefile cmakelists.txt .dockerignore .prettierignore .eslintignore",
  ],
  env: ["gold", "env"],
  docker: [
    "blue",
    "dockerfile",
    "dockerfile compose.yaml compose.yml docker-compose.yml docker-compose.yaml",
  ],
  html: ["orange", "html htm xhtml"],
  css: ["blue", "css scss sass less styl"],
  vue: ["green", "vue"],
  code: [
    "purple",
    "xml xsl xsd lua rb php dart swift kt kts scala clj groovy gradle pl r jl svelte astro m mm fs fsx zig sol ex exs erl hs graphql gql proto wasm wat asm diff patch",
  ],
  rust: ["orange", "rs", "cargo.toml"],
  go: ["cyan", "go", "go.mod go.sum"],
  java: ["orange", "java jar class"],
  cpp: ["blue", "cpp cc cxx hpp hh hxx"],
  csharp: ["purple", "cs csproj sln razor"],
  c: ["blue", "c h"],
  database: ["cyan", "sql sqlite sqlite3 db mdb db3"],
  table: ["green", "csv tsv"],
  word: ["blue", "doc docx docm dotx odt"],
  excel: ["green", "xls xlsx xlsm xlsb ods"],
  slides: ["orange", "ppt pptx pptm odp"],
  pdf: ["red", "pdf"],
  vector: ["gold", "svg svgz ai eps fig sketch"],
  audio: ["pink", "wav mp3 ogg m4a aac flac opus wma mid midi"],
  video: ["purple", "mp4 m4v mov mkv webm avi flv wmv mpg mpeg"],
  archive: ["orange", "zip gz tar bz2 xz 7z rar zst tgz tbz2 dmg iso deb rpm apk"],
  font: ["pink", "ttf otf woff woff2 eot"],
  binary: ["gray", "bin exe msi dll so dylib obj pdb dat"],
  test: ["green", ""],
  react: ["cyan", "jsx tsx"],
  typescript: ["blue", "ts mts cts", "tsconfig.json"],
  javascript: ["gold", "js mjs cjs"],
  python: ["blue", "py pyi pyw pyc", "requirements.txt pyproject.toml"],
  terminal: ["green", "sh bash zsh ps1 psm1 psd1 bat cmd fish bashrc zshrc"],
  image: ["purple", "png jpg jpeg gif webp bmp avif ico tiff tif heic heif psd apng jxl"],
} satisfies Record<string, [keyof typeof tones, string, string?]>;
export type FileKind = keyof typeof types;
const names = new Map<string, FileKind>();
const extensions = new Map<string, FileKind>();
export const fileTones = new Map<FileKind, readonly [string, string]>();
for (const kind of Object.keys(types) as FileKind[]) {
  const [tone, suffixes, exact] = types[kind];
  fileTones.set(kind, tones[tone]);
  if (suffixes) for (const ext of suffixes.split(" ")) extensions.set(ext, kind);
  if (exact) for (const name of exact.split(" ")) names.set(name, kind);
}
export function fileIcon(path: string): FileKind | "file" {
  const name = path
    .slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
    .toLowerCase();
  const exact = names.get(name);
  if (exact) return exact;
  if (name.startsWith(".env.")) return "env";
  if (name.startsWith("dockerfile.")) return "docker";
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) return "test";
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "file" : (extensions.get(name.slice(dot + 1)) ?? "file");
}
