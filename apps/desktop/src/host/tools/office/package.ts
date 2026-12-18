import { posix } from "node:path";
import { SaxesParser } from "saxes";
import { fromBufferPromise } from "yauzl";
import { zipSync } from "fflate";

export const typesNs = "http://schemas.openxmlformats.org/package/2006/content-types";
export const packageRelNs = "http://schemas.openxmlformats.org/package/2006/relationships";
export const relNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const sheetNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
export const slideNs = "http://schemas.openxmlformats.org/presentationml/2006/main";
export const drawingNs = "http://schemas.openxmlformats.org/drawingml/2006/main";
export const officeMime = "application/vnd.openxmlformats-officedocument.";
export const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const encoder = new TextEncoder();

export function escape(value: string | number) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function relationships(rows: [type: string, target: string][]) {
  return `<Relationships xmlns="${packageRelNs}">${rows
    .map(
      ([type, target], index) =>
        `<Relationship Id="rId${index + 1}" Type="${relNs}/${type}" Target="${escape(target)}"/>`,
    )
    .join("")}</Relationships>`;
}

type Part = [path: string, mime: string, body: string];
export function createPackage(
  mainPart: string,
  parts: Part[],
  relations: Record<string, string> = {},
) {
  const overrides = parts.map(
    ([path, type]) => `<Override PartName="/${path}" ContentType="${officeMime}${type}+xml"/>`,
  );
  const entries = new Map<string, Uint8Array>();
  entries.set(
    "[Content_Types].xml",
    encoder.encode(
      xml +
        `<Types xmlns="${typesNs}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`,
    ),
  );
  entries.set("_rels/.rels", encoder.encode(xml + relationships([["officeDocument", mainPart]])));
  for (const [path, , body] of parts) entries.set(path, encoder.encode(xml + body));
  for (const [path, body] of Object.entries(relations))
    entries.set(path, encoder.encode(xml + body));
  return pack(entries);
}

export function pack(parts: Map<string, Uint8Array>) {
  return zipSync(Object.fromEntries(parts), { level: 6 });
}

export async function unpack(bytes: Buffer) {
  const archive = await fromBufferPromise(bytes, { strictFileNames: true });
  if (archive.entryCount > 2048) throw Error("Office file has too many parts.");
  const parts = new Map<string, Uint8Array>();
  let expanded = 0;
  try {
    for await (const entry of archive.eachEntry()) {
      expanded += entry.uncompressedSize;
      if (expanded > 32 * 1024 * 1024) throw Error("Office file exceeds the extraction limit.");
      if (entry.isEncrypted() || parts.has(entry.fileName)) throw Error("Invalid Office part.");
      if (entry.fileName.endsWith("/")) continue;
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of await archive.openReadStreamPromise(entry)) {
        length += chunk.length;
        if (length > entry.uncompressedSize) throw Error("Invalid Office part size.");
        chunks.push(chunk);
      }
      if (length !== entry.uncompressedSize) throw Error("Invalid Office part size.");
      parts.set(entry.fileName, Buffer.concat(chunks, length));
    }
  } finally {
    archive.close();
  }
  if (
    [...parts.keys()].some((path) => /(^|\/)(?:vbaProject\.bin|_xmlsignatures)(?:\/|$)/i.test(path))
  )
    throw Error("Editing signed or macro-enabled documents is unsupported.");
  return parts;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

export function partText(parts: Map<string, Uint8Array>, name: string) {
  const bytes = parts.get(name);
  if (!bytes) throw Error(`Missing Office part ${name}.`);
  const body = utf8.decode(bytes);
  return body;
}

export function parser() {
  const reader = new SaxesParser({ xmlns: true, position: true });
  reader.on("doctype", () => {
    throw Error("Office XML must not declare a document type.");
  });
  return reader;
}

export function updatePart(parts: Map<string, Uint8Array>, name: string, body: string) {
  parser().write(body).close();
  parts.set(name, encoder.encode(body));
  return pack(parts);
}

export function linkedPart(parts: Map<string, Uint8Array>, main: string, id: string, kind: string) {
  const folder = posix.dirname(main);
  const relations = partText(parts, `${folder}/_rels/${posix.basename(main)}.rels`);
  const reader = parser();
  let result: string | undefined;
  reader.on("opentag", (tag) => {
    if (tag.uri !== packageRelNs || tag.local !== "Relationship" || tag.attributes.Id?.value !== id)
      return;
    const { Target, Type, TargetMode } = tag.attributes;
    if (result || Type?.value !== `${relNs}/${kind}` || TargetMode?.value === "External" || !Target)
      throw Error("Invalid Office relationship.");
    result = posix.normalize(
      Target.value.startsWith("/") ? Target.value.slice(1) : `${folder}/${Target.value}`,
    );
    if (!result.startsWith(`${folder}/`) || !parts.has(result))
      throw Error("Invalid Office relationship target.");
  });
  reader.write(relations).close();
  if (!result) throw Error("Office part relationship was not found.");
  return result;
}
