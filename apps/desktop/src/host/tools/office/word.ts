import { createPackage, escape, parser, partText, updatePart, wordNs } from "./package.ts";

const documentPart = "word/document.xml";
export function paragraph(text: string) {
  return `<w:p xmlns:w="${wordNs}"><w:r><w:t xml:space="preserve">${escape(text)}</w:t></w:r></w:p>`;
}

export function createWord(paragraphs: string[]) {
  return createPackage(documentPart, [
    [
      documentPart,
      "wordprocessingml.document.main",
      `<w:document xmlns:w="${wordNs}"><w:body>${paragraphs.map(paragraph).join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
    ],
  ]);
}

export function appendWord(parts: Map<string, Uint8Array>, text: string[]) {
  const body = partText(parts, documentPart);
  const reader = parser();
  let section = -1;
  let end = -1;
  let tagStart = -1;
  let depth = 0;
  reader.on("opentagstart", () => {
    tagStart = body.lastIndexOf("<", reader.position - 1);
  });
  reader.on("opentag", (tag) => {
    if (depth === 0 && (tag.uri !== wordNs || tag.local !== "document"))
      throw Error("Unsupported Word document namespace.");
    if (depth === 2 && tag.uri === wordNs && tag.local === "sectPr") section = tagStart;
    depth++;
  });
  reader.on("closetag", (tag) => {
    if (--depth === 1 && tag.uri === wordNs && tag.local === "body")
      end = body.lastIndexOf("<", reader.position - 1);
  });
  reader.write(body).close();
  const insert = section >= 0 ? section : end;
  if (insert < 0) throw Error("Word document body was not found.");
  return updatePart(
    parts,
    documentPart,
    body.slice(0, insert) + text.map(paragraph).join("") + body.slice(insert),
  );
}
